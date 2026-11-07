// KMusic 备份数据格式（KMusic-Backup.json）导入适配器。
//
// KMusic-Backup.json 结构：
// {
//   appVersion, bundleIdentifier, createdAt, schemaVersion,
//   favoritesSnapshot: {
//     playlists: [
//       { createdAt, id, name, songs: [
//         { artist, coverUrl, favoriteDate, id, name, rawJson(base64), source }
//       ] }
//     ],
//     starredPlaylists: [...]
//   },
//   userDefaultsPlist(base64 plist)
// }
//
// 每首歌的 rawJson 是 base64 编码的源平台歌曲元数据（含 songId/mid/singer/hash/strMediaMid/albumName/pic 等），
// 解码后即可作为「旧格式 MusicInfo」喂给 toNewMusicInfo 转成落雪 MusicInfo。

import { toNewMusicInfo } from '@/utils'

interface KMusicSong {
  artist?: string
  coverUrl?: string
  favoriteDate?: string
  id: string
  name: string
  rawJson?: string
  source: string
}

interface KMusicPlaylist {
  createdAt?: string
  id: string
  name: string
  songs: KMusicSong[]
}

interface KMusicBackup {
  appVersion?: string
  bundleIdentifier?: string
  createdAt?: string
  schemaVersion?: number
  favoritesSnapshot?: {
    playlists?: KMusicPlaylist[]
    starredPlaylists?: KMusicPlaylist[]
  }
  /** 二进制 plist（base64），含 KMusic 的偏好设置与听歌统计 */
  userDefaultsPlist?: string
}

// 判断一个已解析的 JSON 对象是否为 KMusic 备份格式。
export const isKMusicBackup = (data: any): data is KMusicBackup => {
  return (
    data &&
    typeof data === 'object' &&
    data.favoritesSnapshot &&
    typeof data.favoritesSnapshot === 'object' &&
    Array.isArray(data.favoritesSnapshot.playlists)
  )
}

// 解码 rawJson 为源平台歌曲元数据对象。
// KMusic 在不同位置用了两种编码：歌单 songs[].rawJson 是 base64，
// userDefaults 里 kmusic_recent_played[].rawJson 是明文 JSON，所以两路都要兼容。
const decodeRawJson = (raw: string | undefined): Record<string, any> | null => {
  if (!raw) return null
  const text = raw.trim()
  // 明文 JSON（以 { 开头）
  if (text.startsWith('{')) {
    try {
      const obj = JSON.parse(text)
      return obj && typeof obj === 'object' ? obj : null
    } catch {}
  }
  // base64 编码的 JSON
  try {
    const obj = JSON.parse(decodeBase64(text))
    return obj && typeof obj === 'object' ? obj : null
  } catch {
    return null
  }
}

