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
 * KMusic 的备份结构（逆向自 IPA，见 KMusic 逆向还原报告）：
 *   { appVersion, bundleIdentifier,
 *     favoritesSnapshot: { playlists: [{ id, name, songs: [
 *       { artist, coverUrl, favoriteDate, id, name, rawJson(base64), source }
 *     ] }], starredPlaylists },
 *     userDefaultsPlist: base64(binary plist) }
 *
 * ⚠️ 关键点（曾经踩错）：
 *   1. `bundleIdentifier` 必须是 KMusic 自己的 `com.cyy.ting`、`appVersion` 用 `2.6.0`，
 *      写落雪的值会被 KMusic 判为「不是本 App 的备份」而拒绝导入。
 *   2. `userDefaultsPlist` 里装着**最近播放**和**听歌统计**，导入时必须解析，
 *      否则「歌单进来了、听歌报告还是空的」。
 *   3. 文件必须是明文 JSON，不能 gzip（落雪原生备份走 gzip，两者不同）。
 */

export const KMUSIC_BACKUP_FILE_NAME = 'KMusic-Backup.json'
/** KMusic 真实的 bundle id（从 App Store 版 2.6.0 的 Info.plist 取出） */
const KMUSIC_BUNDLE_ID = 'com.cyy.ting'
const KMUSIC_APP_VERSION = '2.6.0'
/** 落雪自己的包名，仅用于导入时识别「这是落雪导出的备份」 */
const LX_BUNDLE_ID = 'com.LX-YMusic.shuhao'

interface KMusicSong {
  artist: string
  coverUrl: string
  favoriteDate: number
  id: string
  name: string
  rawJson: string
  source: string
}

interface KMusicPlaylist {
  id: string
  name: string
  songs: KMusicSong[]
}

