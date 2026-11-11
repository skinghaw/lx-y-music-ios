import { getPicPath } from './index'
import { getCachedQsCover, fetchQsCover } from './qsCover'

/**
 * 列表项封面动态获取。
 *
 * 问题背景：cookie 登录平台歌单、WebDAV 同步、备份导入的歌曲，其 meta.picUrl 常为空，
 * 列表直接用静态 meta.picUrl 就显示无封面；而播放时 player.ts 会调 getPicPath 动态
 * 获取（在线接口/本地内嵌/网盘封面），所以「播放有封面、列表无封面」。
 *
 * 这里把同一套动态获取逻辑下沉到列表层：meta.picUrl 为空时按需调用 getPicPath
 * （内部已按 source 分发：在线 / webdav / 本地 / qs），结果按「歌名|歌手」缓存，
 * 并带并发上限，避免列表逐行触发请求打爆接口。
 */
const coverCache = new Map<string, string>()
const coverInflight = new Map<string, Promise<string>>()

const MAX_CONCURRENT = 4
let activeCount = 0
const taskQueue: Array<() => void> = []

/**
 * 滚动期间暂停封面加载。
 *
 * 为什么需要：列表每行进入视野都会调 `fetchCoverUrl`，虽然同时只有 4 个在跑，
 * 但**排队队列没有上限** —— 快速滑动时一次能堆几十上百个任务，滚动停下后它们
 * 还在陆续发请求、陆续 setState 触发该行重渲染。表现为「手指停下来列表还在抖」，
 * 省电模式（CPU 降频）下尤其明显。
 *
 * 现在滚动一开始就暂停入队（已在跑的 4 个不打断），停止 120ms 后恢复，
 * 并通过 epoch 让所有挂载中的行重跑 effect 把可见封面补上。
 */
let coverLoadPaused = false
let coverLoadEpoch = 0
const resumeListeners = new Set<() => void>()
/**
 * 暂停的**时间上界**兜底（2026-11-11 补）。
 *
 * 暂停是全局单例，靠列表的 onScrollEndDrag / onMomentumScrollEnd 解除。
 * 只要有一条路径没走到（列表在滑动中被卸载、JS 异常打断了后续回调、
 * 手势被系统抢走……），这个标志就会永久为 true —— 表现是「所有列表封面
 * 再也不加载」，用户实测过「闪退之后连封面都卡掉了」正是这个现象。
 * 所以任何一次暂停都带一个上限，到点无条件恢复。
 */
const COVER_PAUSE_MAX_MS = 2500
let pauseGuardTimer: ReturnType<typeof setTimeout> | null = null

const clearPauseGuard = () => {
  if (pauseGuardTimer == null) return
  clearTimeout(pauseGuardTimer)
  pauseGuardTimer = null
}

export const setCoverLoadPaused = (paused: boolean) => {
  if (coverLoadPaused === paused) return
  coverLoadPaused = paused
  clearPauseGuard()
  if (paused) {
    pauseGuardTimer = setTimeout(() => {
      pauseGuardTimer = null
      if (!coverLoadPaused) return
      coverLoadPaused = false
      coverLoadEpoch++
      for (const listener of resumeListeners) listener()
    }, COVER_PAUSE_MAX_MS)
    return
  }
  coverLoadEpoch++
  // 恢复：让所有挂载中的行重新尝试（它们滚动期间拿不到封面）
  for (const listener of resumeListeners) listener()
}

export const isCoverLoadPaused = () => coverLoadPaused

/**
 * 全局应急出口：崩溃兜底（app.ts 的 ErrorUtils handler）用它把暂停状态清掉。
 * 通过 global 暴露而不是让入口文件 import 本模块 —— 入口在这个阶段不能把
 * 取链/封面这一整套依赖拉起来。
 */
;(global.lx as any).resetCoverLoadPause = () => { setCoverLoadPaused(false) }

export const getCoverLoadEpoch = () => coverLoadEpoch

export const subscribeCoverLoadResume = (listener: () => void) => {
  resumeListeners.add(listener)
  return () => { resumeListeners.delete(listener) }
}

const runWithLimit = async(fn: () => Promise<string>): Promise<string> => {
  return new Promise<string>((resolve, reject) => {
    const execute = (): void => {
      activeCount++
      fn()
        .then(resolve, reject)
        .finally(() => {
          activeCount--
          const next = taskQueue.shift()
          if (next) next()
        })
    }
    if (activeCount < MAX_CONCURRENT) execute()
    else taskQueue.push(execute)
  })
}

interface CoverSong { source: string, name: string, singer: string }

const keyOf = (song: CoverSong): string =>
  `${song.source}|${song.name}|${song.singer}`

export const getCachedCoverUrl = (song: CoverSong): string => {
  if (song.source === 'qs') return getCachedQsCover(song as LX.Music.MusicInfoOnline)
  return coverCache.get(keyOf(song)) ?? ''
}

export const fetchCoverUrl = async(song: CoverSong): Promise<string> => {
  // qs 源沿用既有跨平台匹配逻辑（含其独立缓存）
  if (song.source === 'qs') {
    if (coverLoadPaused && !getCachedCoverUrl(song)) return ''
    return fetchQsCover(song as LX.Music.MusicInfoOnline)
  }

  const key = keyOf(song)
  const cached = coverCache.get(key)
  if (cached) return cached
  const inflight = coverInflight.get(key)
  if (inflight) return inflight
  // 滚动中：不排队（缓存未命中就先空着，停下来会重试）
  if (coverLoadPaused) return ''

  const task = runWithLimit(async() =>
    getPicPath({ musicInfo: song as LX.Music.MusicInfo, isRefresh: false }),
  )
    .then((url) => {
      if (url) coverCache.set(key, url)
      return url
    })
    .catch(() => '')
    .finally(() => {
      coverInflight.delete(key)
    })
  coverInflight.set(key, task)
  return task
}
