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
    return await fetcher(toOldMusicInfo(target.musicInfo), page, limit) as CommentInfo
  } catch (error: any) {
    log.warn(`[评论] ${target.source} 取${kind == 'hot' ? '热门' : '最新'}评论失败: ${error?.message ?? error}`)
    if (isCancelled(error) || ++retryNum > 2) throw error
    return fetchCommentFromTarget(target, page, limit, kind, retryNum)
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

  // ② 原平台
  if (supportsComment(musicInfo.source)) {
    const target: CommentTarget = {
      musicInfo,
      source: musicInfo.source as LX.OnlineSource,
      isOriginal: true,
    }
    try {
      const info = await fetchCommentFromTarget(target, page, limit, kind)
      state.current = target
      return info
    } catch (error: any) {
      if (isCancelled(error)) throw error
    }
  }

  // ③ 同曲其他平台
  const chain = await buildCommentChain(musicInfo)
  for (const target of chain) {
    if (target.isOriginal) continue
    try {
      const info = await fetchCommentFromTarget(target, page, limit, kind)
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
