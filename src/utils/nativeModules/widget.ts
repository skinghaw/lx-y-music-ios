import { NativeModules } from 'react-native'

import { log } from '@/utils/log'

/**
 * 桌面小组件原生桥（ios/LxMusicMobile/Widget/LXWidgetModule.m）。
 * 原生模块不存在时（Android / 未编译）全部降级为空操作。
 */
interface WidgetNativeModule {
  updateNowPlaying?: (info: { title: string, artist: string, isPlaying: boolean }) => void
}

const native = NativeModules.LXWidget as WidgetNativeModule | undefined

export const isWidgetSupported = typeof native?.updateNowPlaying === 'function'

export const updateWidgetNowPlaying = (info: {
  title: string
  artist: string
  isPlaying: boolean
}) => {
  if (!isWidgetSupported) return
  try {
    native?.updateNowPlaying?.(info)
  } catch (err: any) {
    log.warn(`[Widget] 更新失败: ${err?.message ?? err}`)
  }
}
