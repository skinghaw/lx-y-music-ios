import { addListMusics, createUserList, getListMusics } from '@/core/list'
import { getAllDataForSync } from '@/core/sync/syncHelpers'
import { getPlayHistory, savePlayHistory } from '@/utils/data'
import { flushPlayStats, getPlayStatsData, importKMusicPlayStats } from '@/core/playStats'
import { filterMusicList } from '@/utils'
import { readFile, writeFile } from '@/utils/fs'
import { log } from '@/utils/log'
import { parsePlistFromBase64 } from '@/utils/bplist'
import listState from '@/store/list/state'

/**
 * KMusic 备份格式（KMusic-Backup.json）的导出 / 导入。
 *
 * 结构**逐字段对照过官方导出**（KMusic 2.6.0，591 首那份）：
 *
 *   {
 *     "appVersion": "2.6.0",
 *     "bundleIdentifier": "com.cyy.ting",
 *     "createdAt": "2026-11-07T13:07:53Z",     ← ISO8601 字符串
 *     "schemaVersion": 1,                       ← 整数
 *     "favoritesSnapshot": {
 *       "playlists": [{
 *         "createdAt": "...", "id": "0DAA13A0-...-DB3C10916EDA" | "liked",
 *         "name": "...",
 *         "songs": [{ "artist", "coverUrl", "favoriteDate": "...ISO8601...",
 *                     "id", "name", "rawJson": base64, "source" }]
 *       }],
 *       "starredPlaylists": []
 *     },
 *     "userDefaultsPlist": base64( bplist00 )
 *   }
 *
 * ⚠️ 四个曾经踩死的坑（上一版 KMusic 完全导不进去就是这个）：
 *   1. `favoriteDate` 必须是 **ISO8601 字符串**，写 Unix 数字会 Codable 解码失败；
 *   2. 顶层必须有 `createdAt` + `schemaVersion`，歌单必须有 `createdAt`；
 *   3. `rawJson` 解码后是 **纯 String 的扁平字典**（不同平台字段集不同），
 *      里面塞对象（比如落雪的 meta）同样会解码失败；
 *   4. `userDefaultsPlist` 里的 `kmusic_recent_played` / `kmusic_play_stats_v1`
 *      是 **Data（NSData）**，即 base64(JSON 字符串的字节)，不是 plist 的 dict/array。
 *      导入时不解这一层，就会出现「导入成功但听歌报告一条没多」。
 */

export const KMUSIC_BACKUP_FILE_NAME = 'KMusic-Backup.json'
/** KMusic 真实的 bundle id / 版本（写落雪自己的值会被 KMusic 拒收） */
const KMUSIC_BUNDLE_ID = 'com.cyy.ting'
const KMUSIC_APP_VERSION = '2.6.0'
const KMUSIC_SCHEMA_VERSION = 1
/** 落雪自己的包名，仅用于导入时提示「这是落雪导出的」 */
const LX_BUNDLE_ID = 'com.LX-YMusic.shuhao'

interface KMusicSong {
  artist: string
  coverUrl: string
  favoriteDate: string
  id: string
  name: string
  rawJson: string
  source: string
}

interface KMusicPlaylist {
  createdAt: string
  id: string
  name: string
  songs: KMusicSong[]
}

export interface KMusicBackupFile {
  appVersion: string
  bundleIdentifier: string
  createdAt: string
  favoritesSnapshot: {
    playlists: KMusicPlaylist[]
    starredPlaylists: unknown[]
  }
  schemaVersion: number
  userDefaultsPlist: string
}

const encodeBase64 = (text: string): string => {
  try {
    return Buffer.from(text, 'utf8').toString('base64')
  } catch (err: any) {
    log.warn(`[KMusicBackup] base64 编码失败: ${err?.message ?? err}`)
    return ''
  }
}

const decodeBase64 = (base64: string): string => {
  try {
    return Buffer.from(base64, 'base64').toString('utf8')
  } catch (err: any) {
    log.warn(`[KMusicBackup] base64 解码失败: ${err?.message ?? err}`)
    return ''
  }
}

/** 官方用的是 `2026-11-07T13:07:53Z`（无毫秒） */
const toIso = (ms: number = Date.now()): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')

