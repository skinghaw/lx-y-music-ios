import { getData, saveData, removeData } from '@/plugins/storage'
import { storageDataPrefix } from '@/config/constant'
import { log } from '@/utils/log'
import { AppState } from 'react-native'
import BackgroundTimer from 'react-native-background-timer'

/**
 * 「换平台匹配」结果全局缓存表（原歌曲 id → 换到的**平台**歌曲）。
 *
 * ⚠️ 命名说明（2026-11-18 用户纠正）：
 *   这里缓存的是「换到哪个**平台**」（kw/kg/tx…），不是「换到哪个音源脚本」。
 *   「音源」在落雪/本项目的语里指 `user_api_xxx` 那种音源脚本（澜音音源、墨澜聚合…），
 *   由 `common.apiSource` 决定，与本表无关 —— 换音源不需要任何匹配缓存，
 *   因为歌还是同一首、平台也没变，只是换了个脚本去取链。
 *
 * 背景（2026-11-11 用户需求）：
 *   歌单里长按歌曲手动换平台、播放页手动换平台、失败链自动换平台，
 *   这三种情况的**结果**都值得记下来 —— 下次再播同一首歌时直接去那个平台取链，
 *   不用再从放不出来的原平台重来一遍（原平台可能就是没版权/没音质）。
 *
 * 与 `meta.toggleMusicInfo` 的分工：
 *   - `meta.toggleMusicInfo` 只存在于**那一条歌单记录**里。同一首歌如果出现在
 *     搜索结果、排行榜、另一个歌单里，那些副本没有这个 meta，换平台结果就丢了。
 *   - 本表按「歌曲 id」记，跨歌单 / 跨入口都命中，是真正的全局缓存。
 *   - 写回歌单仍然保留（列表刷新后歌名歌手不变，且旧版本数据还能用）。
 *
 * 只存「换到哪首歌」，不是缓存整首歌的音频；用户可在
 * 「设置 → 播放设置 → 清理缓存 → 换平台匹配缓存」里一键清空。
 */
export interface PlatformMatchEntry {
  /** 换到的目标歌曲（目标平台的歌曲信息，够 getMusicUrl 用） */
  toggled: LX.Music.MusicInfoOnline
  /** 写入时间（毫秒），用于淘汰最旧的条目 */
  updatedAt: number
}

interface PlatformMatchCacheFile {
  v: number
  items: Record<string, PlatformMatchEntry>
}

/** 结构版本：字段调整时 +1，旧缓存自动失效 */
const CACHE_VERSION = 1
/** 条数上限：够覆盖常听的几千首里的换平台部分，又不会无限涨 */
const MAX_ENTRIES = 800
/** 落盘节流：连续换平台（失败链批量换）时不要每次都写盘 */
const FLUSH_DELAY = 2000

const storageKey = storageDataPrefix.platformMatchCache
const legacyStorageKey = storageDataPrefix.toggleSourceCacheLegacy

const cache = new Map<string, PlatformMatchEntry>()
let loaded = false
let loading: Promise<void> | null = null
// ⚠️ 必须用 BackgroundTimer：普通 setTimeout 在 iOS 切后台后会被挂起，
// 用户「换到平台 → 立刻锁屏/切后台 → 杀 App」时那一笔就永远不落盘，
// 下次启动等于没缓存（用户 2026-11-15 反馈「只有在 App 内这个缓存有效」）。
let flushTimer: number | null = null
/**
 * 有未落盘的改动。
 *
 * 旧实现用「flushTimer 是否为空」来代替这个语义，有两个漏写的口子：
 *   ① 定时器到期回调里先把 flushTimer 置 null 再 flush，若这中间又有写入，
 *      新排的定时器与旧判断互相覆盖；
 *   ② flushPlatformMatchCacheNow 在 timer 恰好已被清掉时直接 return ——
 *      「换平台成功 → 立刻退出」那一条就永远不落盘（用户反馈的「重启后缓存没生效」）。
 */
let dirty = false

const fillFrom = (data: PlatformMatchCacheFile | null | undefined) => {
  if (!data || data.v !== CACHE_VERSION || !data.items) return 0
  let count = 0
  for (const [key, entry] of Object.entries(data.items)) {
    if (!entry?.toggled?.id) continue
    cache.set(key, entry)
    count++
  }
  return count
}

