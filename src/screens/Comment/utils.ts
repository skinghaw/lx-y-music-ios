import { toOldMusicInfo } from '@/utils'
import music from '@/utils/musicSdk'
import { log } from '@/utils/log'
import {
  buildCommentChain,
  getCommentState,
  supportsComment,
  type CommentTarget,
} from './crossSource'

export interface Comment {
  id: string
  text: string
  images?: string[]
  location?: string
  timeStr?: string
  userName: string
  avatar?: string
  userId?: string
  likedCount?: number
  replyNum?: number
  reply: Comment[]
}
export interface CommentInfo {
  source: LX.OnlineSource
  comments: Comment[]
  total: number
  page: number
  limit: number
  maxPage: number
}

/** 取消请求：切歌或切换平台时由源内部取消，属于正常中断，不重试也不回退 */
const isCancelled = (error: any) => error?.message == '取消请求'

/**
 * 单平台超时。平台接口被风控/换域名时经常是「不报错也不返回」，
 * 上游没有超时，界面就会一直停在加载中 —— 用户看到的「评论全失效」有一半是这种。
 */
const COMMENT_TIMEOUT = 6000
const withTimeout = async <T,>(promise: Promise<T>, ms: number, label: string): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error(`${label} 超时`)) }, ms)
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error) => { clearTimeout(timer); reject(error) },
    )
  })

/**
 * 用「歌名 + 歌手」在原平台重新搜一次，拿一份**字段完整**的歌曲信息。
 *
 * 这是评论失败的另一个主因：歌单里存的歌常常只有 `id/name/singer`，
 * 缺 `hash`（酷狗）/`strMediaMid`（QQ）/`songId`（网易）这些评论接口要用的字段，
 * 于是评论接口拿 undefined 去请求，必然报错 —— 与「接口挂了」表现一样。
 */
const resolveCommentMusicInfo = async(
  target: CommentTarget,
): Promise<LX.Music.MusicInfoOnline | null> => {
  const sdk = (music as any)[target.source]
  if (typeof sdk?.musicSearch?.search != 'function') return null
  const keyword = `${target.musicInfo.name} ${target.musicInfo.singer}`.trim()
  if (!keyword) return null
  try {
    const result = await withTimeout(
      sdk.musicSearch.search(keyword, 1, 5) as Promise<{ list?: LX.Music.MusicInfoOnline[] }>,
      COMMENT_TIMEOUT,
      `${target.source} 搜索`,
    )
    const list = result?.list ?? []
    if (!list.length) return null
    const name = target.musicInfo.name.trim()
    const singer = target.musicInfo.singer.trim()
    const sameSong = list.find((item) => {
      const itemName = (item.name ?? '').trim()
      const itemSinger = (item.singer ?? '').trim()
      return itemName === name && (!singer || itemSinger.includes(singer) || singer.includes(itemSinger))
    })
    const picked = sameSong ?? list[0]
    log.info(`[评论] ${target.source} 用搜索补全歌曲信息: ${picked.name} - ${picked.singer}`)
    return picked
  } catch (error: any) {
    log.warn(`[评论] ${target.source} 搜索补全失败: ${error?.message ?? error}`)
    return null
  }
}

/**
 * 单平台取评论。
 * 保留上游语义：取消请求直接抛，其余错误最多重试 2 次（共 3 次尝试）。
 */
const fetchCommentFromTarget = async(
  target: CommentTarget,
  page: number,
  limit: number,
  kind: 'hot' | 'new',
  retryNum = 0,
): Promise<CommentInfo> => {
  const commentApi = (music as any)[target.source]?.comment
  const fetcher = kind == 'hot' ? commentApi?.getHotComment : commentApi?.getComment
  if (typeof fetcher != 'function') throw new Error('comment not supported')
  try {
    return await withTimeout(
      fetcher(toOldMusicInfo(target.musicInfo), page, limit) as Promise<CommentInfo>,
      COMMENT_TIMEOUT,
      `${target.source} 评论`,
    )
  } catch (error: any) {
    log.warn(`[评论] ${target.source} 取${kind == 'hot' ? '热门' : '最新'}评论失败: ${error?.message ?? error}`)
    // 只重试一次：跨平台回退还要继续往后走，重试太多会让「换平台」等上十几秒
    if (isCancelled(error) || ++retryNum > 1) throw error
    return fetchCommentFromTarget(target, page, limit, kind, retryNum)
  }
}

