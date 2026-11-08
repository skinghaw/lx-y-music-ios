import { getOtherSource } from '@/core/music/utils'
import { DEFAULT_PLATFORM_PRIORITY, normalizeSourceOrder } from '@/config/playStrategy'
import music from '@/utils/musicSdk'
import settingState from '@/store/setting/state'
import { log } from '@/utils/log'

/**
 * 跨平台评论回退。
 *
 * 背景：上游只给 wy / kg / kw / tx / mg 五个平台写了 comment.js，
 * bilibili / git / qs 等平台根本没有评评论能力。上游的处理是
 * `if (!music[source]?.comment) return`——直接返回，界面永久停在「加载中」。
 * 另外即使平台支持，接口抖动 / 风控时也只能显示「加载失败」。
 *
 * 这里补两层：
 *   ① 原平台失败（或不支持）→ 用同曲搜索找到其他平台的版本，取那个平台的评论
 *   ② 候选平台按用户设置里的「平台优先级」排序，与自动换源的偏好保持一致
 *
 * 候选链只在「真的需要」时才构建（构建要跑一次同曲搜索，约 1~12 秒），
 * 原平台正常时零额外开销。
 */

/** 实现了 comment.js（getComment / getHotComment）的平台 */
export const COMMENT_SOURCE_IDS = ['wy', 'kg', 'kw', 'tx', 'mg'] as const
export type CommentSourceId = (typeof COMMENT_SOURCE_IDS)[number]

export interface CommentTarget {
  musicInfo: LX.Music.MusicInfoOnline
  source: LX.OnlineSource
  /** 是否为歌曲原本所在的平台 */
  isOriginal: boolean
}

/** 该平台是否具备评论能力（同时校验模块与接口确实存在，避免自定义源误判） */
export const supportsComment = (source: string): boolean => {
  if (!(COMMENT_SOURCE_IDS as readonly string[]).includes(source)) return false
  return typeof (music as any)[source]?.comment?.getComment === 'function'
}

interface SourceState {
  /** 完整候选链（原平台在首位，其余按平台优先级排序） */
  targets: CommentTarget[]
  /** 已确认可用的平台：锁定后翻页 / 刷新都沿用它，不再重新搜索 */
  current: CommentTarget | null
  /** 候选链是否已构建完成 */
  chainReady: boolean
  /** 构建中的 Promise，避免并发重复搜索 */
  chainPromise: Promise<CommentTarget[]> | null
}

const states = new Map<string, SourceState>()

export const getCommentState = (musicInfo: LX.Music.MusicInfoOnline): SourceState => {
  let state = states.get(musicInfo.id)
  if (!state) {
    // 只是浏览记录，不需要精确淘汰，超量整体清空即可
    if (states.size > 30) states.clear()
    state = { targets: [], current: null, chainReady: false, chainPromise: null }
    states.set(musicInfo.id, state)
  }
  return state
}

/**
 * 构建候选链：原平台（若支持评论）→ 同曲其他平台，按平台优先级排序。
 *
 * 同曲搜索超时或失败时不抛错，退化成「只有原平台」的链，让上层正常报错。
 */
export const buildCommentChain = async(musicInfo: LX.Music.MusicInfoOnline): Promise<CommentTarget[]> => {
  const state = getCommentState(musicInfo)
  if (state.chainReady) return state.targets
  if (state.chainPromise) return state.chainPromise

  state.chainPromise = (async() => {
    const list: CommentTarget[] = []
    const seen = new Set<string>()

    // ① 原平台优先
    if (supportsComment(musicInfo.source)) {
      list.push({ musicInfo, source: musicInfo.source, isOriginal: true })
      seen.add(musicInfo.source)
    }

    // ② 同曲跨平台候选
    let others: LX.Music.MusicInfoOnline[] = []
    try {
      others = await getOtherSource(musicInfo)
    } catch (err: any) {
      log.warn(`[评论回退] 同曲搜索失败: ${err?.message ?? err}`)
    }

    const priority = normalizeSourceOrder(
      settingState.setting['player.platformPriority'],
      DEFAULT_PLATFORM_PRIORITY,
    )
    const rank = (source: string) => {
      const index = priority.indexOf(source)
      return index === -1 ? priority.length : index
    }

    others
      .filter(item => supportsComment(item.source) && !seen.has(item.source))
      .sort((a, b) => rank(a.source) - rank(b.source))
      .forEach((item) => {
        seen.add(item.source)
        list.push({ musicInfo: item, source: item.source, isOriginal: false })
      })

    state.targets = list
    state.chainReady = true
    log.info(`[评论回退] 候选链: ${list.map(item => item.source).join(' → ') || '无'}`)
    return list
  })().finally(() => {
    state.chainPromise = null
  })

  return state.chainPromise
}

/** 当前锁定使用的评论平台（首次成功取到评论后才有值） */
export const getCurrentCommentTarget = (musicInfo: LX.Music.MusicInfoOnline): CommentTarget | null =>
  getCommentState(musicInfo).current

/** 手动切换用：候选链里已排好的平台列表 */
export const listCommentTargets = async(
  musicInfo: LX.Music.MusicInfoOnline,
): Promise<CommentTarget[]> => buildCommentChain(musicInfo)

/**
 * 手动切到下一个候选平台，返回新的目标；没有其他候选时返回 null。
 * 只改「锁定平台」，真正的取评论由上层重新触发。
 */
export const switchNextCommentTarget = async(
  musicInfo: LX.Music.MusicInfoOnline,
): Promise<CommentTarget | null> => {
  const state = getCommentState(musicInfo)
  const list = await buildCommentChain(musicInfo)
  if (list.length < 2) return null
  // current 为空说明还在用首个候选（原平台），下次点应该跳到第二个而不是绕回自己
  const base = state.current
    ? list.findIndex(item => item.source === state.current!.source)
    : 0
  const next = list[(base + 1) % list.length]
  state.current = next
  return next
}