const load = async() => {
  try {
    const count = fillFrom(await getData<PlatformMatchCacheFile>(storageKey))
    if (count > 0) {
      log.info(`[platformMatchCache] 已载入 ${count} 条换平台记录`)
      return
    }
    // 旧键迁移（2026-11-18 之前的「换源缓存」）。结构完全一样，直接搬过来，
    // 搬完删旧键 —— 否则老用户升级后这一次换平台记录全丢。
    const legacy = await getData<PlatformMatchCacheFile>(legacyStorageKey)
    const migrated = fillFrom(legacy)
    if (migrated > 0) {
      log.info(`[platformMatchCache] 已从旧键迁移 ${migrated} 条换平台记录`)
      // 直接写盘，不走 flush()：此刻 loaded 仍是 false，而 flush() 会等 load 完成
      // （等自己）—— 会死锁。
      await writeToDisk()
      void removeData(legacyStorageKey).catch(() => {})
    }
  } catch (err: any) {
    log.warn('[platformMatchCache] 读取失败:', err?.message ?? err)
  }
}

/** 启动时预热（幂等）。没预热也能用，只是首次读取前命中不到。 */
export const initPlatformMatchCache = (): void => {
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
export const ensurePlatformMatchLoaded = async(timeoutMs = 1500): Promise<void> => {
  if (loaded) return
  initPlatformMatchCache()
  if (!loading) return
  await Promise.race([
    loading,
    new Promise<void>((resolve) => { setTimeout(resolve, timeoutMs) }),
  ])
}

/** 真正写盘（调用方负责保证内存 Map 已经是完整数据） */
const writeToDisk = async(): Promise<void> => {
  const items: Record<string, PlatformMatchEntry> = {}
  for (const [key, entry] of cache) items[key] = entry
  await saveData(storageKey, { v: CACHE_VERSION, items } satisfies PlatformMatchCacheFile)
    .catch((err: any) => { log.warn('[platformMatchCache] 落盘失败:', err?.message ?? err) })
}

const flush = async() => {
  if (flushTimer != null) {
    BackgroundTimer.clearTimeout(flushTimer)
    flushTimer = null
  }
  if (!dirty) return
  // ⚠️ 预热还没完成时绝不能写：此时内存 Map 可能还是空的，写下去等于把磁盘上
  // 已有的换平台记录整份清掉（冷启动 + 用户几秒内就换平台就会踩到）。
  if (!loaded) {
    initPlatformMatchCache()
    if (loading) await loading.catch(() => {})
  }
  dirty = false
  await writeToDisk()
}

/**
 * 立即落盘（App 进后台 / 退出前调用，覆盖节流窗口内还没写的那一笔）。
 * 返回 Promise：退出流程必须先 await 它，否则 saveData 还没写完进程就没了。
 */
export const flushPlatformMatchCacheNow = async(): Promise<void> => {
  await flush()
}

const scheduleFlush = () => {
  dirty = true
  if (flushTimer != null) return
  // BackgroundTimer：切后台后依然会到期，保证「换平台后立刻锁屏」也能写入磁盘
  flushTimer = BackgroundTimer.setTimeout(() => {
    flushTimer = null
    void flush()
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
 * 取这首歌记录过的换平台目标（同步）。
 * 返回 null 表示没有记录，或记录的就是原平台（等于没换）。
 */
export const getCachedPlatformMatch = (
  originId: string | null | undefined,
  originPlatform?: string,
): LX.Music.MusicInfoOnline | null => {
  if (!originId) return null
  const entry = cache.get(originId)
  if (!entry) return null
  if (originPlatform && entry.toggled.source === originPlatform) return null
  return entry.toggled
}

/**
 * 记住一次成功的换平台（手动换平台 / 失败链换平台都会走这里）。
 * 同一平台不算换平台，直接忽略。
 */
export const rememberPlatformMatch = (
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

/** 某首歌的换平台记录已失效（换到的平台也放不出来时调用） */
export const forgetPlatformMatch = (originId: string | null | undefined) => {
  if (!originId) return
  if (!cache.delete(originId)) return
  scheduleFlush()
}

export const getPlatformMatchCacheCount = () => cache.size

export const getPlatformMatchCacheKeys = () => [...cache.keys()]

/** 清空（清理缓存页「换平台匹配缓存」用） */
export const clearPlatformMatchCache = async() => {
  cache.clear()
  dirty = false
  if (flushTimer != null) {
    BackgroundTimer.clearTimeout(flushTimer)
    flushTimer = null
  }
  await Promise.all([
    removeData(storageKey),
    removeData(legacyStorageKey),
  ]).catch((err: any) => {
    log.warn('[platformMatchCache] 清除失败:', err?.message ?? err)
  })
}

// 模块加载即预热：播放路径是同步取值，等不了异步
initPlatformMatchCache()

// 切后台 / 被系统挂起前，把节流窗口内还没写盘的换平台结果立刻落盘。
// iOS 后台会冻结 JS 定时器，光靠 scheduleFlush 的那 2 秒节流很可能永远等不到
// —— 用户实测「换源后直接锁屏，下次启动这条缓存就没了」。
AppState.addEventListener('change', (state) => {
  if (state === 'active') return
  void flushPlatformMatchCacheNow()
})
