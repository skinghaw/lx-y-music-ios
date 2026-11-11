import { getData, saveData, removeData } from '@/plugins/storage'
import { storageDataPrefix } from '@/config/constant'
import { log } from '@/utils/log'

/**
 * 「换源结果」全局缓存表（原歌曲 id → 换到的平台歌曲）。
 *
 * 背景（2026-11-11 用户需求）：
 *   歌单里长按歌曲手动换源、播放页手动换平台、失败策略自动换源/换平台，
 *   这三种情况的**结果**都值得记下来 —— 下次再播同一首歌时直接去那个平台取链，
 *   不用再从放不出来的原平台重来一遍（原平台可能就是没版权/没音质）。
 *
 * 与 `meta.toggleMusicInfo` 的分工：
 *   - `meta.toggleMusicInfo` 只存在于**那一条歌单记录**里。同一首歌如果出现在
 *     搜索结果、排行榜、另一个歌单里，那些副本没有这个 meta，换源结果就丢了。
 *   - 本表按「歌曲 id」记，跨歌单 / 跨入口都命中，是真正的全局缓存。
 *   - 写回歌单仍然保留（列表刷新后歌名歌手不变，且旧版本数据还能用）。
 *
 * 只存「换到哪首歌」，不是缓存整首歌的音频；用户可在
 * 「设置 → 播放设置 → 资源管理器 → 换源匹配缓存」里一键清空。
 */
export interface ToggleSourceEntry {
  /** 换到的目标歌曲（原平台的歌曲信息，够 getMusicUrl 用） */
  toggled: LX.Music.MusicInfoOnline
  /** 写入时间（毫秒），用于淘汰最旧的条目 */
  updatedAt: number
}

interface ToggleSourceCacheFile {
  v: number
  items: Record<string, ToggleSourceEntry>
}

/** 结构版本：字段调整时 +1，旧缓存自动失效 */
const CACHE_VERSION = 1
/** 条数上限：够覆盖常听的几千首里的换源部分，又不会无限涨 */
const MAX_ENTRIES = 800
/** 落盘节流：连续换源（失败链批量换）时不要每次都写盘 */
const FLUSH_DELAY = 2000

const storageKey = storageDataPrefix.toggleSourceCache

const cache = new Map<string, ToggleSourceEntry>()
let loaded = false
let loading: Promise<void> | null = null
let flushTimer: ReturnType<typeof setTimeout> | null = null

const load = async() => {
  try {
    const data = await getData<ToggleSourceCacheFile>(storageKey)
    if (!data || data.v !== CACHE_VERSION || !data.items) return
    for (const [key, entry] of Object.entries(data.items)) {
      if (!entry?.toggled?.id) continue
      cache.set(key, entry)
    }
  } catch (err: any) {
    log.warn('[toggleSourceCache] 读取失败:', err?.message ?? err)
  }
}

/** 启动时预热（幂等）。没预热也能用，只是首次读取前命中不到。 */
export const initToggleSourceCache = (): void => {
  if (loaded || loading) return
  loading = load().finally(() => {
    loaded = true
    loading = null
  })
}

const flush = () => {
  flushTimer = null
  const items: Record<string, ToggleSourceEntry> = {}
  for (const [key, entry] of cache) items[key] = entry
  void saveData(storageKey, { v: CACHE_VERSION, items } satisfies ToggleSourceCacheFile)
    .catch((err: any) => { log.warn('[toggleSourceCache] 落盘失败:', err?.message ?? err) })
}

const scheduleFlush = () => {
  if (flushTimer != null) return
  flushTimer = setTimeout(flush, FLUSH_DELAY)
}

/** 淘汰最旧条目，保证不超过上限 */
const trim = () => {
  if (cache.size <= MAX_ENTRIES) return
  const entries = [...cache.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)
  const removeCount = cache.size - MAX_ENTRIES
  for (let i = 0; i < removeCount; i++) cache.delete(entries[i][0])
}

/**
 * 取这首歌记录过的换源目标（同步）。
 * 返回 null 表示没有记录，或记录的就是原平台（等于没换）。
 */
export const getCachedToggleSource = (
  originId: string | null | undefined,
  originSource?: string,
): LX.Music.MusicInfoOnline | null => {
  if (!originId) return null
  const entry = cache.get(originId)
  if (!entry) return null
  if (originSource && entry.toggled.source === originSource) return null
  return entry.toggled
}

/**
 * 记住一次成功的换源（手动换平台 / 自动换源 / 失败链换平台都会走这里）。
 * 同一平台不算换源，直接忽略。
 */
export const rememberToggleSource = (
  origin: LX.Music.MusicInfo | null | undefined,
  toggled: LX.Music.MusicInfoOnline | null | undefined,
) => {
  if (!origin?.id || !toggled?.id) return
  if (origin.source === toggled.source) return
  if (origin.id === toggled.id) return
  const prev = cache.get(origin.id)
  // 同一条记录重复写入：只更新时间，避免无意义的落盘
  if (prev && prev.toggled.id === toggled.id && prev.toggled.source === toggled.source) return
  cache.set(origin.id, { toggled, updatedAt: Date.now() })
  trim()
  scheduleFlush()
}

/** 某首歌的换源记录已失效（换到的平台也放不出来时调用） */
export const forgetToggleSource = (originId: string | null | undefined) => {
  if (!originId) return
  if (!cache.delete(originId)) return
  scheduleFlush()
}

export const getToggleSourceCacheCount = () => cache.size

export const getToggleSourceCacheKeys = () => [...cache.keys()]

/** 清空（设置页「换源匹配缓存」用） */
export const clearToggleSourceCache = async() => {
  cache.clear()
  if (flushTimer != null) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  await removeData(storageKey).catch((err: any) => {
    log.warn('[toggleSourceCache] 清除失败:', err?.message ?? err)
  })
}

// 模块加载即预热：播放路径是同步取值，等不了异步
initToggleSourceCache()
