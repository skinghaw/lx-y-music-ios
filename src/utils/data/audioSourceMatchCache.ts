import { getData, saveData, removeData } from '@/plugins/storage'
import { storageDataPrefix } from '@/config/constant'
import { log } from '@/utils/log'
import { AppState } from 'react-native'
import BackgroundTimer from 'react-native-background-timer'

/**
 * 「歌曲 → 音源」记录表（歌曲 id → 用哪个音源脚本能取到链）。
 *
 * ## 为什么要单独一张表
 *
 * 「换平台匹配缓存」（platformMatchCache）记的是「这首歌换到了**哪个平台**」；
 * 这里记的是「这首歌是用**哪个音源脚本**取到链的」。两件事正交：
 *   - 换了平台：歌变成另一个平台的那首同名歌，下次直接去那个平台取链；
 *   - 换了音源：歌没变、平台没变，只是换了个脚本实现去取链。
 *
 * 用户 2026-11-18：「换音源匹配到歌曲的时候也要保存」。
 * 用户 2026-11-19：「主源命中了也可以记住，应该不怎么占用缓存的，可以提升听歌质量和效率」
 *   → 语义从「换源救活记录」扩展成「这首歌用哪个源能播」：主源直接播成功也写一条。
 *
 * ## 命中后怎么用（2026-11-19 改）
 *
 * 新歌起播时由 `core/player/audioSourcePriority.ts` 的 `ensureAudioSourceForMusic` 读取：
 *   · 命中 → 把 `common.apiSource` 切到记录的音源，直接用它取链（一次到位，不盲试）；
 *   · 未命中 → 回主源（`common.primaryAudioSource`）。
 * 只在**新歌起播**（setMusicUrl 的非 refresh 路径）切源；刷新地址 / 降音质 /
 * 失败链换源都不能动音源，否则会把失败链刚切好的备用源立刻切回主源。
 *
 * 记录源放不出来时（失败链走完 / 换平台成功），记录会被覆盖或删除，
 * 不会让同一首歌一直卡在一个死源上。
 *
 * 音源被删除 / 卸载后，命中会在读取处被校验掉（只认仍安装的）。
 */

interface AudioSourceMatchEntry {
  /** 音源脚本 id（user_api_xxx） */
  apiId: string
  /** 音源名字（只用于日志/展示，重装脚本后 id 不变名可能变） */
  apiName: string
  /**
   * 上次用这个源时**实际拿到的音质**（平台可能降级）。
   *
   * 只用于展示与排查，**不参与选源决策** —— 「能播」比「音质高」重要，
   * 记录源一旦参与音质比较，就会出现「为了高音质去试一个放不出来的源」。
   * 留着它是给后续「按音质挑源」留的数据基础（用户 2026-11-19 提到「提升听歌质量」）。
   */
  quality?: LX.Quality | null
  /** 写入时间（毫秒），用于过期与淘汰 */
  updatedAt: number
}

interface AudioSourceMatchFile {
  v: number
  items: Record<string, AudioSourceMatchEntry>
}

/** 结构版本：字段调整时 +1 */
const CACHE_VERSION = 1
/** 条数上限：与换平台缓存同量级，避免无限涨 */
const MAX_ENTRIES = 800
/** 过期时间：音源脚本常更新/换地址，太久之前的「救活记录」参考价值低 */
const TTL_MS = 90 * 24 * 60 * 60 * 1000
const FLUSH_DELAY = 2000

const storageKey = storageDataPrefix.audioSourceMatchCache

const cache = new Map<string, AudioSourceMatchEntry>()
let loaded = false
let loading: Promise<void> | null = null
let flushTimer: number | null = null
/** 有未落盘的改动（同 platformMatchCache：不能用 flushTimer 代替这个语义） */
let dirty = false

const load = async() => {
  try {
    const data = await getData<AudioSourceMatchFile>(storageKey)
    if (!data || data.v !== CACHE_VERSION || !data.items) return
    const now = Date.now()
    let expired = 0
    for (const [key, entry] of Object.entries(data.items)) {
      if (!entry?.apiId) continue
      if (now - (entry.updatedAt ?? 0) > TTL_MS) {
        expired++
        continue
      }
      cache.set(key, entry)
    }
    log.info(`[audioSourceMatchCache] 已载入 ${cache.size} 条换音源记录${expired ? `（丢弃 ${expired} 条过期）` : ''}`)
  } catch (err: any) {
    log.warn('[audioSourceMatchCache] 读取失败:', err?.message ?? err)
  }
}

export const initAudioSourceMatchCache = (): void => {
  if (loaded || loading) return
  loading = load().finally(() => {
    loaded = true
    loading = null
  })
}

/** 等预热完成（播放路径是同步取值，冷启动几秒内点歌会抢跑） */
export const ensureAudioSourceMatchLoaded = async(timeoutMs = 1000): Promise<void> => {
  if (loaded) return
  initAudioSourceMatchCache()
  if (!loading) return
  await Promise.race([
    loading,
    new Promise<void>((resolve) => { setTimeout(resolve, timeoutMs) }),
  ])
}

