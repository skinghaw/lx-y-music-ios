import BackgroundTimer from 'react-native-background-timer'

import { storageDataPrefix } from '@/config/constant'
import { getData, saveData } from '@/plugins/storage'
import { log } from '@/utils/log'

/**
 * 「这首歌当前播不出来」的标记（2026-11-09 用户需求，2026-11-16 改为持久化）。
 *
 * 场景：某首歌在所有平台/所有音质下都拿不到可播放的地址（版权下架、源站 404、
 * 加密格式解不开…）。失败链走完后会自动跳下一首，但如果歌单里没有任何痕迹，
 * 用户下次点它还是同样的循环 —— 所以失败终态时给歌曲打个标记，列表里把它画灰，
 * 一眼能看出「这首放不了」。
 *
 * 2026-11-16 用户要求：**灰色记录要落盘，和「记住播放链接/平台」的换源缓存一起留着**。
 * 原因很实际：一部分歌是长期不可播（版权下架），每次冷启动都重新搜五个平台、
 * 再失败一次、再画一次灰，白等几十秒。所以改成持久化：
 *   - 存 `@unplayable_tracks_v1`，与 `@toggle_source_cache_v1` 并列，同属「提速索引」；
 *   - 「设置 → 清理缓存」不会碰它（只有用户主动清才清，见设置页的独立入口）；
 *   - 这首歌成功出声（换源/降音质救回来了）或手动换源成功时清掉该条；
 *   - 90 天没再失败过自动过期，避免半年前的一次网络抖动永久画灰。
 *
 * 仍然只是「播放能力」缓存，不是歌曲属性：不写回歌单数据。
 */

const STORE_VERSION = 1
/** 条数上限：远超真实使用量，纯粹防无限增长 */
const MAX_ENTRIES = 2000
/** 过期时间：90 天没再被标记就当作「可能已经能播了」 */
const EXPIRE_MS = 90 * 24 * 60 * 60 * 1000
/** 落盘节流：失败链连续跳歌时可能接连标记多首 */
const FLUSH_DELAY = 2000

const storageKey = storageDataPrefix.unplayable

interface UnplayableStoreFile {
  v: number
  /** 歌曲 id → 最近一次失败时间戳 */
  items: Record<string, number>
}

const marks = new Map<string, number>()
const listeners = new Set<() => void>()

let loaded = false
let loading: Promise<void> | null = null
let flushTimer: number | null = null
let dirty = false

const emit = () => {
  for (const fn of listeners) {
    try {
      fn()
    } catch {
      // 单个订阅者异常不能影响其它行刷新
    }
  }
}

const flush = async() => {
  if (flushTimer != null) {
    BackgroundTimer.clearTimeout(flushTimer)
    flushTimer = null
  }
  if (!dirty) return
  // 预热未完成时写盘 = 把磁盘上已有的灰标清空（冷启动 → 立刻判失败就会踩到）
  if (!loaded) {
    initUnplayable()
    if (loading) await loading.catch(() => {})
  }
  dirty = false
  const items: Record<string, number> = {}
  for (const [id, at] of marks) items[id] = at
  await saveData(storageKey, { v: STORE_VERSION, items } satisfies UnplayableStoreFile)
    .catch((err: any) => { log.warn('[unplayable] 落盘失败:', err?.message ?? err) })
}

const scheduleFlush = () => {
  dirty = true
  if (flushTimer != null) return
  // BackgroundTimer：锁屏/切后台后依然会到期，避免「刚判失败就退出」那一条丢失
  flushTimer = BackgroundTimer.setTimeout(() => {
    flushTimer = null
    void flush()
  }, FLUSH_DELAY)
}

const trim = () => {
  if (marks.size <= MAX_ENTRIES) return
  const entries = [...marks.entries()].sort((a, b) => a[1] - b[1])
  const removeCount = marks.size - MAX_ENTRIES
  for (let i = 0; i < removeCount; i++) marks.delete(entries[i][0])
}

const load = async() => {
  try {
    const data = await getData<UnplayableStoreFile>(storageKey)
    if (!data || data.v !== STORE_VERSION || !data.items) return
    const now = Date.now()
    for (const [id, at] of Object.entries(data.items)) {
      if (!id || typeof at !== 'number') continue
      if (now - at > EXPIRE_MS) continue
      marks.set(id, at)
    }
    if (marks.size) {
      log.info(`[unplayable] 已载入 ${marks.size} 首「播不出来」标记`)
      emit()
    }
  } catch (err: any) {
    log.warn('[unplayable] 读取失败:', err?.message ?? err)
  }
}

/** 启动预热（幂等）。列表渲染时是同步查询，等不了异步 */
export const initUnplayable = (): void => {
  if (loaded || loading) return
  loading = load().finally(() => {
    loaded = true
    loading = null
  })
}

export const markUnplayable = (id: string | null | undefined) => {
  if (!id) return
  const prev = marks.get(id)
  // 已有标记：只刷新时间（避免每次失败都触发一次全列表重渲染）
  if (prev != null) {
    marks.set(id, Date.now())
    scheduleFlush()
    return
  }
  marks.set(id, Date.now())
  trim()
  scheduleFlush()
  emit()
}

export const clearUnplayable = (id: string | null | undefined) => {
  if (!id || !marks.has(id)) return
  marks.delete(id)
  scheduleFlush()
  emit()
}

export const isUnplayable = (id: string | null | undefined): boolean =>
  !!id && marks.has(id)

/** 已标记的曲目数量（设置页展示用） */
export const getUnplayableCount = () => marks.size

/** 立即落盘（App 进后台 / 退出前调用，覆盖节流窗口内还没写的那一笔） */
export const flushUnplayableNow = async(): Promise<void> => {
  await flush()
}

export const subscribeUnplayable = (fn: () => void) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

/** 清空全部标记（设置页的独立入口用；「清理缓存」不会走到这里） */
export const resetUnplayable = () => {
  if (!marks.size) return
  marks.clear()
  scheduleFlush()
  emit()
}

// 模块加载即预热：播放判失败与列表渲染都要同步读
initUnplayable()