export interface KMusicBackupFile {
  appVersion: string
  bundleIdentifier: string
  favoritesSnapshot: {
    playlists: KMusicPlaylist[]
    starredPlaylists: unknown[]
  }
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

const xmlEscape = (text: unknown): string => String(text ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')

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

const normalizeSource = (source: string | undefined): string => {
  const key = String(source ?? '').toLowerCase()
  return KMUSIC_SOURCE_MAP[key] ?? (key || 'kw')
}

/**
 * KMusic 外层歌曲字段 → rawJson。
 *
 * 落雪自己导入时靠 `meta` 还原完整信息；KMusic 侧只用外层 name/artist/coverUrl/source。
 * 为了让 KMusic 的解析器也尽量能认，这里把两套字段名都塞进去：
 * 多出来的键会被忽略，缺键才会让 Swift 的 Codable 解码失败。
 */
const buildTrackRaw = (musicInfo: LX.Music.MusicInfo): string => {
  const meta = (musicInfo.meta ?? {}) as any
  const payload = {
    // 落雪原始结构（导入回落雪时用）
    id: musicInfo.id,
    name: musicInfo.name,
    singer: musicInfo.singer ?? '',
    source: musicInfo.source,
    interval: musicInfo.interval ?? null,
    meta,
    // KMusic Track 常见字段名（多给一份，缺了它会解码失败）
    songId: meta.songId ?? musicInfo.id,
    songmid: meta.songId ?? musicInfo.id,
    artist: musicInfo.singer ?? '',
    album: meta.albumName ?? '',
    albumName: meta.albumName ?? '',
    albumId: meta.albumId ?? '',
    duration: toSeconds(musicInfo.interval),
    picUrl: meta.picUrl ?? '',
    coverUrl: meta.picUrl ?? '',
  }
  return JSON.stringify(payload)
}

const toKMusicSong = (musicInfo: LX.Music.MusicInfo): KMusicSong => ({
  artist: musicInfo.singer ?? '',
  coverUrl: (musicInfo.meta as any)?.picUrl ?? '',
  favoriteDate: Math.floor(Date.now() / 1000),
  id: musicInfo.id,
  name: musicInfo.name,
  source: musicInfo.source,
  rawJson: encodeBase64(buildTrackRaw(musicInfo)),
})

/**
 * 生成 userDefaultsPlist：KMusic 从这份 plist 读取「最近播放」和「听歌统计」。
 * 用 XML plist 即可 —— Apple 的 PropertyListDecoder 同时支持 XML 与二进制格式。
 */
const buildUserDefaultsPlist = async(): Promise<string> => {
  const history = await getPlayHistory()
  const stats = getPlayStatsData()

  const historyItems = history.slice(0, 500).map((item) => {
    const musicInfo = item.musicInfo
    return [
      '    <dict>',
      `      <key>source</key><string>${xmlEscape(musicInfo.source)}</string>`,
      `      <key>sourceId</key><string>${xmlEscape((musicInfo.meta as any)?.songId ?? musicInfo.id)}</string>`,
      `      <key>name</key><string>${xmlEscape(musicInfo.name)}</string>`,
      `      <key>artist</key><string>${xmlEscape(musicInfo.singer ?? '')}</string>`,
      `      <key>album</key><string>${xmlEscape((musicInfo.meta as any)?.albumName ?? '')}</string>`,
      `      <key>duration</key><integer>${toSeconds(musicInfo.interval)}</integer>`,
      `      <key>coverURL</key><string>${xmlEscape((musicInfo.meta as any)?.picUrl ?? '')}</string>`,
      `      <key>rawJson</key><string>${xmlEscape(buildTrackRaw(musicInfo))}</string>`,
      '    </dict>',
    ].join('\n')
  })

  const dayItems = stats.dayStats.map(item => [
    '      <dict>',
    `        <key>id</key><string>${xmlEscape(item.id)}</string>`,
    `        <key>playStarts</key><integer>${item.playStarts}</integer>`,
    `        <key>listenedSeconds</key><real>${item.listenedSeconds.toFixed(2)}</real>`,
    '      </dict>',
  ].join('\n'))

  // KMusic 的 songStats 是「一首歌一行」（不分设备），导出时按 id 求和
  const songMap = new Map<string, { id: string, name: string, artist: string, playCount: number, listenedSeconds: number }>()
  for (const item of stats.songStats) {
    const target = songMap.get(item.id) ?? { id: item.id, name: item.name, artist: item.artist, playCount: 0, listenedSeconds: 0 }
    target.playCount += item.playCount
    target.listenedSeconds += item.listenedSeconds
    if (!target.name && item.name) target.name = item.name
    if (!target.artist && item.artist) target.artist = item.artist
    songMap.set(item.id, target)
  }
  const songItems = [...songMap.values()].slice(0, 500).map(item => [
    '      <dict>',
    `        <key>id</key><string>${xmlEscape(item.id)}</string>`,
    `        <key>name</key><string>${xmlEscape(item.name)}</string>`,
    `        <key>artist</key><string>${xmlEscape(item.artist)}</string>`,
    `        <key>playCount</key><integer>${item.playCount}</integer>`,
    `        <key>listenedSeconds</key><real>${item.listenedSeconds.toFixed(2)}</real>`,
    '      </dict>',
  ].join('\n'))

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>kmusic_recent_played</key>',
    '  <array>',
    ...historyItems,
    '  </array>',
    '  <key>kmusic_play_stats_v1</key>',
    '  <dict>',
    `    <key>totalListenSeconds</key><real>${stats.dayStats.reduce((sum, d) => sum + d.listenedSeconds, 0).toFixed(2)}</real>`,
    `    <key>totalPlayStarts</key><integer>${stats.dayStats.reduce((sum, d) => sum + d.playStarts, 0)}</integer>`,
    '    <key>dayStats</key>',
    '    <array>',
    ...dayItems,
    '    </array>',
    '    <key>songStats</key>',
    '    <array>',
    ...songItems,
    '    </array>',
    '  </dict>',
    '</dict>',
    '</plist>',
  ].join('\n')
}

/** 生成完整的 KMusic 备份对象 */
export const buildKMusicBackup = async(): Promise<KMusicBackupFile> => {
  const { lists } = await getAllDataForSync()
  const playlists: KMusicPlaylist[] = []

  playlists.push({
    id: 'love',
    name: '我喜欢',
    songs: (lists.loveList ?? []).map(toKMusicSong),
  })
  for (const list of lists.userList ?? []) {
    playlists.push({
      id: list.id,
      name: list.name,
      songs: Array.isArray(list.list) ? list.list.map(toKMusicSong) : [],
    })
  }

  return {
    // 这两个字段必须是 KMusic 自己的值，否则 KMusic 会拒绝导入
    appVersion: KMUSIC_APP_VERSION,
    bundleIdentifier: KMUSIC_BUNDLE_ID,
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

/** KMusic 歌曲记录 → 落雪 MusicInfo（优先还原 rawJson 里的原始信息） */
const toLxMusicInfo = (song: KMusicSong): LX.Music.MusicInfo | null => {
  if (!song) return null
  const raw = song.rawJson ? decodeBase64(song.rawJson) : ''
  if (raw) {
    try {
      const parsed = JSON.parse(raw)
      if (isLxMusicInfo(parsed)) return parsed as LX.Music.MusicInfo
    } catch {
      // rawJson 不是 JSON（可能是 KMusic 自己的 Track 结构），退回字段拼装
    }
  }
  if (!song.name && !song.id) return null
  const source = normalizeSource(song.source)
  return {
    id: song.id.includes('_') ? song.id : `${source}_${song.id}`,
    name: song.name || song.id,
    singer: song.artist || '',
    source,
    interval: null,
    meta: {
      songId: song.id,
      albumName: '',
      albumId: '',
      picUrl: song.coverUrl || null,
      _qualitys: {},
    },
  } as unknown as LX.Music.MusicInfo
}

/** KMusic「最近播放」条目 → 落雪 MusicInfo */
const recentToMusicInfo = (item: any): LX.Music.MusicInfo | null => {
  if (!item || typeof item !== 'object') return null
  const rawText = typeof item.rawJson === 'string' ? item.rawJson : ''
  if (rawText) {
    // 最近播放里的 rawJson 是明文 JSON；个别版本会再套一层 base64
    const candidates = [rawText]
    if (!rawText.trimStart().startsWith('{')) candidates.push(decodeBase64(rawText))
    for (const text of candidates) {
      try {
        const parsed = JSON.parse(text)
        if (isLxMusicInfo(parsed)) return parsed as LX.Music.MusicInfo
      } catch {
        // 继续尝试下一种
      }
    }
  }
  const source = normalizeSource(item.source)
  const songId = String(item.sourceId ?? item.id ?? '')
  const name = String(item.name ?? '')
  if (!songId && !name) return null
  const duration = Number(item.duration) || 0
  return {
    id: `${source}_${songId || name}`,
    name: name || songId,
    singer: String(item.artist ?? ''),
    source,
    interval: duration > 0
      ? `${Math.floor(duration / 60)}:${String(Math.floor(duration % 60)).padStart(2, '0')}`
      : null,
    meta: {
      songId,
      albumName: String(item.album ?? ''),
      albumId: '',
      picUrl: item.coverURL || item.coverUrl || null,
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
 *   - 名为「我喜欢 / 喜欢 / Favorites」的歌单 → 合并进落雪的「我喜欢」；
 *   - 其它歌单 → 同名已存在则追加，不存在则新建；
 *   - userDefaultsPlist 里的最近播放 → 合并进播放历史；
 *   - userDefaultsPlist 里的听歌统计 → 合并进听歌报告（按 deviceId=kmusic 去重取大）。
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
    const isLoveList = /^(我喜欢|喜欢|favorites?|liked)$/i.test(name)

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

  // ---- userDefaultsPlist：最近播放 + 听歌统计 ----
  let historyCount = 0
  let statsImported = false
  const plist = parsed?.userDefaultsPlist ? parsePlistFromBase64(parsed.userDefaultsPlist) : null
  if (plist && typeof plist === 'object' && !Array.isArray(plist)) {
    const dict = plist as Record<string, any>

    // 最近播放
    const recent = dict.kmusic_recent_played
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
    const stats = dict.kmusic_play_stats_v1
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
