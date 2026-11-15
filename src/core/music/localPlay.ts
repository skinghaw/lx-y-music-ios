/**
 * 本地与下载 · 专用播放接口
 *
 * 供「本地与下载」页面的本地音乐与下载音乐使用，不走自定义源管理
 * （apis('local') / getOtherSource 换源链路）。
 *
 * 链路设计：
 * - 播放：优先本地文件（离线可用）；本地缺失且有网络时，走软件内置平台
 *   直连接口（网易 cookie 直连、B 站直连）自动回退获取播放链接。
 * - 歌词：离线读内嵌歌词 / 同名 .lrc；有网络时通过内置平台接口
 *   （kw/kg/tx/wy/mg）逐平台回退匹配。
 * - 封面：meta 缓存 → 本地内嵌封面 → 内置平台接口逐平台回退。
 */
import musicSdk, { searchMusic } from '@/utils/musicSdk'
import wySdk from '@/utils/musicSdk/wy'
import bilibiliSdk from '@/utils/musicSdk/bilibili'
import { existsFile, readFile } from '@/utils/fs'
import { readPic, readLyric } from '@/utils/localMediaMetadata'
import { buildLyricInfo } from './utils'
import RNFS from 'react-native-fs'

export interface LocalPlayTarget {
  name: string
  singer: string
  // 本地文件路径（下载文件或本地音频），离线播放与本地歌词/封面来源
  filePath?: string
  // 已缓存的封面
  picUrl?: string | null
  // 期望音质（下载任务自带，本地音乐可空）
  quality?: LX.Quality
}

// 内置直连 URL 平台回退顺序：网易（cookie 直连）→ B 站（直连）
const URL_SOURCES = ['wy', 'bilibili'] as const
// 歌词/封面可用的内置平台回退顺序：企鹅 → 网易 → 酷狗 → 酷我 → 咪咕
const META_SOURCES = ['tx', 'wy', 'kg', 'kw', 'mg'] as const
// 跨平台匹配优先级（数字越小越优先）：企鹅 → 网易 → 酷狗 → 酷我 → 咪咕
const SOURCE_PRIORITY: Record<string, number> = {
  tx: 0,
  wy: 1,
  kg: 2,
  kw: 3,
  mg: 4,
}
const SOURCE_PRIORITY_FALLBACK = META_SOURCES.length
const URL_QUALITYS: LX.Quality[] = ['320k', '128k']

