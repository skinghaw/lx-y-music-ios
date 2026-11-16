import { getData, saveData } from '@/plugins/storage'
import playerState from '@/store/player/state'
import { log } from '@/utils/log'

/**
 * 听歌统计（听歌报告）。
 *
 * 设计要点 —— **为多设备同步而生**：
 * 每条记录都带 `deviceId`，累加只发生在「本设备 + 当天 / 本设备 + 本首歌」这一行上；
 * 云端合并时按 (id, deviceId) 取**最大值**（而不是相加），展示时再跨设备求和。
 * 这样 iPhone 听 3 小时、iPad 听 1 小时，报告就是 4 小时，且同一份数据同步 N 次
 * 也不会越滚越大（相加式合并的经典重复计数问题）。
 */

const STORAGE_KEY = '@play_stats_v1'
const MAX_DAY_ENTRIES = 800
const MAX_SONG_ENTRIES = 1200
const SAVE_DEBOUNCE_MS = 5000

export interface PlayStatsDayEntry {
  /** 日期 yyyy-MM-dd */
  id: string
  deviceId: string
  playStarts: number
  listenedSeconds: number
}

export interface PlayStatsSongEntry {
  /** 歌曲 id */
  id: string
  deviceId: string
  name: string
  artist: string
  playCount: number
  listenedSeconds: number
}

export interface PlayStatsData {
  version: 1
  deviceId: string
  dayStats: PlayStatsDayEntry[]
  songStats: PlayStatsSongEntry[]
  updatedAt: number
}

export interface PlayStatsSummary {
  totalListenSeconds: number
  totalPlayStarts: number
  /** 按日期汇总（跨设备求和），按日期倒序 */
  days: Array<{ id: string, playStarts: number, listenedSeconds: number }>
  /** 按月份汇总（YYYY-MM），按月份倒序 */
  months: Array<{ id: string, playStarts: number, listenedSeconds: number }>
  /** 按歌曲汇总（跨设备求和），按收听时长倒序 */
  songs: Array<{ id: string, name: string, artist: string, playCount: number, listenedSeconds: number }>
  /** 按音乐人汇总（从歌曲的 artist 字段拆分、跨设备求和），按收听时长倒序 */
  artists: Array<{ name: string, playCount: number, listenedSeconds: number }>
  today: { playStarts: number, listenedSeconds: number }
}

const createData = (): PlayStatsData => ({
  version: 1,
  deviceId: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
  dayStats: [],
  songStats: [],
  updatedAt: 0,
})

let data: PlayStatsData = createData()
let initialized = false
let saveTimer: ReturnType<typeof setTimeout> | null = null

/** 当前歌曲的进度锚点：用于把「引擎位置」换算成播放时长增量 */
let lastPosition = 0
/** 上一次进度回调的真实时间（ms）：与位置增量交叉校验，过滤 seek */
let lastTickAt = 0
let lastMusicId: string | null = null
/** 已计过「播放次数」的歌曲：同一首歌重复进入播放信息只算一次 */
let lastStartMusicId: string | null = null
/** 上一次计次的时间：允许「单曲循环」在间隔足够久后再次计数 */
let lastStartAt = 0

const todayId = () => {
  const d = new Date()
  const m = `${d.getMonth() + 1}`.padStart(2, '0')
  const day = `${d.getDate()}`.padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

const scheduleSave = () => {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    void flushPlayStats()
  }, SAVE_DEBOUNCE_MS)
}

const trim = () => {
  if (data.dayStats.length > MAX_DAY_ENTRIES) {
    data.dayStats = [...data.dayStats]
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, MAX_DAY_ENTRIES)
  }
  if (data.songStats.length > MAX_SONG_ENTRIES) {
    data.songStats = [...data.songStats]
      .sort((a, b) => b.listenedSeconds - a.listenedSeconds)
      .slice(0, MAX_SONG_ENTRIES)
  }
}

export const flushPlayStats = async() => {
  if (!initialized) return
  data.updatedAt = Date.now()
  trim()
  try {
    await saveData(STORAGE_KEY, data)
    // 通知同步层：数据有变化了（5s debounce 落盘一次）。同步层自己做 2 分钟节流，
    // 真正上传频率很低；用事件解耦避免 playStats ↔ webdavSync 循环依赖。
    try { global.app_event?.playStatsUpdated?.() } catch { /* 同步层未初始化 */ }
  } catch (err: any) {
    log.error(`[playStats] 保存失败: ${err?.message ?? err}`)
  }
}