const createUuid = (): string => {
  const hex = '0123456789ABCDEF'
  const pick = () => hex[(Math.random() * 16) | 0]
  const section = (len: number) => Array.from({ length: len }, pick).join('')
  // 8-4-4-4-12，版本位 4、变体位 8..B（与官方 UUID 形态一致）
  return `${section(8)}-${section(4)}-4${section(3)}-${'89AB'[(Math.random() * 4) | 0]}${section(3)}-${section(12)}`
}

const toSeconds = (interval: string | null | undefined): number => {
  if (!interval) return 0
  const parts = String(interval).split(':').map(part => Number(part))
  if (parts.some(part => Number.isNaN(part))) return 0
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  return parts[0] ?? 0
}

/** KMusic 自己的平台枚举 → 落雪 source */
const KMUSIC_SOURCE_MAP: Record<string, LX.OnlineSource | 'local'> = {
  netease: 'wy',
  163: 'wy',
  wy: 'wy',
  qq: 'tx',
  tencent: 'tx',
  tx: 'tx',
  kugou: 'kg',
  kg: 'kg',
  kuwo: 'kw',
  kw: 'kw',
  migu: 'mg',
  mg: 'mg',
  bilibili: 'bilibili',
  bili: 'bilibili',
  local: 'local',
  git: 'git',
}

const normalizeSource = (source: string | undefined, fallback: string = 'kw'): string => {
  const key = String(source ?? '').toLowerCase()
  return KMUSIC_SOURCE_MAP[key] ?? (key || fallback)
}

/** 落雪 MusicInfo → KMusic 的平台歌曲 id（纯 id，不带 `kg_` 前缀） */
const getTrackId = (musicInfo: LX.Music.MusicInfo): string => {
  const meta = (musicInfo.meta ?? {}) as any
  const candidates = [meta.songId, meta.mid, meta.hash, meta.copyrightId]
  for (const item of candidates) {
    if (item != null && `${item}`.length > 0) return `${item}`
  }
  const id = `${musicInfo.id ?? ''}`
  const idx = id.indexOf('_')
  return idx >= 0 ? id.slice(idx + 1) : id
}

/**
 * 生成 KMusic 的 Track 原始数据（rawJson 解码后的内容）。
 *
 * 官方对不同平台用不同字段集，且**值全是字符串**：
 *   - tx：songmid / media_mid / pic / mid / albumMid / strMediaMid / singer / id / albumName / name
 *   - 其它：mediaId / rid / songmid / strMediaMid / copyrightId / singer / artist / source / id / name / hash / songId / mid
 */
const buildTrackRaw = (musicInfo: LX.Music.MusicInfo): string => {
  const meta = (musicInfo.meta ?? {}) as any
  const trackId = getTrackId(musicInfo)
  const name = musicInfo.name ?? ''
  const singer = musicInfo.singer ?? ''
  const pic = `${meta.picUrl ?? ''}`
  const source = `${musicInfo.source ?? ''}`

  const payload: Record<string, string> = source === 'tx'
    ? {
        songmid: trackId,
        media_mid: `${meta.strMediaMid ?? meta.mediaMid ?? trackId}`,
        pic,
        mid: `${meta.mid ?? trackId}`,
        albumMid: `${meta.albumId ?? ''}`,
        strMediaMid: `${meta.strMediaMid ?? trackId}`,
        singer,
        id: trackId,
        albumName: `${meta.albumName ?? ''}`,
        name,
      }
    : {
        mediaId: trackId,
        rid: `MUSIC_${trackId}`,
        songmid: trackId,
        strMediaMid: trackId,
        copyrightId: trackId,
        singer,
        artist: singer,
        source,
        id: trackId,
        name,
        hash: trackId,
        songId: trackId,
        mid: trackId,
      }

  return JSON.stringify(payload)
}

const toKMusicSong = (musicInfo: LX.Music.MusicInfo): KMusicSong => ({
  artist: musicInfo.singer ?? '',
  coverUrl: `${(musicInfo.meta as any)?.picUrl ?? ''}`,
  favoriteDate: toIso(),
  id: getTrackId(musicInfo),
  name: musicInfo.name ?? '',
  source: `${musicInfo.source ?? ''}`,
  rawJson: encodeBase64(buildTrackRaw(musicInfo)),
})

/** plist 里的 `<data>` 值：base64(JSON 字节) */
const toPlistData = (value: unknown): string => encodeBase64(JSON.stringify(value))