const cleanName = (name: string): string => {
  const cleaned = (name || '')
    .replace(/\s*[【(（[].*?[\]】)）]\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned || name
}

/**
 * 解析本地音频的真实路径（含 iOS 沙盒容器 UUID 自愈）。
 *
 * 为什么需要：iOS 每次重装/升级 App 都会被分配新的容器 UUID，旧记录里的绝对路径
 * （`/var/mobile/Containers/Data/Application/<UUID>/Documents/...`）从此失效。
 * 旧实现直接 `existsFile(旧路径)` 得 false，然后**当作「本地没有这个文件」去联网搜歌**
 * —— 用户看到的就是「我歌单里明明是 local，它却去网上搜了一首别的歌播出来」
 * （2026-11-15 反馈）。
 *
 * 这里在直接命中失败时，把 `/Documents/` 之后的相对部分重接到**当前** Documents 根，
 * 再试一次。命中则顺手把新路径返回给调用方（用于歌词/封面同路径读取）。
 *
 * @returns 可读取的路径；确认不存在时返回 null
 */
const resolveLocalFilePath = async(filePath?: string): Promise<string | null> => {
  if (!filePath) return null
  try {
    if (await existsFile(filePath)) return filePath
  } catch {}
  const marker = '/Documents/'
  const markerIndex = filePath.indexOf(marker)
  if (markerIndex < 0) return null
  const relative = filePath.slice(markerIndex + marker.length - 1)
  const rebuilt = `${RNFS.DocumentDirectoryPath}${relative}`
  if (rebuilt === filePath) return null
  try {
    if (await existsFile(rebuilt)) return rebuilt
  } catch {}
  return null
}

interface SongCandidate {
  source: string
  songmid: string
  name: string
  singer: string
  interval?: string | number
  img?: string
  [key: string]: any
}

/**
 * 统一解包各音源 SDK 的返回值。
 *
 * 各平台的 getLyric / getPic 返回值并不统一：有的直接返回 Promise（如 wy.getPic、
 * kg.getPic、kw.getPic），有的返回 `{ promise, cancelHttp }` 请求对象（如 tx/wy/kg/kw/mg
 * 的 getLyric、mg.getPic）。若直接 `await` 请求对象，因为它不是 thenable，
 * await 会原样返回该对象，导致：
 * - 歌词：`lyricInfo.lyric` 恒为 undefined —— 所有候选都被跳过，最终返回空歌词；
 * - 封面：返回的是对象而非 URL 字符串，图片加载失败。
 * 这里最多解包 3 层，兼顾「Promise 里再包一层请求对象」的情况。
 */
const resolveSdkResult = async <T = any>(result: unknown): Promise<T | null> => {
  try {
    let value: any = result
    for (let i = 0; i < 3; i++) {
      if (value == null) return null
      if (typeof value.then === 'function') {
        value = await value
        continue
      }
      if (value.promise && typeof value.promise.then === 'function') {
        value = await value.promise
        continue
      }
      break
    }
    return (value ?? null) as T | null
  } catch {
    return null
  }
}

// 按歌名+歌手在内置平台搜索候选（跨平台），歌名完全匹配优先
const searchCandidates = async(name: string, singer: string): Promise<SongCandidate[]> => {
  const result: SongCandidate[] = []

  // 注意：searchMusic 是 musicSdk 的【命名导出】，不是默认导出的成员。
  // 之前写成 musicSdk.searchMusic(...) 会得到 undefined，调用即抛 TypeError，
  // 导致候选列表恒为空 —— 汽水的封面/歌词/播放匹配全部失败。
  const lists = (await searchMusic({
    name: cleanName(name),
    singer: singer || '',
    // qs 无 musicSearch，本就不会返回；显式传入以防后续为汽水接入搜索后被重复查询
    source: 'qs',
    limit: 10,
  }).catch(() => [])) as any[]

  for (const list of lists) {
    const source = list.source as string
    if (!source || !META_SOURCES.includes(source as any)) continue
    for (const item of list.list ?? []) {
      result.push({ ...item, source })
    }
  }

  const target = cleanName(name).toLowerCase()
  result.sort((a, b) => {
    const aMatch = (a.name || '').toLowerCase() === target ? 0 : 1
    const bMatch = (b.name || '').toLowerCase() === target ? 0 : 1
    // 1) 歌名完全匹配优先（跨平台匹配的首要依据）
    if (aMatch !== bMatch) return aMatch - bMatch
    // 2) 匹配度相同时按平台优先级：企鹅 → 网易 → 酷狗 → 酷我 → 咪咕
    // 注：musicSdk.searchMusic 返回顺序由 sources 数组决定，不受 META_SOURCES 控制，
    // 因此这里必须显式按优先级排序，否则平台顺序不稳定。
    const aPriority = SOURCE_PRIORITY[a.source] ?? SOURCE_PRIORITY_FALLBACK
    const bPriority = SOURCE_PRIORITY[b.source] ?? SOURCE_PRIORITY_FALLBACK
    return aPriority - bPriority
  })
  return result
}

const searchBilibili = async(name: string, singer: string): Promise<SongCandidate | null> => {
  const keyword = `${cleanName(name)} ${singer || ''}`.trim()
  try {
    const result = (await bilibiliSdk.musicSearch.search(keyword, 1, 10).catch(() => null))
    const first = result?.list?.[0]
    if (!first?.songmid) return null
    return { ...first, source: 'bilibili' }
  } catch {
    return null
  }
}

// 内置平台获取播放 URL：
// 1) 优先走音源脚本（musicSdk[source].getMusicUrl，覆盖 tx/wy/kg/kw/mg），
//    这是汽水歌曲跨平台匹配播放的主链路（有导入音源脚本时）；
// 2) 回退 wy cookie 直连 + bilibili 直连（无音源脚本时兜底）。
const getOnlineUrl = async(
  target: LocalPlayTarget,
  candidates: SongCandidate[],
): Promise<string> => {
  const qualitys = target.quality && URL_QUALITYS.includes(target.quality)
    ? [target.quality, ...URL_QUALITYS.filter(q => q !== target.quality)]
    : URL_QUALITYS

  // 1. 音源脚本（按 searchCandidates 已排好的平台优先级依次尝试）
  for (const candidate of candidates) {
    const sdk = (musicSdk as any)[candidate.source]
    if (!sdk?.getMusicUrl || !candidate.songmid) continue
    for (const quality of qualitys) {
      try {
        const result = await resolveSdkResult<{ url?: string }>(sdk.getMusicUrl(candidate, quality))
        if (result?.url) return result.url
      } catch {}
    }
  }

  // 2. 回退 wy cookie 直连 / bilibili 直连
  for (const source of URL_SOURCES) {
    if (source === 'wy') {
      const wyCandidate = candidates.find(c => c.source === 'wy' && c.songmid)
      if (!wyCandidate) continue
      for (const quality of qualitys) {
        try {
          const result: any = await (wySdk.cookie.getMusicUrl(wyCandidate as any, quality) as any).promise
          if (result?.url) return result.url
        } catch {}
      }
    } else {
      const bilibiliCandidate =
        candidates.find(c => c.source === 'bilibili' && c.songmid) ??
        (await searchBilibili(target.name, target.singer))
      if (!bilibiliCandidate) continue
      try {
        const result: any = await (bilibiliSdk.getMusicUrl(bilibiliCandidate as any, '128k') as any).promise
        if (result?.url) return result.url
      } catch {}
    }
  }
  throw new Error('无法从内置平台获取播放链接')
}

export const getMusicUrl = async({
  target,
  isRefresh: _isRefresh = false,
  allowOnlineFallback = false,
}: {
  target: LocalPlayTarget
  isRefresh?: boolean
  /**
   * 本地文件缺失时是否允许联网搜别的平台来播。
   *
   * 默认 false（**本地歌就只播本地**）：用户 2026-11-15 反馈「歌单里明明是 local，
   * 却去网上搜了一首别的歌播出来」。本地歌的文件如果真丢了，正确行为是明确报错
   * （交给失败链画灰 / 跳过），而不是悄悄用另一首同名歌替代 —— 那等于把用户
   * 存在本地的版本换成了网络版，音质、时长、甚至是不是同一首都不可控。
   * 只有「汽水」这类**本来就没有本地文件**的源才传 true。
   */
  allowOnlineFallback?: boolean
}): Promise<string> => {
  // 1. 本地文件（离线可用；含沙盒 UUID 变更后的路径自愈）。
  //    刷新播放地址时同样优先本地文件：用户点「换源」不是要把本地歌换成网络流。
  if (target.filePath) {
    const resolved = await resolveLocalFilePath(target.filePath)
    if (resolved) return resolved
    if (!allowOnlineFallback) throw new Error(global.i18n.t('player__local_file_missing'))
  } else if (!allowOnlineFallback) {
    // 没有 filePath 又不是「汽水」这类纯在线源：没有可播的东西
    throw new Error(global.i18n.t('player__local_file_missing'))
  }

  // 2. 内置平台直连回退（仅纯在线源）
  const candidates = await searchCandidates(target.name, target.singer)
  return getOnlineUrl(target, candidates)
}

const readSidecarLyric = async(filePath: string): Promise<string | null> => {
  if (!filePath) return null
  const base = filePath.substring(0, filePath.lastIndexOf('.'))
  if (!base) return null
  for (const ext of ['.lrc', '.LRC']) {
    try {
      if (await existsFile(`${base}${ext}`)) {
        const content = await readFile(`${base}${ext}`)
        if (content) return content
      }
    } catch {}
  }
  return null
}

export const getLyricInfo = async({
  target,
  isRefresh: _isRefresh = false,
}: {
  target: LocalPlayTarget
  isRefresh?: boolean
}): Promise<LX.Player.LyricInfo> => {
  // 1. 离线来源：内嵌歌词 → 同名 .lrc（路径同样走沙盒 UUID 自愈）
  const localPath = await resolveLocalFilePath(target.filePath)
  if (localPath) {
    const embedded = await readLyric(localPath).catch(() => null)
    if (embedded) return buildLyricInfo({ lyric: embedded })
    const sidecar = await readSidecarLyric(localPath)
    if (sidecar) return buildLyricInfo({ lyric: sidecar })
  }

  // 2. 内置平台逐平台回退
  const candidates = await searchCandidates(target.name, target.singer)
  for (const candidate of candidates) {
    const sdk = (musicSdk as any)[candidate.source]
    if (!sdk?.getLyric || !candidate.songmid) continue
    const lyricInfo = await resolveSdkResult<{ lyric?: string }>(sdk.getLyric(candidate))
    if (lyricInfo?.lyric) return buildLyricInfo(lyricInfo as LX.Player.LyricInfo)
  }

  return buildLyricInfo({ lyric: '' })
}

export const getPicUrl = async({
  target,
  isRefresh = false,
}: {
  target: LocalPlayTarget
  isRefresh?: boolean
}): Promise<string> => {
  // 1. 本地内嵌/sidecar 封面（优先本地文件，离线可用；路径同样走沙盒 UUID 自愈）
  const localPath = await resolveLocalFilePath(target.filePath)
  if (localPath) {
    try {
      const picPath = await readPic(localPath).catch(() => null)
      if (picPath) return picPath.startsWith('/') ? `file://${picPath}` : picPath
    } catch {}
  }

  // 2. meta 缓存
  if (!isRefresh && target.picUrl) return target.picUrl

  // 3. 内置平台逐平台回退（搜索结果自带 img 兜底）
  const candidates = await searchCandidates(target.name, target.singer)
  for (const candidate of candidates) {
    const sdk = (musicSdk as any)[candidate.source]
    if (!candidate.songmid) continue
    if (sdk?.getPic) {
      const pic = await resolveSdkResult<string>(sdk.getPic(candidate))
      // 必须是非空字符串：请求对象未解包时会得到 object，直接返回会让图片加载失败
      if (typeof pic === 'string' && pic) return pic
    }
    if (candidate.img) return candidate.img
  }
  return ''
}