export const initPlayStats = async() => {
  if (initialized) return
  try {
    const stored = await getData<PlayStatsData | null>(STORAGE_KEY)
    if (stored && Array.isArray(stored.dayStats) && Array.isArray(stored.songStats)) {
      data = {
        ...createData(),
        ...stored,
        version: 1,
        deviceId: stored.deviceId || createData().deviceId,
      }
    }
  } catch (err: any) {
    log.error(`[playStats] 读取失败: ${err?.message ?? err}`)
  }
  initialized = true
}

export const getPlayStatsData = (): PlayStatsData => data

const getDayEntry = (dateId: string): PlayStatsDayEntry => {
  let entry = data.dayStats.find(item => item.id === dateId && item.deviceId === data.deviceId)
  if (!entry) {
    entry = { id: dateId, deviceId: data.deviceId, playStarts: 0, listenedSeconds: 0 }
    data.dayStats.push(entry)
  }
  return entry
}

const getSongEntry = (musicId: string, name: string, artist: string): PlayStatsSongEntry => {
  let entry = data.songStats.find(item => item.id === musicId && item.deviceId === data.deviceId)
  if (!entry) {
    entry = { id: musicId, deviceId: data.deviceId, name, artist, playCount: 0, listenedSeconds: 0 }
    data.songStats.push(entry)
  } else {
    // 歌名/歌手可能被后续元数据补全（例如换源后拿到更准确的信息）
    if (name) entry.name = name
    if (artist) entry.artist = artist
  }
  return entry
}

/**
 * 取当前播放歌曲的「音乐信息」。
 * playMusicInfo.musicInfo 可能是下载任务（ListItem），其真实信息藏在 metadata 里，
 * 统计只关心 name/singer/id，所以在这里统一解包一次。
 */
const getCurrentMusicInfo = (): LX.Music.MusicInfo | null => {
  const rawInfo = playerState.playMusicInfo.musicInfo
  if (!rawInfo) return null
  return ('progress' in rawInfo ? rawInfo.metadata.musicInfo : rawInfo) ?? null
}

/** 新歌开始播放时调用（一次播放计一次） */
export const recordPlayStart = () => {
  if (!initialized) return
  const musicInfo = getCurrentMusicInfo()
  if (!musicInfo) return
  // 同一首歌：60 秒内的重复「进入播放信息」不算新的一次（切源 / 重载 URL 会重复触发）；
  // 超过 60 秒仍然停在同一首（单曲循环）则照常计次。
  const now = Date.now()
  if (lastStartMusicId === musicInfo.id && now - lastStartAt < 60_000) return
  lastStartMusicId = musicInfo.id
  lastStartAt = now
  if (lastMusicId !== musicInfo.id) {
    lastMusicId = musicInfo.id
    lastPosition = 0
  }
  const day = getDayEntry(todayId())
  day.playStarts += 1
  const song = getSongEntry(musicInfo.id, musicInfo.name, musicInfo.singer ?? '')
  song.playCount += 1
  scheduleSave()
}

/**
 * 播放进度每前进一点就累计时长。
 *
 * 用「位置增量」和「真实经过时间」两个量交叉校验：
 *   - 位置没前进（暂停 / 拖回去）→ 不计；
 *   - 位置跳得比真实时间还快（拖进度条、seek）→ 不计；
 *   - 单次最多计 `maxStepSeconds`（默认 3 秒），防止 App 被系统挂起很久后
 *     一次补进一大段；回前台补计时显式传大值，但仍受真实经过时间约束。
 * 这样前台、后台、锁屏（回调间隔可能是 1s 也可能 3~5s）都能算准，
 * 而拖动进度条仍然是 0 时长。
 */
export const recordPlayTime = (position: number, maxStepSeconds = 3) => {
  if (!initialized) return
  const now = Date.now()
  if (!playerState.isPlay) {
    lastPosition = position
    lastTickAt = now
    return
  }
  const musicInfo = getCurrentMusicInfo()
  if (!musicInfo) {
    lastPosition = position
    lastTickAt = now
    return
  }
  if (lastMusicId !== musicInfo.id) {
    lastMusicId = musicInfo.id
    lastPosition = position
    lastTickAt = now
    return
  }
  const delta = position - lastPosition
  const elapsed = (now - lastTickAt) / 1000
  lastPosition = position
  lastTickAt = now
  if (delta <= 0) return
  // 位置前进得比真实经过时间还多 → 这是 seek，不是播放
  if (delta > elapsed + 1) return
  const counted = Math.min(delta, elapsed > 0 ? elapsed : delta, maxStepSeconds)
  if (counted <= 0) return

  const day = getDayEntry(todayId())
  day.listenedSeconds += counted
  const song = getSongEntry(musicInfo.id, musicInfo.name, musicInfo.singer ?? '')
  song.listenedSeconds += counted
  scheduleSave()
}

