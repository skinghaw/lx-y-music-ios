/**
 * 「预加载 → 起播」的地址交接表（2026-11-16）。
 *
 * 解决什么问题：
 *   预加载（core/player/preload.ts）本来只把地址取回来就扔掉，起播时又走一遍
 *   取链（在线源还要跨平台匹配 + HEAD 探测音质）。用户实测就是「切下一首要等一两秒」。
 *   换成写磁盘缓存（utils/musicUrlCache）能解决跨会话的问题，但同一个会话里
 *   还多一次异步读盘。这张表是内存版：预加载取到什么，起播立刻就能用。
 *
 * 只放内存、TTL 10 分钟、最多 20 首：
 *   - 地址是短命签名链接，放久了只会失效；
 *   - 不做持久化，避免和磁盘缓存重复占空间；
 *   - 命中即取走（take），免得同一地址被两条链路重复使用后各自当真。
 */

export interface UrlHandoffEntry {
  url: string
  /** 取链时拿到的真实音质（在线源由 SDK 回传，本地/下载为 null） */
  quality: LX.Quality | null
  at: number
}

const TTL_MS = 10 * 60 * 1000
const MAX_ENTRIES = 20

const handoffs = new Map<string, UrlHandoffEntry>()

const prune = () => {
  const now = Date.now()
  for (const [id, entry] of handoffs) {
    if (now - entry.at > TTL_MS) handoffs.delete(id)
  }
  if (handoffs.size <= MAX_ENTRIES) return
  const sorted = [...handoffs.entries()].sort((a, b) => a[1].at - b[1].at)
  const removeCount = handoffs.size - MAX_ENTRIES
  for (let i = 0; i < removeCount; i++) handoffs.delete(sorted[i][0])
}

/** 预加载取到地址后写入（覆盖旧值） */
export const putUrlHandoff = (
  musicId: string | null | undefined,
  url: string | null | undefined,
  quality: LX.Quality | null = null,
) => {
  if (!musicId || !url) return
  handoffs.set(musicId, { url, quality, at: Date.now() })
  prune()
}

/**
 * 取走这首歌的预加载地址。
 * @param requestedQuality 调用方希望的音质；给了且与预加载的不同则不命中（各自取链更准）
 */
export const takeUrlHandoff = (
  musicId: string | null | undefined,
  requestedQuality?: LX.Quality | null,
): UrlHandoffEntry | null => {
  if (!musicId) return null
  const entry = handoffs.get(musicId)
  if (!entry) return null
  if (Date.now() - entry.at > TTL_MS) {
    handoffs.delete(musicId)
    return null
  }
  if (requestedQuality && entry.quality && requestedQuality !== entry.quality) return null
  handoffs.delete(musicId)
  return entry
}

/** 只查不取（预加载用来判重，避免两边重复取链） */
export const hasUrlHandoff = (musicId: string | null | undefined): boolean => {
  if (!musicId) return false
  const entry = handoffs.get(musicId)
  if (!entry) return false
  if (Date.now() - entry.at > TTL_MS) {
    handoffs.delete(musicId)
    return false
  }
  return true
}

/** 作废（手动换源 / 切音质 / 失败链判定地址不可用时调用） */
export const clearUrlHandoff = (musicId: string | null | undefined) => {
  if (!musicId) return
  handoffs.delete(musicId)
}

export const clearAllUrlHandoff = () => {
  handoffs.clear()
}
