import { addListMusics, createUserList, getListMusics } from '@/core/list'
import { getAllDataForSync } from '@/core/sync/syncHelpers'
import { getPlayHistory } from '@/utils/data'
import { getPlayStatsData } from '@/core/playStats'
import { filterMusicList } from '@/utils'
import { readFile, writeFile } from '@/utils/fs'
import { log } from '@/utils/log'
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
 * 与落雪原生备份（lx_backup.lxmc，gzip）的区别：
 *   - 落雪备份是「全量快照 + 设置 + 自定义源」，适合自己恢复；
 *   - KMusic 备份是「歌单 + 偏好」，专门用于**跨 App 迁移**。
 *
 * 为了做到「落雪 → KMusic → 落雪」无损，`rawJson` 里存的是落雪自己的 MusicInfo
 * 完整 JSON（base64）。KMusic 读它只用到 name/artist/coverUrl/source 这些外层字段，
 * 多出来的字段会被忽略；而落雪再导入时可以直接还原原始元信息。
 */

export const KMUSIC_BACKUP_FILE_NAME = 'KMusic-Backup.json'
const TARGET_BUNDLE_ID = 'com.LX-YMusic.shuhao'
const TARGET_APP_VERSION = 'lx-y'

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

const toKMusicSong = (musicInfo: LX.Music.MusicInfo): KMusicSong => ({
  artist: musicInfo.singer ?? '',
  coverUrl: (musicInfo.meta as any)?.picUrl ?? '',
  favoriteDate: Math.floor(Date.now() / 1000),
  id: musicInfo.id,
  name: musicInfo.name,
  source: musicInfo.source,
  rawJson: encodeBase64(JSON.stringify(musicInfo)),
})

/**
 * 生成 userDefaultsPlist：KMusic 从这份 plist 读取「最近播放」和「听歌统计」。
 * 用 XML plist 即可 —— Apple 的 PropertyListDecoder 同时支持 XML 与二进制格式，
 * KMusic 解出来的是同一个字典结构，不需要我们自己写二进制 plist。
 */
const buildUserDefaultsPlist = async(): Promise<string> => {
  const history = await getPlayHistory()
  const stats = getPlayStatsData()

  const historyItems = history.slice(0, 500).map((item) => {
    const musicInfo = item.musicInfo
    return [
      '    <dict>',
      `      <key>source</key><string>${xmlEscape(musicInfo.source)}</string>`,
      `      <key>sourceId</key><string>${xmlEscape(musicInfo.id)}</string>`,
      `      <key>name</key><string>${xmlEscape(musicInfo.name)}</string>`,
      `      <key>artist</key><string>${xmlEscape(musicInfo.singer ?? '')}</string>`,
      `      <key>album</key><string>${xmlEscape((musicInfo.meta as any)?.albumName ?? '')}</string>`,
      `      <key>duration</key><integer>${toSeconds(musicInfo.interval)}</integer>`,
      `      <key>coverURL</key><string>${xmlEscape((musicInfo.meta as any)?.picUrl ?? '')}</string>`,
      `      <key>rawJson</key><string>${xmlEscape(JSON.stringify(musicInfo))}</string>`,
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

  const songMap = new Map<string, { id: string, name: string, artist: string, playCount: number, listenedSeconds: number }>()
  for (const item of stats.songStats) {
    const target = songMap.get(item.id) ?? { id: item.id, name: item.name, artist: item.artist, playCount: 0, listenedSeconds: 0 }
    target.playCount += item.playCount
    target.listenedSeconds += item.listenedSeconds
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
    appVersion: TARGET_APP_VERSION,
    bundleIdentifier: TARGET_BUNDLE_ID,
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
  const source = song.source || 'kw'
  return {
    id: `${source}_${song.id}`,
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

export interface KMusicImportResult {
  playlistCount: number
  songCount: number
}

/**
 * 导入 KMusic 备份。
 *
 * 策略：
 *   - 名为「我喜欢 / 喜欢 / Favorites」的歌单 → 合并进落雪的「我喜欢」；
 *   - 其它歌单 → 新建一个同名歌单（若同名已存在则追加），不覆盖已有歌单，
 *     避免误把用户现有歌单清空（导入是增量操作，破坏性操作一律不做）。
 */
export const importKMusicBackupFromFile = async(filePath: string): Promise<KMusicImportResult> => {
  const content = await readFile(filePath)
  const parsed = JSON.parse(content) as KMusicBackupFile
  const playlists = parsed?.favoritesSnapshot?.playlists
  if (!Array.isArray(playlists)) throw new Error('不是有效的 KMusic 备份文件')

  let songCount = 0
  let playlistCount = 0

  for (const playlist of playlists) {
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

  return { playlistCount, songCount }
}
