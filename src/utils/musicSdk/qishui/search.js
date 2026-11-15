import { formatPlayTime } from '@/utils/common'
import { httpFetch } from '@/utils/request'
import { log } from '@/utils/log'

/**
 * 汽水音乐（抖音）歌曲搜索。
 *
 * 背景：汽水的歌单 / 排行榜一开始就接好了（`songList` / `leaderboard`），但**没有搜索**，
 * 所以汽水一直只出现在「导入歌单」里，搜索页和换源面板都选不到它（2026-11-15 用户需求：
 * 搜索里能选汽水、播放时平台也能选汽水）。
 *
 * 接口：`/luna/pc/search/track` 是汽水 PC 网页版的搜索接口，**不需要登录态、不需要签名**
 * （参数与字段参考公开实现：`aid=386088&device_platform=web&channel=pc_web&search_method=input`，
 * 关键词参数名是 `q` 而不是 `keyword`，翻页用不透明游标 `cursor`）。
 *
 * 为什么做了「多域名 + 多参数」兜底：这套接口对请求指纹（UA / 出口 IP）比较敏感，
 * 某些网络下会返回 **200 + 空 body** 而不是报错。这里逐个候选尝试，全部失败才返回空列表
 * —— 空列表不会影响其它平台（聚合搜索按平台分组，汽水为空就只是没有这一栏）。
 *
 * ⚠️ 汽水只提供**试听片段**与元数据，没有明文播放地址（`/luna/h5/seo_track` 只有
 * preview / audition_info）。所以汽水歌曲的播放仍走 `core/music/index.ts` 里原有的
 * 「其他源匹配」链路：用歌名 + 歌手去别的平台取链。本文件只负责「能搜到」。
 */

const PC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
const H5_UA = 'Luna/19.1.0 Android'
const HOSTS = ['https://api.qishui.com', 'https://beta-luna.douyin.com']
const PARAM_SETS = [
  { search_method: 'input', channel: 'pc_web' },
  { search_method: 'keyword', channel: 'pc_web' },
  { search_method: 'input', channel: 'web' },
]
const SEO_TRACK_HOST = 'https://beta-luna.douyin.com'

/**
 * 汽水链接 / 歌曲 ID → track_id。
 * 支持：`...?track_id=123`、`.../track/123`、纯数字 ID、分享短链（需先跟随重定向）。
 */
const TRACK_ID_PATTERNS = [
  /[?&]track_id=(\d+)/,
  /\/track\/(\d+)/,
  /^\s*(\d{10,})\s*$/,
]
const matchTrackId = (input) => {
  if (!input) return ''
  const text = String(input)
  for (const pattern of TRACK_ID_PATTERNS) {
    const matched = text.match(pattern)
    if (matched) return matched[1]
  }
  return ''
}

const parseJsonBody = (body) => {
  if (!body) return null
  if (typeof body === 'object') return body
  if (typeof body !== 'string') return null
  try {
    return JSON.parse(body)
  } catch {
    return null
  }
}

// 抖音图片对象 → 完整 URL（url_cover 是 { urls: [前缀], uri } 结构）
const pickCoverUrl = (album) => {
  const cover = album?.url_cover
  if (!cover) return ''
  const prefix = Array.isArray(cover.urls) ? (cover.urls[0] ?? '') : (cover.urls ?? '')
  if (!prefix || !cover.uri) return prefix || ''
  // 与网页版一致：拼上尺寸模板，避免拿到原图（几 MB）拖慢列表
  return `${prefix}${cover.uri}~c5_375x375.jpg`
}

const isTrackLike = (value) =>
  value != null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  value.id != null &&
  typeof value.name === 'string' &&
  value.name.length > 0

/**
 * 从任意响应结构里收集歌曲对象。
 *
 * 汽水 PC 搜索的已知结构是 `result_groups[].data[].entity.track`，但它换过几次外壳
 * （有时是 `data[].track`，有时把 track 直接放数组里）。与其把解析写死成一个路径
 * —— 接口一变就整栏空白 —— 这里先走已知路径，再退回「按形状递归找」。
 * 递归深度与节点数都有上限，避免异常响应把 JS 线程拖死。
 */
const collectTracks = (payload) => {
  const found = []
  const seen = new Set()
  const push = (track) => {
    if (!isTrackLike(track)) return
    const id = String(track.id)
    if (seen.has(id)) return
    seen.add(id)
    found.push(track)
  }

  const known = payload?.result_groups
  if (Array.isArray(known)) {
    for (const group of known) {
      for (const item of group?.data ?? []) {
        push(item?.entity?.track ?? item?.track ?? item?.entity)
      }
    }
  }
  if (found.length) return found

  let visited = 0
  const walk = (node, depth) => {
    if (node == null || depth > 6 || visited > 3000) return
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1)
      return
    }
    if (typeof node !== 'object') return
    visited++
    if (isTrackLike(node)) {
      push(node)
      return
    }
    for (const value of Object.values(node)) walk(value, depth + 1)
  }
  walk(payload, 0)
  return found
}