/**
 * 生成 userDefaultsPlist。
 *
 * 官方的 `kmusic_recent_played` / `kmusic_play_stats_v1` 是 **Data**，
 * 也就是 `base64(JSON 文本的 UTF-8 字节)`。这里用 XML plist 承载
 * （PropertyListDecoder 同时支持 XML 与二进制），只要这两项写成 `<data>`，
 * KMusic 解出来就同样是 Data。
 */
const buildUserDefaultsPlist = async(): Promise<string> => {
  const history = await getPlayHistory()
  const stats = getPlayStatsData()

  const recent = history.slice(0, 500).map((item) => {
    const musicInfo = item.musicInfo
    const meta = (musicInfo.meta ?? {}) as any
    return {
      source: `${musicInfo.source ?? ''}`,
      sourceId: getTrackId(musicInfo),
      customSourceId: `${musicInfo.source ?? ''}`,
      rawJson: buildTrackRaw(musicInfo),
      id: createUuid(),
      coverURL: `${meta.picUrl ?? ''}`,
      album: `${meta.albumName ?? ''}`,
      artist: `${musicInfo.singer ?? ''}`,
      duration: toSeconds(musicInfo.interval),
      name: `${musicInfo.name ?? ''}`,
    }
  })

  // KMusic 的 songStats 是一首一行（不分设备），导出时按「歌名|歌手」聚合
  const songMap = new Map<string, { id: string, name: string, artist: string, playCount: number, listenedSeconds: number }>()
  for (const item of stats.songStats) {
    const key = item.name && item.artist ? `${item.name}|${item.artist}` : item.id
    const target = songMap.get(key) ?? {
      id: key,
      name: item.name,
      artist: item.artist,
      playCount: 0,
      listenedSeconds: 0,
    }
    target.playCount += item.playCount
    target.listenedSeconds += item.listenedSeconds
    songMap.set(key, target)
  }

  const playStats = {
    totalListenSeconds: stats.dayStats.reduce((sum, d) => sum + d.listenedSeconds, 0),
    totalPlayStarts: stats.dayStats.reduce((sum, d) => sum + d.playStarts, 0),
    dayStats: stats.dayStats.map(item => ({
      playStarts: item.playStarts,
      id: item.id,
      listenedSeconds: item.listenedSeconds,
    })),
    songStats: [...songMap.values()].slice(0, 500).map(item => ({
      name: item.name,
      playCount: item.playCount,
      artist: item.artist,
      id: item.id,
      listenedSeconds: item.listenedSeconds,
    })),
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>kmusic_recent_played</key>',
    `  <data>${toPlistData(recent)}</data>`,
    '  <key>kmusic_play_stats_v1</key>',
    `  <data>${toPlistData(playStats)}</data>`,
    '</dict>',
    '</plist>',
  ].join('\n')
}

/** 生成完整的 KMusic 备份对象 */
export const buildKMusicBackup = async(): Promise<KMusicBackupFile> => {
  const { lists } = await getAllDataForSync()
  const createdAt = toIso()
  const playlists: KMusicPlaylist[] = []

  playlists.push({
    // 'liked' 是官方使用的「我喜欢」特殊 id（官方导出里 qq喜欢 就是它）
    id: 'liked',
    name: '我喜欢',
    createdAt,
    songs: (lists.loveList ?? []).map(toKMusicSong),
  })
  for (const list of lists.userList ?? []) {
    playlists.push({
      id: createUuid(),
      name: list.name,
      createdAt,
      songs: Array.isArray(list.list) ? list.list.map(toKMusicSong) : [],
    })
  }

  return {
    appVersion: KMUSIC_APP_VERSION,
    bundleIdentifier: KMUSIC_BUNDLE_ID,
    createdAt,
    schemaVersion: KMUSIC_SCHEMA_VERSION,
    favoritesSnapshot: {
      playlists,
      starredPlaylists: [],
    },
    userDefaultsPlist: encodeBase64(await buildUserDefaultsPlist()),
  }
}

/** 导出到指定路径（纯 JSON，不 gzip：KMusic 只认 .json 明文） */
export const exportKMusicBackupToFile = async(filePath: string) => {
  const backup = await buildKMusicBackup()
  await writeFile(filePath, JSON.stringify(backup))
}

const isLxMusicInfo = (value: any): boolean =>
  !!value && typeof value === 'object' &&
  typeof value.id === 'string' &&
  typeof value.source === 'string' &&
  typeof value.name === 'string' &&
  !!value.meta

