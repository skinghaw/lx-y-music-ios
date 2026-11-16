import BackgroundTimer from 'react-native-background-timer'

import { storageDataPrefix } from '@/config/constant'
import { getData, saveData, removeDataMultiple } from '@/plugins/storage'
import { shouldCacheMusicUrl } from '@/core/cachePolicy'
import { log } from '@/utils/log'

/**
 * 播放地址缓存（2026-11-16 用户需求：「要能缓存播放地址，点一下秒播」）。
 *
 * 历史背景（这也是之前「老是记不住匹配到的播放地址」的原因）：
 *   早期个人构建为了少占存储，把 `player.cacheMusicUrl` 默认关掉，并且写入还被
 *   `core/cachePolicy.ts` 卡了一道 —— 于是**取到的地址从来不会留下**，同一首歌
 *   每次播放都要重新取链（在线源还要跨平台匹配一次），慢的时候就是 1~3 秒。
 *   预加载取到的地址也同样被丢弃，等于白取（见 core/player/preload.ts 的注释）。
 *
 * 现在改成真正缓存，但加了三条保护，避免「地址缓存成灾 / 缓存过期反而更慢」：
 *   1) **TTL**：平台返回的播放地址基本都带签名与有效期，过期后继续用只会立刻失败。
 *      默认 30 分钟（`MUSIC_URL_TTL_MS`），读的时候按写入时间判断，过期即删。
 *   2) **条数上限**：最多 800 条，按写入时间淘汰最旧（`MAX_ENTRIES`）。
 *   3) **索引**：单独存一份 `@music_url_index_v1`（键 → 时间），启动时据此批量清理
 *      过期条目，不必逐个 key 读内容。
 *
 * 与「换源匹配缓存」（utils/data/toggleSourceCache）的分工：
 *   - 换源表回答「这首歌该去哪个平台」（长期有效，用户真正在意的数据）；
 *   - 这里回答「那个平台的地址是什么」（短命、可随时重取）。
 */

/** 地址有效期：30 分钟。超过就当过期，重新取链（失败率远低于直接用旧地址） */
export const MUSIC_URL_TTL_MS = 30 * 60 * 1000
/** 缓存条数上限 */
const MAX_ENTRIES = 800
/** 索引落盘节流 */
const FLUSH_DELAY = 2000
/** 启动清理最多做一次，避免反复遍历 */
let pruned = false

interface MusicUrlEntry {
  /** 地址 */
  u: string
  /** 写入时间（ms） */
  t: number
}

const indexKey = storageDataPrefix.musicUrlIndex
const entryKey = (id: string, quality: string) => `${storageDataPrefix.musicUrl}${id}_${quality}`

/** 内存索引：存储键 → 写入时间。与磁盘上的条目一一对应 */
const index = new Map<string, number>()
let loaded = false
let loading: Promise<void> | null = null
let flushTimer: number | null = null
let dirty = false

const flushIndex = () => {
  if (flushTimer != null) {
    BackgroundTimer.clearTimeout(flushTimer)
    flushTimer = null
  }
  if (!dirty) return
  dirty = false
  const items: Record<string, number> = {}
  for (const [key, at] of index) items[key] = at
  void saveData(indexKey, { v: 1, items }).catch((err: any) => {
    log.warn('[musicUrlCache] 索引落盘失败:', err?.message ?? err)
  })
}

const scheduleFlush = () => {
  dirty = true
  if (flushTimer != null) return
  flushTimer = BackgroundTimer.setTimeout(() => {
    flushTimer = null
    flushIndex()
  }, FLUSH_DELAY)
}

/** 按时间淘汰：先删过期，再按上限删最旧 */
const trim = () => {
  const now = Date.now()
  const expired: string[] = []
  for (const [key, at] of index) {
    if (now - at > MUSIC_URL_TTL_MS) expired.push(key)
  }
  for (const key of expired) index.delete(key)
  if (expired.length) {
    void removeDataMultiple(expired).catch(() => {})
  }
  if (index.size <= MAX_ENTRIES) return
  const sorted = [...index.entries()].sort((a, b) => a[1] - b[1])
  const removeCount = index.size - MAX_ENTRIES
  const dropped: string[] = []
  for (let i = 0; i < removeCount; i++) {
    index.delete(sorted[i][0])
    dropped.push(sorted[i][0])
  }
  if (dropped.length) void removeDataMultiple(dropped).catch(() => {})
}