/**
 * 直接累加「已确认在播放」的秒数（不做位置校验）。
 *
 * 专供后台/锁屏的墙钟记账（见 `core/playStatsClock.ts`）：
 * 进入后台时开锚点、暂停/切歌/回前台时结算，中间这段时间播放器一直在播，
 * 不存在 seek，所以不需要位置交叉校验。反过来，后台期间 `nowPlayTime` 根本
 * 不刷新，用位置增量去算只会得到 0（这就是旧实现要靠每 3 秒唤醒 JS 取一次
 * 位置的原因）。
 */
export const addListenedSeconds = (seconds: number) => {
  if (!initialized || !(seconds > 0)) return
  const musicInfo = getCurrentMusicInfo()
  if (!musicInfo) return
  // 与 recordPlayTime 共用同一套锚点：切歌后第一次前台回调不会因为 lastMusicId
  // 不匹配而白丢一拍
  lastMusicId = musicInfo.id
  const day = getDayEntry(todayId())
  day.listenedSeconds += seconds
  const song = getSongEntry(musicInfo.id, musicInfo.name, musicInfo.singer ?? '')
  song.listenedSeconds += seconds
  scheduleSave()
}

/**
 * 重置位置基线。
 *
 * 后台墙钟结算后必须调用：`lastPosition` / `lastTickAt` 还停在进后台之前的值，
 * 直接回前台会让下一次 recordPlayTime 看到「位置猛增 + 真实经过时间也很大」，
 * 把整段后台时长当成一次 seek 丢掉（或反过来重复累加）。
 */
export const resetPlayTimeBaseline = (position: number) => {
  lastPosition = position
  lastTickAt = Date.now()
  const musicInfo = getCurrentMusicInfo()
  if (musicInfo) lastMusicId = musicInfo.id
}

/** 跨设备汇总后的报告数据 */export const getPlayStatsSummary = (rangePrefix?: string | null): PlayStatsSummary => {
  // 月度 / 年度视图按日期前缀过滤（'2026-11' 或 '2026'）。
  // 歌曲榜没有日期维度（累计值），始终是全部时间，UI 上会注明。
  const daySource = rangePrefix
    ? data.dayStats.filter(item => item.id.startsWith(rangePrefix))
    : data.dayStats
  const dayMap = new Map<string, { id: string, playStarts: number, listenedSeconds: number }>()
  for (const item of daySource) {
    const target = dayMap.get(item.id) ?? { id: item.id, playStarts: 0, listenedSeconds: 0 }
    target.playStarts += item.playStarts
    target.listenedSeconds += item.listenedSeconds
    dayMap.set(item.id, target)
  }
  const songMap = new Map<string, { id: string, name: string, artist: string, playCount: number, listenedSeconds: number }>()
  for (const item of data.songStats) {
    const target = songMap.get(item.id) ?? {
      id: item.id,
      name: item.name,
      artist: item.artist,
      playCount: 0,
      listenedSeconds: 0,
    }
    target.playCount += item.playCount
    target.listenedSeconds += item.listenedSeconds
    if (!target.name && item.name) target.name = item.name
    if (!target.artist && item.artist) target.artist = item.artist
    songMap.set(item.id, target)
  }

  const days = [...dayMap.values()].sort((a, b) => (a.id < b.id ? 1 : -1))
  const monthMap = new Map<string, { id: string, playStarts: number, listenedSeconds: number }>()
  for (const item of days) {
    const monthId = item.id.slice(0, 7)
    const target = monthMap.get(monthId) ?? { id: monthId, playStarts: 0, listenedSeconds: 0 }
    target.playStarts += item.playStarts
    target.listenedSeconds += item.listenedSeconds
    monthMap.set(monthId, target)
  }
  const months = [...monthMap.values()].sort((a, b) => (a.id < b.id ? 1 : -1))
  const songs = [...songMap.values()].sort((a, b) => b.listenedSeconds - a.listenedSeconds)
  // 音乐人榜：从歌曲的 artist 字段聚合。一首歌有多个歌手时按分隔符拆开，
  // 同一首歌里重复出现的名字只计一次，避免「周杰伦 / 周杰伦」双计。
  const artistMap = new Map<string, { name: string, playCount: number, listenedSeconds: number }>()
  for (const song of songs) {
    const names = [...new Set(
      String(song.artist || '')
        .split(/\s*[/、,，&]\s*/)
        .map(name => name.trim())
        .filter(Boolean),
    )]
    if (!names.length) continue
    for (const name of names) {
      const target = artistMap.get(name) ?? { name, playCount: 0, listenedSeconds: 0 }
      target.playCount += song.playCount
      target.listenedSeconds += song.listenedSeconds
      artistMap.set(name, target)
    }
  }
  const artists = [...artistMap.values()].sort((a, b) => b.listenedSeconds - a.listenedSeconds)
  const totalListenSeconds = days.reduce((sum, d) => sum + d.listenedSeconds, 0)
  const totalPlayStarts = days.reduce((sum, d) => sum + d.playStarts, 0)
  const today = dayMap.get(todayId()) ?? { id: todayId(), playStarts: 0, listenedSeconds: 0 }

  return {
    totalListenSeconds,
    totalPlayStarts,
    days,
    months,
    songs,
    artists,
    today: { playStarts: today.playStarts, listenedSeconds: today.listenedSeconds },
  }
}