const toMusicInfo = (track) => {
  const duration = Number(track.duration) || 0
  return {
    singer: (track.artists ?? [])
      .map(a => a?.name ?? a?.simple_display_name ?? '')
      .filter(Boolean)
      .join('、'),
    name: track.name ?? '',
    albumName: track.album?.name ?? '',
    albumId: track.album?.id ? String(track.album.id) : '',
    songmid: String(track.id),
    source: 'qs',
    interval: formatPlayTime(duration > 1000 ? Math.round(duration / 1000) : duration),
    img: pickCoverUrl(track.album),
    lrc: null,
    otherSource: null,
    types: [],
    _types: {},
    typeUrl: {},
  }
}

/**
 * 用 H5 SEO 接口取单曲详情（与排行榜用的是同一套，无需登录）。
 * 汽水给不了播放地址，但元信息（歌名/歌手/专辑/时长/封面）足够做跨平台匹配播放。
 */
const fetchSeoTrack = async(trackId) => {
  try {
    const { body } = await httpFetch(
      `${SEO_TRACK_HOST}/luna/h5/seo_track?track_id=${encodeURIComponent(trackId)}&device_platform=web`,
      { method: 'get', headers: { 'User-Agent': H5_UA }, timeout: 12000 },
    ).promise
    const payload = parseJsonBody(body)
    const track = payload?.seo_track?.track
    if (!isTrackLike(track)) return null
    return toMusicInfo(track)
  } catch (err) {
    log.warn(`[Qishui Search] seo_track 失败（${trackId}）: ${err?.message ?? err}`)
    return null
  }
}

/** 分享短链（qishui.douyin.com/s/xxx）→ 跟随重定向后从最终 URL / HTML 里取 track_id */
const resolveShareTrackId = async(url) => {
  try {
    const { url: finalUrl, body } = await httpFetch(url, {
      method: 'get',
      headers: { 'User-Agent': H5_UA },
      timeout: 12000,
    }).promise
    return matchTrackId(finalUrl ?? '') || matchTrackId(typeof body === 'string' ? body : '')
  } catch {
    return ''
  }
}

const requestOnce = async(host, keyword, cursor, limit, params) => {
  const query = new URLSearchParams({
    q: keyword,
    cursor,
    limit: String(limit),
    aid: '386088',
    device_platform: 'web',
    ...params,
  })
  const { body, statusCode } = await httpFetch(`${host}/luna/pc/search/track?${query.toString()}`, {
    method: 'get',
    headers: {
      'User-Agent': PC_UA,
      Referer: 'https://www.qishui.com/',
      Accept: 'application/json, text/plain, */*',
    },
    timeout: 12000,
  }).promise
  return { payload: parseJsonBody(body), statusCode, rawLength: typeof body === 'string' ? body.length : 0 }
}

export default {
  limit: 30,
  total: 0,
  page: 0,
  allPage: 1,

  async search(str, page = 1, limit) {
    if (limit == null) limit = this.limit
    const keyword = (str ?? '').trim()
    if (!keyword) return { list: [], allPage: 0, limit, total: 0, source: 'qs' }

    // —— 链接 / 歌曲 ID 直达 ——
    // 关键词搜索依赖汽水 PC 接口（部分网络下会被风控成 200 + 空 body），
    // 但「按链接取单曲」走的是 H5 SEO 接口，稳定可用。所以用户把汽水分享链接
    // （或 track_id）粘进搜索框时，一定能搜到并加入换源/播放。
    const directId = matchTrackId(keyword)
    const shareTrackId = directId || (keyword.includes('http') ? await resolveShareTrackId(keyword) : '')
    if (shareTrackId) {
      const info = await fetchSeoTrack(shareTrackId)
      if (info) {
        this.page = 1
        this.total = 1
        this.allPage = 1
        log.info(`[Qishui Search] 链接解析成功：${shareTrackId} → ${info.name} - ${info.singer}`)
        return { list: [info], allPage: 1, limit, total: 1, source: 'qs' }
      }
    }

    // 汽水用不透明游标翻页；PC 网页版按 limit 递增，这里保持一致
    const cursor = String(Math.max(0, page - 1) * limit)

    for (const host of HOSTS) {
      for (const params of PARAM_SETS) {
        try {
          const { payload, statusCode, rawLength } = await requestOnce(host, keyword, cursor, limit, params)
          const tracks = collectTracks(payload)
          if (!tracks.length) {
            // 200 + 空 body 是风控的典型表现（不是「真的没有结果」）：留一条日志便于真机排查
            log.info(`[Qishui Search] ${host} ${params.search_method}/${params.channel} 无结果（status=${statusCode}，body=${rawLength}B）`)
            continue
          }
          const list = tracks.map(toMusicInfo).filter(item => item.songmid && item.name)
          if (!list.length) continue
          this.page = page
          this.total = list.length
          this.allPage = page
          log.info(`[Qishui Search] "${keyword}" 第 ${page} 页命中 ${list.length} 首（${host}）`)
          return { list, allPage: page, limit, total: list.length, source: 'qs' }
        } catch (err) {
          log.warn(`[Qishui Search] ${host} 请求失败: ${err?.message ?? err}`)
        }
      }
    }

    // 全部候选都失败：返回空而不是 reject —— 聚合搜索里汽水只是其中一栏，
    // 不能因为它拿不到数据就把整页搜索标成失败。
    this.page = page
    this.total = 0
    this.allPage = 0
    return { list: [], allPage: 0, limit, total: 0, source: 'qs' }
  },
}
