// 听歌报告统计核心。
//
// 数据来源：
//  1. KMusic 备份导入的统计快照（kmusic_play_stats_v1），字段：
//     { totalListenSeconds, totalPlayStarts, dayStats: [{id:'YYYY-MM-DD', playStarts, listenedSeconds}],
//       songStats: [{id, name, artist, playCount, listenedSeconds}] }
//  2. 本机后续播放：由 recordPlayStats 实时累加进同一份快照（不再在读取时反查播放历史，
//     避免「快照 + 增量」两套口径导致重复计算）。
//  3. 没有快照时，首次用播放历史聚合成基线。
//
// 这样报告始终等于「导入的历史 + 本机新听的」，且只需一次读盘。

import { storageDataPrefix } from '@/config/constant'
import { getData, removeData, saveData } from '@/plugins/storage'
import { getPlayHistory } from '@/utils/data'

export interface DayStat {
  /** YYYY-MM-DD */
  id: string
  playStarts: number
  listenedSeconds: number
}

export interface SongStat {
  id: string
  name: string
  artist: string
  playCount: number
  listenedSeconds: number
}

export interface ArtistStat {
  name: string
  playCount: number
  listenedSeconds: number
}

export interface PlayStatsSnapshot {
  totalListenSeconds: number
  totalPlayStarts: number
  dayStats: DayStat[]
  songStats: SongStat[]
  /** 导入时间戳（0 = 由本机播放历史聚合而来，非导入） */
  importedAt: number
  /** 数据来源标记 */
  source: 'kmusic'
}

export interface PlayStatsReport {
  source: 'kmusic' | 'local' | 'none'
  totalListenSeconds: number
  totalPlayStarts: number
  /** 有记录的天数 */
  activeDays: number
  /** 今日听歌秒数 */
  todaySeconds: number
  /** 近 7 天秒数 */
  weekSeconds: number
  /** 近 30 天秒数 */
  monthSeconds: number
  /** 最佳单日（秒）与日期 */
  bestDay: { date: string; seconds: number } | null
  /** 最爱歌曲（按播放次数降序） */
  topSongs: SongStat[]
  /** 最爱歌手（按播放次数降序） */
  topArtists: ArtistStat[]
  /** 近 30 天趋势（缺失日期补 0） */
  trend: Array<{ date: string; seconds: number }>
}

const toDayId = (date: Date): string => {
  const y = date.getFullYear()
  const m = `${date.getMonth() + 1}`.padStart(2, '0')
  const d = `${date.getDate()}`.padStart(2, '0')
  return `${y}-${m}-${d}`
}

const safeNumber = (val: any): number => {
  const n = Number(val)
  return Number.isFinite(n) && n > 0 ? n : 0
}

// 归一化 KMusic 的 play stats 原始数据（做防御性校验，避免脏数据破坏报告）。
export const normalizeKMusicPlayStats = (raw: any): PlayStatsSnapshot | null => {
  if (!raw || typeof raw !== 'object') return null
  const dayStatsRaw = Array.isArray(raw.dayStats) ? raw.dayStats : []
  const songStatsRaw = Array.isArray(raw.songStats) ? raw.songStats : []

  const dayStats: DayStat[] = dayStatsRaw
    .filter((d: any) => d && typeof d.id === 'string')
    .map((d: any) => ({
      id: d.id,
      playStarts: safeNumber(d.playStarts),
      listenedSeconds: safeNumber(d.listenedSeconds),
    }))

  const songStats: SongStat[] = songStatsRaw
    .filter((s: any) => s && (s.name || s.id))
    .map((s: any) => ({
      id: String(s.id ?? `${s.name ?? ''}|${s.artist ?? ''}`),
      name: String(s.name ?? ''),
      artist: String(s.artist ?? ''),
      playCount: safeNumber(s.playCount),
      listenedSeconds: safeNumber(s.listenedSeconds),
    }))

  if (!dayStats.length && !songStats.length) return null

  return {
    totalListenSeconds: safeNumber(raw.totalListenSeconds),
    totalPlayStarts: safeNumber(raw.totalPlayStarts),
    dayStats,
    songStats,
    importedAt: Date.now(),
    source: 'kmusic',
  }
}

