import { NativeModules } from 'react-native'

import { log } from '@/utils/log'

/**
 * 桌面小组件原生桥（ios/LxMusicMobile/Widget/LXWidgetModule.m）。
 * 原生模块不存在时（Android / 未编译）全部降级为空操作。
 */
export interface WidgetNowPlayingInfo {
  title: string
  artist: string
  isPlaying: boolean
  /** 歌曲 id：原生侧用它给封面文件命名 */
  songId?: string
  /** 封面地址：原生侧下载后存进 App Group 容器，小组件从容器读图 */
  coverUrl?: string
  /** 当前播放位置（秒） */
  position?: number
  /** 总时长（秒） */
  duration?: number
}

interface WidgetNativeModule {
  updateNowPlaying?: (info: WidgetNowPlayingInfo) => void
}

const native = NativeModules.LXWidget as WidgetNativeModule | undefined

export const isWidgetSupported = typeof native?.updateNowPlaying === 'function'

export const updateWidgetNowPlaying = (info: WidgetNowPlayingInfo) => {
  if (!isWidgetSupported) return
  try {
    native?.updateNowPlaying?.(info)
  } catch (err: any) {
    log.warn(`[Widget] 更新失败: ${err?.message ?? err}`)
  }
}