/** plist 里的 Data（Uint8Array）或字符串 → JSON 对象 */
const plistValueToJson = (value: unknown): any => {
  if (value == null) return null
  if (value instanceof Uint8Array) {
    try {
      return JSON.parse(Buffer.from(value).toString('utf8'))
    } catch {
      return null
    }
  }
  if (typeof value === 'string') {
    try {
      return JSON.parse(value)
    } catch {
      return null
    }
  }
  // 兼容我们自己早期写成 dict/array 的格式
  if (typeof value === 'object') return value
  return null
}

const trackDurationSeconds = (track: any): number => {
  const value = Number(track?.duration ?? track?.interval ?? 0)
  return Number.isFinite(value) && value > 0 ? value : 0
}

/** KMusic 歌曲记录 → 落雪 MusicInfo（优先还原 rawJson 里的原始信息） */
const toLxMusicInfo = (song: KMusicSong): LX.Music.MusicInfo | null => {
  if (!song) return null
  const raw = song.rawJson ? decodeBase64(song.rawJson) : ''
  if (raw) {
    try {
      const parsed = JSON.parse(raw)
      if (isLxMusicInfo(parsed)) return parsed as LX.Music.MusicInfo
    } catch {
      // rawJson 不是落雪结构（KMusic 的扁平 Track），退回字段拼装
    }
  }
  if (!song.name && !song.id) return null
  const source = normalizeSource(song.source)
  const songId = song.id || song.name
  return {
    id: `${source}_${songId}`,
    name: song.name || songId,
    singer: song.artist || '',
    source,
    interval: null,
    meta: {
      songId,
      albumName: '',
      albumId: '',
      picUrl: song.coverUrl || null,
      _qualitys: {},
    },
  } as unknown as LX.Music.MusicInfo
}

/** KMusic「最近播放」条目 → 落雪 MusicInfo（rawJson 是明文 JSON 的扁平 Track） */
const recentToMusicInfo = (item: any): LX.Music.MusicInfo | null => {
  if (!item || typeof item !== 'object') return null

  let track: any = null
  const rawText = typeof item.rawJson === 'string' ? item.rawJson : ''
  if (rawText) {
    // 最近播放里的 rawJson 是明文 JSON；个别版本会再套一层 base64
    const candidates = [rawText]
    if (!rawText.trimStart().startsWith('{')) candidates.push(decodeBase64(rawText))
    for (const text of candidates) {
      try {
        const parsed = JSON.parse(text)
        if (isLxMusicInfo(parsed)) return parsed as LX.Music.MusicInfo
        if (parsed && typeof parsed === 'object') {
          track = parsed
          break
        }
      } catch {
        // 继续尝试下一种
      }
    }
  }

  const source = normalizeSource(item.source)
  const songId = track
    ? `${track.songId ?? track.songmid ?? track.mediaId ?? track.id ?? item.sourceId ?? ''}`
    : `${item.sourceId ?? item.id ?? ''}`
  const name = `${track?.name ?? item.name ?? ''}`
  const singer = `${track?.singer ?? track?.artist ?? item.artist ?? ''}`
  if (!songId && !name) return null
  const duration = Number(item.duration) || trackDurationSeconds(track)
  return {
    id: `${source}_${songId || name}`,
    name: name || songId,
    singer,
    source,
    interval: duration > 0
      ? `${Math.floor(duration / 60)}:${String(Math.floor(duration % 60)).padStart(2, '0')}`
      : null,
    meta: {
      songId,
      albumName: `${track?.albumName ?? item.album ?? ''}`,
      albumId: `${track?.albumMid ?? ''}`,
      picUrl: item.coverURL || track?.pic || null,
      _qualitys: {},
    },
  } as unknown as LX.Music.MusicInfo
}

export interface KMusicImportResult {
  playlistCount: number
  songCount: number
  historyCount: number
  statsImported: boolean
  fromLX: boolean
}

/**
 * 导入 KMusic 备份。
 *
 * 策略（全部增量、绝不破坏已有数据）：
 *   - id 为 `liked` 或名为「我喜欢 / 喜欢 / Favorites」的歌单 → 合并进落雪的「我喜欢」；
 *   - 其它歌单 → 同名已存在则追加，不存在则新建；
 *   - userDefaultsPlist 的 kmusic_recent_played（Data）→ 合并进播放历史；
 *   - userDefaultsPlist 的 kmusic_play_stats_v1（Data）→ 合并进听歌报告。
 */