export const savePlayStats = async (stats: PlayStatsSnapshot) => {
  await saveData(storageDataPrefix.playStats, stats)
}

export const getPlayStats = async (): Promise<PlayStatsSnapshot | null> => {
  return getData<PlayStatsSnapshot>(storageDataPrefix.playStats)
}

export const clearPlayStats = async () => {
  await removeData(storageDataPrefix.playStats)
}

// 由 dayStats + songStats 生成报告视图。
const buildReportFromSnapshot = (stats: PlayStatsSnapshot): PlayStatsReport => {
  const dayMap = new Map<string, DayStat>()
  for (const d of stats.dayStats) dayMap.set(d.id, d)

  const now = new Date()
  const todayId = toDayId(now)

  let todaySeconds = 0
  let weekSeconds = 0
  let monthSeconds = 0
  let bestDay: { date: string; seconds: number } | null = null
  let activeDays = 0

  for (const d of stats.dayStats) {
    // 只有真的听过（>0 秒）才算「听歌的一天」，避免导入的空白日把 activeDays / bestDay 拉偏
    if (d.listenedSeconds <= 0) continue
    activeDays++
    if (!bestDay || d.listenedSeconds > bestDay.seconds) {
      bestDay = { date: d.id, seconds: d.listenedSeconds }
    }
  }

  // 近 30 天趋势 + 今日/7天/30天汇总
  const trend: Array<{ date: string; seconds: number }> = []
  for (let i = 29; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)
    const id = toDayId(d)
    const seconds = dayMap.get(id)?.listenedSeconds ?? 0
    trend.push({ date: id, seconds })
    if (i <= 6) weekSeconds += seconds
    if (i <= 29) monthSeconds += seconds
  }
  todaySeconds = dayMap.get(todayId)?.listenedSeconds ?? 0

  const topSongs = [...stats.songStats]
    .sort((a, b) => b.playCount - a.playCount || b.listenedSeconds - a.listenedSeconds)
    .slice(0, 20)

  // 按歌手聚合
  const artistMap = new Map<string, ArtistStat>()
  for (const s of stats.songStats) {
    const name = s.artist || '未知歌手'
    const existed = artistMap.get(name)
    if (existed) {
      existed.playCount += s.playCount
      existed.listenedSeconds += s.listenedSeconds
    } else {
      artistMap.set(name, {
        name,
        playCount: s.playCount,
        listenedSeconds: s.listenedSeconds,
      })
    }
  }
  const topArtists = [...artistMap.values()]
    .sort((a, b) => b.playCount - a.playCount || b.listenedSeconds - a.listenedSeconds)
    .slice(0, 10)

  return {
    source: 'kmusic',
    totalListenSeconds: stats.totalListenSeconds,
    totalPlayStarts: stats.totalPlayStarts,
    activeDays,
    todaySeconds,
    weekSeconds,
    monthSeconds,
    bestDay,
    topSongs,
    topArtists,
    trend,
  }
}

// 用本地播放历史构建快照（无导入统计时的基线）。
const snapshotFromHistory = async (): Promise<PlayStatsSnapshot | null> => {
  const history = await getPlayHistory()
  if (!Array.isArray(history) || !history.length) return null

  const dayMap = new Map<string, DayStat>()
  const songMap = new Map<string, SongStat>()
  let totalSeconds = 0

  for (const item of history) {
    const seconds = safeNumber(item.playTime)
    const dayId = toDayId(new Date(item.playedAt))
    const day = dayMap.get(dayId) ?? { id: dayId, playStarts: 0, listenedSeconds: 0 }
    day.playStarts += 1
    day.listenedSeconds += seconds
    dayMap.set(dayId, day)

    totalSeconds += seconds

    const name = item.musicInfo?.name ?? ''
    const artist = item.musicInfo?.singer ?? ''
    const key = `${name}|${artist}`
    const song = songMap.get(key) ?? {
      id: key,
      name,
      artist,
      playCount: 0,
      listenedSeconds: 0,
    }
    song.playCount += 1
    song.listenedSeconds += seconds
    songMap.set(key, song)
  }

  if (!history.length) return null

  return {
    totalListenSeconds: totalSeconds,
    totalPlayStarts: history.length,
    dayStats: [...dayMap.values()],
    songStats: [...songMap.values()],
    // 0 表示「不是导入的」，报告页据此区分数据来源
    importedAt: 0,
    source: 'kmusic',
  }
}