const load = async() => {
  try {
    const data = await getData<{ v: number, items: Record<string, number> }>(indexKey)
    if (data?.items && data.v === 1) {
      for (const [key, at] of Object.entries(data.items)) {
        if (!key || typeof at !== 'number') continue
        index.set(key, at)
      }
    }
  } catch (err: any) {
    log.warn('[musicUrlCache] 索引读取失败:', err?.message ?? err)
  }
  // 启动清一次：过期条目留着只会占存储（内容在 storage 里按 key 存，这里一并删掉）
  if (!pruned) {
    pruned = true
    trim()
  }
}

const ensureLoaded = async() => {
  if (loaded) return
  if (!loading) {
    loading = load().finally(() => {
      loaded = true
      loading = null
    })
  }
  await loading
}

/**
 * 读缓存的播放地址。过期或不合法返回空串（并把那条删掉）。
 */
export const getCachedMusicUrl = async(
  musicInfo: LX.Music.MusicInfo,
  quality?: LX.Quality | null,
): Promise<string> => {
  const key = entryKey(musicInfo.id, quality ?? 'default')
  try {
    const raw = await getData<MusicUrlEntry | string>(key)
    if (!raw) return ''
    // 老格式是「纯字符串地址」，没有写入时间 → 无法判断是否过期，按过期处理。
    // （直接用旧地址失败一次，比「以为命中却放不出来」的体感更差）
    if (typeof raw === 'string' || typeof raw.u !== 'string') {
      void removeDataMultiple([key]).catch(() => {})
      index.delete(key)
      scheduleFlush()
      return ''
    }
    const entry = raw
    if (Date.now() - entry.t > MUSIC_URL_TTL_MS) {
      void removeDataMultiple([key]).catch(() => {})
      index.delete(key)
      scheduleFlush()
      return ''
    }
    // 命中后续期索引（读到就算「还在用」）
    if (index.get(key) !== entry.t) {
      index.set(key, entry.t)
      scheduleFlush()
    }
    return entry.u
  } catch (err: any) {
    log.warn('[musicUrlCache] 读取失败:', err?.message ?? err)
    return ''
  }
}

/** 写入一条播放地址（受「缓存播放地址」开关控制） */
export const saveCachedMusicUrl = async(
  musicInfo: LX.Music.MusicInfo,
  quality: LX.Quality | null | undefined,
  url: string,
): Promise<void> => {
  if (!url) return
  if (!shouldCacheMusicUrl()) return
  const key = entryKey(musicInfo.id, quality ?? 'default')
  const at = Date.now()
  await ensureLoaded()
  index.set(key, at)
  trim()
  scheduleFlush()
  await saveData(key, { u: url, t: at } satisfies MusicUrlEntry)
    .catch((err: any) => { log.warn('[musicUrlCache] 落盘失败:', err?.message ?? err) })
}

/** 清空（keys 为空 = 全清），「设置 → 清理缓存」用 */
export const clearCachedMusicUrl = async(keys?: string[]): Promise<void> => {
  await ensureLoaded()
  if (!keys) {
    const all = [...index.keys()]
    index.clear()
    scheduleFlush()
    if (all.length) await removeDataMultiple(all).catch(() => {})
    return
  }
  for (const key of keys) index.delete(key)
  scheduleFlush()
  await removeDataMultiple(keys).catch(() => {})
}

/** 立即落盘索引（退出 / 进后台时调用） */
export const flushMusicUrlCacheNow = () => {
  flushIndex()
}

/** 缓存条目数（设置页展示用） */
export const getCachedMusicUrlCount = async(): Promise<number> => {
  await ensureLoaded()
  return index.size
}

// 启动预热：清理过期条目（异步，不阻塞启动）
void ensureLoaded()