export const importKMusicBackupFromFile = async(filePath: string): Promise<KMusicImportResult> => {
  const content = await readFile(filePath)
  const parsed = JSON.parse(content) as KMusicBackupFile
  const playlists = parsed?.favoritesSnapshot?.playlists
  if (!Array.isArray(playlists) && !parsed?.userDefaultsPlist) {
    throw new Error('不是有效的 KMusic 备份文件')
  }

  let songCount = 0
  let playlistCount = 0

  for (const playlist of playlists ?? []) {
    if (!playlist || !Array.isArray(playlist.songs)) continue
    const musics = filterMusicList(
      playlist.songs.map(toLxMusicInfo).filter((item): item is LX.Music.MusicInfo => item != null),
    )
    if (!musics.length) continue

    const name = `${playlist.name ?? ''}`.trim()
    const isLoveList = `${playlist.id ?? ''}` === 'liked' || /^(我喜欢|喜欢|favorites?|liked)$/i.test(name)

    if (isLoveList) {
      const loveList = await getListMusics(listState.loveList.id)
      const exists = new Set(loveList.map(item => item.id))
      const toAdd = musics.filter(item => !exists.has(item.id))
      if (toAdd.length) await addListMusics(listState.loveList.id, toAdd, 'bottom')
      songCount += toAdd.length
      playlistCount++
      continue
    }

    const target = listState.userList.find(item => item.name === name)
    if (target) {
      const current = await getListMusics(target.id)
      const exists = new Set(current.map(item => item.id))
      const toAdd = musics.filter(item => !exists.has(item.id))
      if (toAdd.length) await addListMusics(target.id, toAdd, 'bottom')
      songCount += toAdd.length
    } else {
      const newId = `userlist_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
      await createUserList(listState.userList.length, [{
        id: newId,
        name: name || 'KMusic 导入',
        locationUpdateTime: null,
      }])
      await addListMusics(newId, musics, 'bottom')
      songCount += musics.length
    }
    playlistCount++
  }

  // ---- userDefaultsPlist：最近播放 + 听歌统计（都是 Data → JSON）----
  let historyCount = 0
  let statsImported = false
  const plist = parsed?.userDefaultsPlist ? parsePlistFromBase64(parsed.userDefaultsPlist) : null
  if (plist && typeof plist === 'object' && !Array.isArray(plist)) {
    const dict = plist as Record<string, any>

    // 最近播放
    const recent = plistValueToJson(dict.kmusic_recent_played)
    if (Array.isArray(recent) && recent.length) {
      try {
        const existing = await getPlayHistory()
        const exists = new Set(existing.map(item => item.musicInfo.id))
        const now = Date.now()
        const additions: LX.Player.PlayHistoryItem[] = []
        let offset = 0
        for (const item of recent) {
          const musicInfo = recentToMusicInfo(item)
          if (!musicInfo || exists.has(musicInfo.id)) continue
          exists.add(musicInfo.id)
          // KMusic 的最近播放没有时间戳，按原顺序倒推，保证「最近的在前」
          offset += 1000
          additions.push({
            id: musicInfo.id,
            musicInfo,
            playedAt: now - offset,
            playTime: 0,
            maxTime: toSeconds(musicInfo.interval) * 1000,
            listId: null,
            source: 'List',
          })
        }
        if (additions.length) {
          const merged = [...existing, ...additions]
            .sort((a, b) => b.playedAt - a.playedAt)
            .slice(0, 500)
          await savePlayHistory(merged)
          global.app_event.playHistoryUpdated()
          historyCount = additions.length
        }
      } catch (err: any) {
        log.warn(`[KMusicBackup] 最近播放导入失败: ${err?.message ?? err}`)
      }
    }

    // 听歌统计
    const stats = plistValueToJson(dict.kmusic_play_stats_v1)
    if (stats && typeof stats === 'object') {
      try {
        statsImported = importKMusicPlayStats(stats)
        if (statsImported) await flushPlayStats()
      } catch (err: any) {
        log.warn(`[KMusicBackup] 听歌统计导入失败: ${err?.message ?? err}`)
      }
    }
  }

  const fromLX = parsed?.bundleIdentifier === LX_BUNDLE_ID
  log.info(`[KMusicBackup] 导入完成: 歌单 ${playlistCount} / 歌曲 ${songCount} / 最近播放 ${historyCount} / 统计 ${statsImported}`)

  return { playlistCount, songCount, historyCount, statsImported, fromLX }
}
