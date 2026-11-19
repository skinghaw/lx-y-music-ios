import musicSdk from '@/utils/musicSdk'
import { getListMusics, updateListMusics } from '@/core/list'
import { fetchQualityTypes, mergeQualityTypes, type QualityTypes } from './qualityDetail'

/**
 * 「刷新歌曲信息」——按歌名 + 歌手回到**原平台**重新搜一次，把缺失的元信息补回来。
 *
 * 为什么需要这个（2026-11-09 用户实测）：
 * 从电脑版落雪导出的单歌单（`*.lxmc` 里的 `playlist` 类型）只带最少字段——
 * 一首歌往往只有 `singer / source / id / name / meta.hash`，**没有 `interval`，
 * 也没有 `meta._qualitys`**。于是：
 *   ① 歌单里没有音质标（在线收藏的歌都有）；
 *   ② 播放时 `getPlayQuality` 拿不到可用档位，只能猜一个档位去请求，
 *      平台没这个档位时取链直接失败/挂住 —— 这也是「本地导入的歌更容易卡在缓冲」的成因之一；
 *   ③ 跨平台匹配（`findMusic`）要靠 `interval` 做交叉验证，缺时长会显著降低匹配精度。
 *
 * 这里做的是**只补不覆盖**：歌名、歌手、id 一律以歌单里的为准（用户可能自己改过），
 * 只把搜索命中的 `interval / albumName / picUrl / qualitys / _qualitys` 等缺项填进去。
 */