// 纯 JS base64 解码（避免依赖 Node Buffer / atob 差异）。
const decodeBase64 = (str: string): string => {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let result = ''
  let buffer = 0
  let bits = 0
  for (let i = 0; i < str.length; i++) {
    const c = str[i]
    if (c === '=') break
    const idx = chars.indexOf(c)
    if (idx === -1) continue
    buffer = (buffer << 6) | idx
    bits += 6
    if (bits >= 8) {
      bits -= 8
      result += String.fromCharCode((buffer >> bits) & 0xff)
    }
  }
  // 处理 UTF-8 多字节
  try {
    return decodeURIComponent(
      result
        .split('')
        .map((ch) => '%' + ('00' + ch.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    )
  } catch {
    return result
  }
}

// 把 KMusic 的单首歌转成落雪 MusicInfo。
// rawJson 解码后的字段与「旧格式 MusicInfo」基本一致，缺 songmid 时用 songId/id/mid 兜底。
const kMusicSongToMusicInfo = (song: KMusicSong): LX.Music.MusicInfo | null => {
  const meta = decodeRawJson(song.rawJson)
  const base: Record<string, any> = {
    name: song.name,
    singer: song.artist || (meta?.singer as string) || '',
    source: song.source,
    // 旧格式转换需要 songmid 字段；优先用 rawJson 里的，其次用 song.id
    songmid: (meta?.songmid as string) || (meta?.songId as string) || (meta?.id as string) || song.id,
    interval: (meta?.interval as string) || '',
    albumName: (meta?.albumName as string) || '',
    hash: meta?.hash,
    strMediaMid: meta?.strMediaMid,
    songId: meta?.songId,
    albumMid: meta?.albumMid,
    copyrightId: meta?.copyrightId,
    img: song.coverUrl || meta?.pic || '',
  }
  // 合并 rawJson 的其他字段（避免丢失 qualitys/types 等信息）
  if (meta) {
    for (const key of Object.keys(meta)) {
      if (base[key] === undefined) base[key] = meta[key]
    }
  }
  return toNewMusicInfo(base)
}

// 把 KMusic 备份转成落雪 userList 数组（不含 defaultList/loveList）。
export const kMusicBackupToUserLists = (backup: KMusicBackup): LX.List.UserListInfoFull[] => {
  const playlists = backup.favoritesSnapshot?.playlists ?? []
  const result: LX.List.UserListInfoFull[] = []

  for (const pl of playlists) {
    const list: LX.Music.MusicInfo[] = []
    for (const song of pl.songs ?? []) {
      const info = kMusicSongToMusicInfo(song)
      if (info) list.push(info)
    }
    if (!list.length) continue
    result.push({
      id: pl.id || `kmusic_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name: pl.name || '未命名歌单',
      list,
      // KMusic 歌单无在线源，标记为本地列表
      source: undefined,
      sourceListId: undefined,
      locationUpdateTime: null,
    } as LX.List.UserListInfoFull)
  }

  return result
}

// 生成导入预览（歌单名 + 歌曲数），供确认弹窗展示。
export const kMusicBackupSummary = (backup: KMusicBackup): string => {
  const playlists = backup.favoritesSnapshot?.playlists ?? []
  const total = playlists.reduce((sum, p) => sum + (p.songs?.length ?? 0), 0)
  const names = playlists.map((p) => `· ${p.name}（${p.songs?.length ?? 0}首）`).join('\n')
  return `检测到 KMusic 备份数据：\n共 ${playlists.length} 个歌单、${total} 首歌\n\n${names}`
}

// ---------------------------------------------------------------------------
// userDefaultsPlist（二进制 plist，base64）中的扩展数据提取
//
// 该 plist 内含两块以 UTF-8 JSON 内嵌的数据：
//  - kmusic_play_stats_v1   听歌统计（totalListenSeconds / dayStats / songStats）
//  - kmusic_recent_played   最近播放（500 条）
//
// 项目内没有二进制 plist 解析库，这里改用「定位起始标记 + 括号配平扫描」提取，
// 对这两个已知结构足够可靠（已验证可 100% 提取）。
// ---------------------------------------------------------------------------

export interface ExtractedPlistData {
  /** 听歌统计原始对象（未归一化） */
  playStats: any | null
  /** 最近播放数组 */
  recentPlayed: any[] | null
}

// RN 运行时由 shim.js（global.Buffer = require('buffer').Buffer）注入，
// 实际实现是 @craftzdog/react-native-buffer（metro 里把 buffer 别名到它）。
// 这里声明一个最小接口，避免依赖 @types/node 的 Buffer 类型定义。
interface ByteBuffer {
  readonly length: number
  readonly [index: number]: number
  indexOf(needle: ByteBuffer, byteOffset?: number): number
  toString(encoding?: string, start?: number, end?: number): string
}

interface BufferCtor {
  from(input: string, encoding?: string): ByteBuffer
}

const getBufferCtor = (): BufferCtor | null => {
  const ctor = (global as any).Buffer as BufferCtor | undefined
  return ctor && typeof ctor.from === 'function' ? ctor : null
}

// 在字节缓冲中从 marker 处开始做括号配平，返回完整的 UTF-8 文本。
const extractJSONAt = (buf: ByteBuffer, marker: string, ctor: BufferCtor): string | null => {
  const markerBuf = ctor.from(marker, 'utf8')
  const start = buf.indexOf(markerBuf)
  if (start === -1) return null

  const openCh = marker[0]
  const closeCh = openCh === '{' ? '}' : ']'
  const openCode = openCh.charCodeAt(0)
  const closeCode = closeCh.charCodeAt(0)
  const quoteCode = 0x22 // "
  const backslashCode = 0x5c // \

  let depth = 0
  let inStr = false
  let escaped = false

  for (let i = start; i < buf.length; i++) {
    const code = buf[i]
    if (inStr) {
      if (escaped) escaped = false
      else if (code === backslashCode) escaped = true
      else if (code === quoteCode) inStr = false
      continue
    }
    if (code === quoteCode) {
      inStr = true
    } else if (code === openCode) {
      depth++
    } else if (code === closeCode) {
      depth--
      if (depth === 0) return buf.toString('utf8', start, i + 1)
    }
  }
  return null
}

// 从备份的 userDefaultsPlist 中提取听歌统计与最近播放。
export const extractPlistData = (backup: KMusicBackup): ExtractedPlistData => {
  const result: ExtractedPlistData = { playStats: null, recentPlayed: null }
  const b64 = (backup as any).userDefaultsPlist as string | undefined
  if (!b64) return result

  const ctor = getBufferCtor()
  if (!ctor) return result

  let buf: ByteBuffer
  try {
    buf = ctor.from(b64, 'base64')
  } catch {
    return result
  }

  const statsText = extractJSONAt(buf, '{"totalListenSeconds"', ctor)
  if (statsText) {
    try {
      result.playStats = JSON.parse(statsText)
    } catch {}
  }

  const recentText = extractJSONAt(buf, '[{"source"', ctor)
  if (recentText) {
    try {
      const parsed = JSON.parse(recentText)
      if (Array.isArray(parsed)) result.recentPlayed = parsed
    } catch {}
  }

  return result
}

// 最近播放条目（KMusic）转落雪 MusicInfo。
const kMusicRecentToMusicInfo = (item: any): LX.Music.MusicInfo | null => {
  if (!item || !item.source) return null
  let meta: any = null
  try {
    meta = item.rawJson ? JSON.parse(item.rawJson) : null
  } catch {
    meta = null
  }
  const base: Record<string, any> = {
    name: item.name ?? '',
    singer: item.artist ?? meta?.singer ?? '',
    source: item.source,
    songmid:
      meta?.songmid ?? meta?.songId ?? meta?.id ?? item.sourceId ?? item.id,
    interval: item.duration ? `${item.duration}` : (meta?.interval ?? ''),
    albumName: item.album ?? meta?.albumName ?? '',
    hash: meta?.hash,
    strMediaMid: meta?.strMediaMid,
    songId: meta?.songId,
    albumMid: meta?.albumMid,
    copyrightId: meta?.copyrightId,
    img: item.coverURL ?? meta?.pic ?? '',
  }
  if (meta) {
    for (const key of Object.keys(meta)) {
      if (base[key] === undefined) base[key] = meta[key]
    }
  }
  return toNewMusicInfo(base)
}

/**
 * 把最近播放转为落雪的播放历史条目。
 *
 * 注意：KMusic 的最近播放只按时间倒序存储，**不带时间戳**，
 * 这里按「每首间隔 1 分钟」从当前时间向前近似推算 playedAt，以保留原有顺序。
 */
export const kMusicRecentToPlayHistory = (recent: any[]): LX.Player.PlayHistoryItem[] => {
  const now = Date.now()
  const list: LX.Player.PlayHistoryItem[] = []

  // recent 是倒序（最近在前），历史也是倒序，因此按 index 递增向过去推。
  for (let i = 0; i < recent.length; i++) {
    const musicInfo = kMusicRecentToMusicInfo(recent[i])
    if (!musicInfo) continue
    const playedAt = now - i * 60 * 1000
    list.push({
      id: `${musicInfo.id}_${playedAt}`,
      musicInfo,
      playedAt,
      playTime: 0,
      maxTime: 0,
      listId: null,
      source: 'List',
    })
  }
  return list
}