const writeToDisk = async(): Promise<void> => {
  const items: Record<string, AudioSourceMatchEntry> = {}
  for (const [key, entry] of cache) items[key] = entry
  await saveData(storageKey, { v: CACHE_VERSION, items } satisfies AudioSourceMatchFile)
    .catch((err: any) => { log.warn('[audioSourceMatchCache] 落盘失败:', err?.message ?? err) })
}

const flush = async() => {
  if (flushTimer != null) {
    BackgroundTimer.clearTimeout(flushTimer)
    flushTimer = null
  }
  if (!dirty) return
  // 预热未完成时写盘 = 用空的 Map 覆盖磁盘（冷启动后立刻换源就会踩到，
  // 用户看到的正是「重启后一条换音源记录都没有」）。
  if (!loaded) {
    initAudioSourceMatchCache()
    if (loading) await loading.catch(() => {})
  }
  dirty = false
  await writeToDisk()
}

export const flushAudioSourceMatchCacheNow = async(): Promise<void> => {
  await flush()
}

const scheduleFlush = () => {
  dirty = true
  if (flushTimer != null) return
  // BackgroundTimer：切后台后仍会到期，保证「换音源成功 → 立刻锁屏」也写盘
  flushTimer = BackgroundTimer.setTimeout(() => {
    flushTimer = null
    void flush()
  }, FLUSH_DELAY)
}

const trim = () => {
  if (cache.size <= MAX_ENTRIES) return
  const entries = [...cache.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)
  const removeCount = cache.size - MAX_ENTRIES
  for (let i = 0; i < removeCount; i++) cache.delete(entries[i][0])
}

/** 这首歌上次是靠哪个音源成功取到链的（同步，未命中返回 null） */
export const getCachedAudioSourceMatch = (musicId: string | null | undefined): AudioSourceMatchEntry | null => {
  if (!musicId) return null
  const entry = cache.get(musicId)
  if (!entry) return null
  if (Date.now() - (entry.updatedAt ?? 0) > TTL_MS) {
    cache.delete(musicId)
    scheduleFlush()
    return null
  }
  return entry
}

/** 记住一次成功的换音源（真的出声之后才调，避免把「切了但还是放不出来」记成有效） */
/**
 * 记住一次「这首歌用某个源播出来了」。
 *
 * 2026-11-19 起语义扩展（用户要求「主源命中了也可以记住」）：
 * 不再只记「换源救活过」，而是**这首歌用哪个源能播** —— 主源直接播成功也写一条。
 * 每首歌最多一条（800 条上限），成本可以忽略，换来的是：
 *   · 用户之后换了主源/临时切到别的源，这首歌仍会回到「确实能播的那个源」；
 *   · 播放页与日志能直接看出这首歌上次用的源与实际音质。
 *
 * 仍然只在**真的出声**之后调用：脚本初始化成功 ≠ 能取到链。
 */
export const rememberAudioSourceMatch = (
  musicId: string | null | undefined,
  apiId: string | null | undefined,
  apiName: string,
  quality: LX.Quality | null = null,
) => {
  if (!musicId || !apiId) return
  if (!/^user_api/.test(apiId)) return
  const prev = cache.get(musicId)
  if (prev && prev.apiId === apiId && (prev.quality ?? null) === (quality ?? null)) {
    // 同歌、同源、同档位的重复 playing（seek 后重播等）：只刷新内存时间戳，
    // 让 90 天 TTL 不会误杀常听的歌；**不再排一次写盘**。
    prev.updatedAt = Date.now()
    return
  }
  cache.set(musicId, { apiId, apiName, quality: quality ?? null, updatedAt: Date.now() })
  trim()
  scheduleFlush()
}

/** 记录失效（这个音源也放不出来了，或者被卸载） */
export const forgetAudioSourceMatch = (musicId: string | null | undefined) => {
  if (!musicId) return
  if (!cache.delete(musicId)) return
  scheduleFlush()
}

/** 某条音源记录还在不在（音源被删时可批量清） */
export const dropAudioSourceMatchByApiId = (apiId: string) => {
  let changed = false
  for (const [key, entry] of cache) {
    if (entry.apiId !== apiId) continue
    cache.delete(key)
    changed = true
  }
  if (changed) scheduleFlush()
}

export const getAudioSourceMatchCacheCount = () => cache.size

export const clearAudioSourceMatchCache = async() => {
  cache.clear()
  dirty = false
  if (flushTimer != null) {
    BackgroundTimer.clearTimeout(flushTimer)
    flushTimer = null
  }
  await removeData(storageKey).catch((err: any) => {
    log.warn('[audioSourceMatchCache] 清除失败:', err?.message ?? err)
  })
}

initAudioSourceMatchCache()

AppState.addEventListener('change', (state) => {
  if (state === 'active') return
  void flushAudioSourceMatchCacheNow()
})