const normalize = (value: unknown): string =>
  String(value ?? '')
    .toLowerCase()
    // 全角/半角括号、各种连接符、标点、空白一律去掉，只留音节本身
    .replace(/[\s\u3000\-_—–~～+&/\\|"'“”‘’.,，。、!！?？:：;；·•()[\]{}（）【】<>《》]/g, '')

const splitSinger = (value: unknown): string[] =>
  String(value ?? '')
    .split(/[、&;；,，/|+]+|\s+feat\.?\s+|\s+ft\.?\s+/i)
    .map(normalize)
    .filter(Boolean)

/** 候选打分：歌名完全一致最重要，其次歌手重合，最后时长接近 */
const scoreCandidate = (
  target: { name: string, singer: string, interval?: string | null },
  candidate: { name: string, singer: string, interval?: string | null },
): number => {
  const targetName = normalize(target.name)
  const candName = normalize(candidate.name)
  if (!targetName || !candName) return -1

  let score = 0
  if (targetName === candName) score += 100
  else if (candName.startsWith(targetName) || targetName.startsWith(candName)) score += 40
  else if (candName.includes(targetName)) score += 20
  else return -1

  const targetSingers = splitSinger(target.singer)
  const candSingers = splitSinger(candidate.singer)
  if (targetSingers.length && candSingers.length) {
    const hit = targetSingers.filter(s => candSingers.some(c => c === s || c.includes(s) || s.includes(c)))
    if (hit.length) score += 20 * Math.min(hit.length, 2)
    else score -= 15
  }

  // 有时长就以时长做交叉验证（±5s 内加分，差太多扣分）
  const toSec = (v?: string | null) => {
    if (!v) return 0
    const parts = String(v).split(':').map(Number)
    if (parts.some(n => !Number.isFinite(n))) return 0
    return parts.reduce((acc, n) => acc * 60 + n, 0)
  }
  const targetSec = toSec(target.interval)
  const candSec = toSec(candidate.interval)
  if (targetSec > 0 && candSec > 0) {
    const diff = Math.abs(targetSec - candSec)
    if (diff <= 2) score += 15
    else if (diff <= 5) score += 8
    else if (diff > 20) score -= 10
  }

  return score
}

/** 单次搜索的硬上界：接口挂住时不能让整批刷新永远卡死（见下方 refreshMusicInfoList 注释） */
const SEARCH_TIMEOUT = 5000

const withTimeout = async<T,>(promise: Promise<T>, ms: number, label: string): Promise<T | null> => {
  return await new Promise<T | null>((resolve) => {
    const timer = setTimeout(() => {
      console.warn(`[refreshMusicInfo] ${label} 超时（${ms}ms），跳过这一首`)
      resolve(null)
    }, ms)
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      () => { clearTimeout(timer); resolve(null) },
    )
  })
}

const searchOnSource = async(source: string, name: string, singer: string): Promise<LX.Music.MusicInfoOnline[]> => {
  const sdk = (musicSdk as any)[source]
  if (!sdk?.musicSearch?.search) return []
  const keyword = `${name} ${singer}`.trim()
  const result: any = await withTimeout(
    sdk.musicSearch.search(keyword, 1, 20, 0, { enableSerpApi: false }),
    SEARCH_TIMEOUT,
    `search:${source}`,
  )
  return Array.isArray(result?.list) ? result.list : []
}

/**
 * 合并元信息：只补缺失项，绝不覆盖已有值（用户改过的歌名/歌手永远以歌单为准）。
 * 返回 null 表示这一首没有可补的东西。
 */
const mergeMeta = (
  origin: LX.Music.MusicInfo,
  found: LX.Music.MusicInfoOnline,
  qualityTypes: QualityTypes | null,
): LX.Music.MusicInfo | null => {
  const originMeta = (origin.meta ?? {}) as any
  const foundMeta = (found.meta ?? {}) as any
  const nextMeta: any = { ...originMeta }
  let changed = false

  const fillMeta = (key: string, value: any) => {
    if (value == null || value === '') return
    if (nextMeta[key] != null && nextMeta[key] !== '') return
    nextMeta[key] = value
    changed = true
  }

  fillMeta('songId', foundMeta.songId)
  fillMeta('songmid', foundMeta.songmid)
  fillMeta('hash', foundMeta.hash)
  fillMeta('strMediaMid', foundMeta.strMediaMid)
  fillMeta('albumId', foundMeta.albumId)
  fillMeta('albumMid', foundMeta.albumMid)
  fillMeta('picUrl', foundMeta.picUrl)
  fillMeta('albumName', foundMeta.albumName)
  if (originMeta.fee == null && foundMeta.fee != null) {
    nextMeta.fee = foundMeta.fee
    changed = true
  }

  // 音质档位：空表才补（有表就以歌单里的为准，避免把用户已知的档位改小）。
  // 先看搜索结果自带的（酷狗/网易云搜索会带），没有再走平台的音质明细接口
  // ——QQ 音乐的搜索**完全不返回**音质信息，只有明细接口才有。
  const originQualitys = originMeta._qualitys
  const hasQuality = originQualitys && Object.keys(originQualitys).length > 0
  if (!hasQuality) {
    const fromSearch = foundMeta._qualitys && Object.keys(foundMeta._qualitys).length > 0
      ? { types: Array.isArray(foundMeta.qualitys) ? foundMeta.qualitys : [], _types: foundMeta._qualitys }
      : null
    if (mergeQualityTypes(nextMeta, fromSearch ?? qualityTypes)) changed = true
  }

  // 时长：缺失或为 0 才补（时长影响跨平台匹配精度）
  let interval = origin.interval
  if ((!interval || interval === '0:00' || interval === '00:00') && found.interval) {
    interval = found.interval
    changed = true
  }

  if (!changed) return null
  return { ...origin, meta: nextMeta, interval }
}

export interface RefreshResult {
  total: number
  updated: number
}

/**
 * 刷新一条歌单里所有在线歌曲的元信息（本地文件会被跳过）。
 *
 * ⚠️ 分批落盘（2026-11-09 用户实测「刷新之后没有任何变化、也没有提示」的根因）：
 * 旧实现把所有更新攒在内存里，等 `Promise.all` 全部跑完才写一次。而平台上任意一个
 * 搜索请求挂住（部分接口没有内置 timeout），整批就永远不结束 —— 于是一首都不会写盘、
 * 结尾的 toast 也永远不会出现，用户看到的就是「点了刷新，什么都没发生」。
 * 现在：单次搜索有 8s 上界 + 每 8 首就落一次盘，中途卡住也已经有可见结果。
 *
 * @param listId 歌单 id
 * @param onProgress 进度回调（用于给用户一个「正在刷新 3/57」的反馈）
 */
export const refreshMusicInfoList = async(
  listId: string,
  onProgress?: (done: number, total: number) => void,
): Promise<RefreshResult> => {
  const list = await getListMusics(listId)
  const targets = list.filter(item => item.source !== 'local')
  const total = targets.length
  if (!total) return { total: 0, updated: 0 }

  let updated = 0
  let done = 0
  // 待落盘缓冲：攒够 FLUSH_SIZE 或流程结束时写一次
  let buffer: Array<{ id: string, musicInfo: LX.Music.MusicInfo }> = []
  const FLUSH_SIZE = 8

  const flush = async() => {
    if (!buffer.length) return
    const batch = buffer
    buffer = []
    try {
      await updateListMusics(batch)
      updated += batch.length
    } catch (err: any) {
      console.warn('[refreshMusicInfo] 写入失败', err?.message ?? err)
    }
  }

  // 并发 3：既要快，也别把平台接口打出风控（搜索接口对短时间高频调用很敏感）
  const CONCURRENCY = 3
  let cursor = 0

  const worker = async() => {
    while (cursor < targets.length) {
      const item = targets[cursor++]
      let handled = false
      try {
        const candidates = await searchOnSource(item.source, item.name, item.singer)
        if (candidates.length) {
          let best: LX.Music.MusicInfoOnline | null = null
          let bestScore = 0
          for (const candidate of candidates) {
            const score = scoreCandidate(item, candidate)
            if (score > bestScore) {
              bestScore = score
              best = candidate
            }
          }
          // 45 分以下说明名字对不上（只有包含关系、歌手还冲突），宁可不动
          if (best && bestScore >= 45) {
            // 搜索结果通常不带 QQ 的音质档位，再按平台明细接口查一次
            const needQuality = !Object.keys(((item.meta as any)?._qualitys) ?? {}).length &&
              !Object.keys(((best.meta as any)?._qualitys) ?? {}).length
            const qualityTypes = needQuality ? await fetchQualityTypes(best) : null
            const merged = mergeMeta(item, best, qualityTypes)
            if (merged) {
              buffer.push({ id: merged.id, musicInfo: merged })
              if (buffer.length >= FLUSH_SIZE) await flush()
            }
            handled = true
          }
        }
        // 搜索没命中（名字对不上 / 平台搜索被限流 / 这首本来就没有搜索结果）时，
        // 退一步：直接用歌单里这首歌**自己的** id 查音质明细。
        // 导入歌单的 meta 里本来就带 hash / songId，不依赖搜索也能拿到档位 ——
        // 这是「音质标补不上」的另一半答案。
        if (!handled) {
          const hasQuality = Object.keys(((item.meta as any)?._qualitys) ?? {}).length > 0
          if (!hasQuality) {
            const qualityTypes = await fetchQualityTypes(item)
            if (qualityTypes) {
              const nextMeta = { ...((item.meta ?? {}) as any) }
              if (mergeQualityTypes(nextMeta, qualityTypes)) {
                buffer.push({ id: item.id, musicInfo: { ...item, meta: nextMeta } })
                if (buffer.length >= FLUSH_SIZE) await flush()
              }
            }
          }
        }
      } catch {
        // 单首失败不影响整批
      }
      done++
      onProgress?.(done, total)
    }
  }

  if (global.lx.isEnableLog) console.log('[refreshMusicInfo] 开始', { listId, total })
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, worker))
  await flush()
  if (global.lx.isEnableLog) console.log('[refreshMusicInfo] 结束', { listId, total, updated })

  return { total, updated }
}