/**
 * 单平台取评论（带「字段补全」重试）。
 * 第一次失败后，用搜索得到的完整歌曲信息再试一次 —— 补全的是 id，不是接口。
 */
const fetchCommentFromTargetWithRepair = async(
  target: CommentTarget,
  page: number,
  limit: number,
  kind: 'hot' | 'new',
): Promise<CommentInfo> => {
  try {
    return await fetchCommentFromTarget(target, page, limit, kind)
  } catch (error: any) {
    if (isCancelled(error)) throw error
    const repaired = await resolveCommentMusicInfo(target)
    if (!repaired || repaired.id === target.musicInfo.id) throw error
    log.info(`[评论] ${target.source} 字段可能不全，用搜索到的完整信息重试`)
    return fetchCommentFromTarget({ ...target, musicInfo: repaired }, page, limit, kind)
  }
}

/**
 * 取评论（跨平台回退）。
 *
 * 尝试顺序：
 *   ① 已锁定平台 —— 翻页 / 下拉刷新都沿用它，不再触发搜索
 *   ② 歌曲原平台（仅当该平台实现了评论）
 *   ③ 同曲其他平台 —— 按设置里的「平台优先级」排序
 *
 * 任一平台成功即锁定。全部失败才抛错，由列表显示「加载失败」。
 */
const fetchCommentWithFallback = async(
  musicInfo: LX.Music.MusicInfoOnline,
  page: number,
  limit: number,
  kind: 'hot' | 'new',
): Promise<CommentInfo> => {
  const state = getCommentState(musicInfo)

  // ① 已锁定平台
  if (state.current) {
    try {
      return await fetchCommentFromTarget(state.current, page, limit, kind)
    } catch (error: any) {
      if (isCancelled(error)) throw error
      // 锁定的平台这次也取不到（接口抖动 / 风控）→ 放开，重新走完整链路
      log.warn(`[评论] 已锁定平台 ${state.current.source} 失效，重新选择`)
      state.current = null
    }
  }

  // ② 原平台（失败时用搜索补全字段再试一次）
  if (supportsComment(musicInfo.source)) {
    const target: CommentTarget = {
      musicInfo,
      source: musicInfo.source as LX.OnlineSource,
      isOriginal: true,
    }
    try {
      const info = await fetchCommentFromTargetWithRepair(target, page, limit, kind)
      state.current = target
      return info
    } catch (error: any) {
      if (isCancelled(error)) throw error
      log.warn(`[评论] 原平台 ${musicInfo.source} 不可用，尝试其他平台`)
    }
  }

  // ③ 同曲其他平台
  const chain = await buildCommentChain(musicInfo)
  for (const target of chain) {
    if (target.isOriginal) continue
    try {
      const info = await fetchCommentFromTargetWithRepair(target, page, limit, kind)
      state.current = target
      log.info(`[评论] 原平台不可用，已切换到 ${target.source} 的评论`)
      return info
    } catch (error: any) {
      if (isCancelled(error)) throw error
    }
  }

  throw new Error('没有可用的评论平台')
}

export const getNewComment = async(
  musicInfo: LX.Music.MusicInfoOnline,
  page: number,
  limit: number,
): Promise<CommentInfo> => fetchCommentWithFallback(musicInfo, page, limit, 'new')

export const getHotComment = async(
  musicInfo: LX.Music.MusicInfoOnline,
  page: number,
  limit: number,
): Promise<CommentInfo> => fetchCommentWithFallback(musicInfo, page, limit, 'hot')

export const filterList = (list: Comment[]) => {
  const set = new Set()
  return list.filter((c) => {
    let id = String(c.id)
    if (set.has(id)) return false
    set.add(id)
    return true
  })
}

export const sendComment = async(
  songmid: string,
  content: string,
): Promise<any> => {
  return (music as any).wy.comment.sendComment(songmid, content)
}

export const replyComment = async(
  songmid: string,
  content: string,
  commentId: string,
): Promise<any> => {
  return (music as any).wy.comment.replyComment(songmid, content, commentId)
}

export const deleteComment = async(
  songmid: string,
  commentId: string,
): Promise<any> => {
  return (music as any).wy.comment.deleteComment(songmid, commentId)
}