/**
 * 合并云端统计：同一 (id, deviceId) 取较大值。
 * 取 max 而不是相加，保证「同一份数据被同步多次」不会重复计数；
 * 不同设备的数据天然是不同的行，展示时求和即得真实总时长。
 */
export const mergePlayStats = (remote: PlayStatsData | null | undefined): boolean => {
  if (!remote || !Array.isArray(remote.dayStats)) return false
  let changed = false

  const dayKey = (item: PlayStatsDayEntry) => `${item.id}__${item.deviceId}`
  const dayMap = new Map(data.dayStats.map(item => [dayKey(item), item]))
  for (const item of remote.dayStats) {
    if (!item || typeof item.id !== 'string') continue
    const key = dayKey(item)
    const local = dayMap.get(key)
    if (!local) {
      const next = {
        id: item.id,
        deviceId: item.deviceId || 'unknown',
        playStarts: Number(item.playStarts) || 0,
        listenedSeconds: Number(item.listenedSeconds) || 0,
      }
      data.dayStats.push(next)
      dayMap.set(key, next)
      changed = true
    } else if ((Number(item.playStarts) || 0) > local.playStarts || (Number(item.listenedSeconds) || 0) > local.listenedSeconds) {
      local.playStarts = Math.max(local.playStarts, Number(item.playStarts) || 0)
      local.listenedSeconds = Math.max(local.listenedSeconds, Number(item.listenedSeconds) || 0)
      changed = true
    }
  }

  const songKey = (item: PlayStatsSongEntry) => `${item.id}__${item.deviceId}`
  const songMap = new Map(data.songStats.map(item => [songKey(item), item]))
  for (const item of remote.songStats ?? []) {
    if (!item || typeof item.id !== 'string') continue
    const key = songKey(item)
    const local = songMap.get(key)
    if (!local) {
      const next = {
        id: item.id,
        deviceId: item.deviceId || 'unknown',
        name: item.name || '',
        artist: item.artist || '',
        playCount: Number(item.playCount) || 0,
        listenedSeconds: Number(item.listenedSeconds) || 0,
      }
      data.songStats.push(next)
      songMap.set(key, next)
      changed = true
    } else if ((Number(item.playCount) || 0) > local.playCount || (Number(item.listenedSeconds) || 0) > local.listenedSeconds) {
      local.playCount = Math.max(local.playCount, Number(item.playCount) || 0)
      local.listenedSeconds = Math.max(local.listenedSeconds, Number(item.listenedSeconds) || 0)
      if (item.name) local.name = item.name
      if (item.artist) local.artist = item.artist
      changed = true
    }
  }

  if (changed) scheduleSave()
  return changed
}

/** 导入 KMusic 的 kmusic_play_stats_v1（单设备、无 deviceId） */
export const importKMusicPlayStats = (raw: any): boolean => {
  if (!raw || typeof raw !== 'object') return false
  const dayStats = Array.isArray(raw.dayStats) ? raw.dayStats : []
  const songStats = Array.isArray(raw.songStats) ? raw.songStats : []
  if (!dayStats.length && !songStats.length) return false

  const remote: PlayStatsData = {
    version: 1,
    deviceId: 'kmusic',
    dayStats: dayStats
      .filter((item: any) => item && typeof item.id === 'string')
      .map((item: any) => ({
        id: item.id,
        deviceId: 'kmusic',
        playStarts: Number(item.playStarts) || 0,
        listenedSeconds: Number(item.listenedSeconds) || 0,
      })),
    songStats: songStats
      .filter((item: any) => item && typeof item.id === 'string')
      .map((item: any) => ({
        id: item.id,
        deviceId: 'kmusic',
        name: item.name || '',
        artist: item.artist || '',
        playCount: Number(item.playCount) || 0,
        listenedSeconds: Number(item.listenedSeconds) || 0,
      })),
    updatedAt: Date.now(),
  }
  return mergePlayStats(remote)
}
