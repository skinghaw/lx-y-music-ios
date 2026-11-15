import { getData, saveData, removeData } from '@/plugins/storage'
import { storageDataPrefix } from '@/config/constant'
import { log } from '@/utils/log'
import { AppState } from 'react-native'
import BackgroundTimer from 'react-native-background-timer'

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
// ⚠️ 必须用 BackgroundTimer：普通 setTimeout 在 iOS 切后台后会被挂起，
// 用户「换到源 → 立刻锁屏/切后台 → 杀 App」时那一笔就永远不落盘，
// 下次启动等于没缓存（用户 2026-11-15 反馈「只有在 App 内这个缓存有效」）。
let flushTimer: number | null = null

const load = async() => {
  try {
    const data = await getData<ToggleSourceCacheFile>(storageKey)
    if (!data || data.v !== CACHE_VERSION || !data.items) return
    for (const [key, entry] of Object.entries(data.items)) {
      if (!entry?.toggled?.id) continue
      // 汽水没有明文播放地址，绝不能当「换源成功的结果」缓存下来：
      // 一旦写进去，之后每次取链都会优先命中它，然后卡在缓冲里反复匹配。
      // 这里顺手把旧版本（2026-11-15 那版）可能写坏的记录丢掉。
      if (entry.toggled.source === 'qs') continue
      cache.set(key, entry)
    }
    log.info(`[toggleSourceCache] 已载入 ${cache.size} 条换源记录`)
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

/**
 * 等缓存预热完成（带超时）。
 *
 * 播放取链路径用它：冷启动后用户往往几秒内就点歌，而 `getData` 是异步的 ——
 * 不 await 就会在「内存 Map 还是空的」时判定没命中，于是又把这首歌唱一遍跨平台搜索。
 * 超时只是兜底（存储异常时不能把播放卡死），正常几毫秒。
 */
export const ensureToggleSourceCacheLoaded = async(timeoutMs = 1500): Promise<void> => {
  if (loaded) return
  initToggleSourceCache()
  if (!loading) return
  await Promise.race([
    loading,
    new Promise<void>((resolve) => { setTimeout(resolve, timeoutMs) }),
  ])
}

const flush = () => {
  if (flushTimer != null) {
    BackgroundTimer.clearTimeout(flushTimer)
    flushTimer = null
  }
  const items: Record<string, ToggleSourceEntry> = {}
  for (const [key, entry] of cache) items[key] = entry
  void saveData(storageKey, { v: CACHE_VERSION, items } satisfies ToggleSourceCacheFile)
    .catch((err: any) => { log.warn('[toggleSourceCache] 落盘失败:', err?.message ?? err) })
}

/** 立即落盘（App 进后台 / 退出前调用，覆盖节流窗口内还没写的那一笔） */
export const flushToggleSourceCacheNow = () => {
  if (flushTimer == null) return
  flush()
}

const scheduleFlush = () => {
  if (flushTimer != null) return
  // BackgroundTimer：切后台后依然会到期，保证「换源后立刻锁屏」也能写入磁盘
  flushTimer = BackgroundTimer.setTimeout(() => {
    flush()
  }, FLUSH_DELAY)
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
  // 汽水只提供元信息，没有可直接播放的地址（见 rememberToggleSource 的说明）
  if (entry.toggled.source === 'qs') return null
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
  // 汽水只能提供元信息，取不到播放地址 —— 它不是可落盘的换源目标
  if (toggled.source === 'qs') return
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
    BackgroundTimer.clearTimeout(flushTimer)
    flushTimer = null
  }
  await removeData(storageKey).catch((err: any) => {
    log.warn('[toggleSourceCache] 清除失败:', err?.message ?? err)
  })
}

// 模块加载即预热：播放路径是同步取值，等不了异步
initToggleSourceCache()

// 切后台 / 被系统挂起前，把节流窗口内还没写盘的换源结果立刻落盘。
// iOS 后台会冻结 JS 定时器，光靠 scheduleFlush 的那 2 秒节流很可能永远等不到
// —— 用户实测「换源后直接锁屏，下次启动这条缓存就没了」。
AppState.addEventListener('change', (state) => {
  if (state === 'active') return
  flushToggleSourceCacheNow()
})