// 取当前快照；没有就用播放历史建一份基线，保证后续累加不会丢旧记录。
const getOrBootstrapSnapshot = async (): Promise<PlayStatsSnapshot> => {
  const snapshot = await getPlayStats()
  if (snapshot && (snapshot.dayStats.length || snapshot.songStats.length)) return snapshot
  return (await snapshotFromHistory()) ?? {
    totalListenSeconds: 0,
    totalPlayStarts: 0,
    dayStats: [],
    songStats: [],
    importedAt: 0,
    source: 'kmusic',
  }
}

/** songStats 上限：按听歌时长保留前 N 首，防止快照随使用无限膨胀 */
const MAX_SONG_STATS = 800

// 实时累加一次播放（在播放历史记录成功时调用）。
// 串行化写盘，避免快速切歌时并发覆盖。
let recordQueue = Promise.resolve()

export const recordPlayStats = (params: {
  name: string
  artist: string
  seconds: number
}): Promise<void> => {
  const task = recordQueue
    .catch(() => {})
    .then(() => recordPlayStatsInternal(params))
  recordQueue = task.then(() => undefined, () => undefined)
  return task
}

const recordPlayStatsInternal = async ({ name, artist, seconds }: {
  name: string
  artist: string
  seconds: number
}): Promise<void> => {
  const secs = Math.max(0, Math.round(seconds))
  // 少于 5 秒的「划过去」不计入，避免误点把统计刷乱
  if (secs < 5) return

  const snapshot = await getOrBootstrapSnapshot()
  const dayId = toDayId(new Date())

  const dayMap = new Map<string, DayStat>(snapshot.dayStats.map((d) => [d.id, { ...d }]))
  const day = dayMap.get(dayId) ?? { id: dayId, playStarts: 0, listenedSeconds: 0 }
  day.playStarts += 1
  day.listenedSeconds += secs
  dayMap.set(dayId, day)

  const songKey = (s: SongStat) => `${s.name}|${s.artist}`
  const key = `${name}|${artist}`
  const songMap = new Map<string, SongStat>(snapshot.songStats.map((s) => [songKey(s), { ...s }]))
  const song = songMap.get(key) ?? { id: key, name, artist, playCount: 0, listenedSeconds: 0 }
  song.playCount += 1
  song.listenedSeconds += secs
  songMap.set(key, song)

  let songStats = [...songMap.values()]
  if (songStats.length > MAX_SONG_STATS) {
    songStats = songStats
      .sort((a, b) => b.listenedSeconds - a.listenedSeconds)
      .slice(0, MAX_SONG_STATS)
  }

  await savePlayStats({
    ...snapshot,
    totalListenSeconds: snapshot.totalListenSeconds + secs,
    totalPlayStarts: snapshot.totalPlayStarts + 1,
    dayStats: [...dayMap.values()],
    songStats,
  })
  global.app_event.playHistoryUpdated()
}

/** 构建听歌报告：快照已含本机实时累加的记录，直接生成视图即可。 */
export const buildPlayStatsReport = async (): Promise<PlayStatsReport> => {
  const snapshot = await getOrBootstrapSnapshot()
  if (snapshot.dayStats.length || snapshot.songStats.length) {
    const report = buildReportFromSnapshot(snapshot)
    // importedAt > 0 才是从 KMusic 备份导入的，否则是本机历史聚合
    return snapshot.importedAt > 0 ? report : { ...report, source: 'local' }
  }
  return {
    source: 'none',
    totalListenSeconds: 0,
    totalPlayStarts: 0,
    activeDays: 0,
    todaySeconds: 0,
    weekSeconds: 0,
    monthSeconds: 0,
    bestDay: null,
    topSongs: [],
    topArtists: [],
    trend: [],
  }
}

/** 时长格式化：秒 → "123小时45分" / "45分12秒" */
export const formatDuration = (seconds: number): string => {
  const total = Math.max(0, Math.floor(seconds))
  if (total < 60) return `${total}秒`
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  if (h > 0) return m > 0 ? `${h}小时${m}分` : `${h}小时`
  return `${m}分${total % 60}秒`
}
