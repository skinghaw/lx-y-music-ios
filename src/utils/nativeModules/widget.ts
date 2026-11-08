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

/** 小组件数据通道诊断结果（区分「签名没带授权」和「逻辑没写进去」） */
export interface WidgetDiagnosis {
  appGroupId: string
  /** 能否拿到共享容器；false = 签名没带 App Group，小组件必然读不到 */
  hasContainer: boolean
  containerPath: string
  /** 能否在容器里写文件（小组件读封面靠这条通道） */
  containerWritable: boolean
  probePath: string
  hasDefaults: boolean
  /** UserDefaults 写入后能否读回 */
  writeOk: boolean
  title: string
  artist: string
  songId: string
  isPlaying: boolean
  position: number
  duration: number
  updatedAt: number
  coverFile: string
  coverExists: boolean
}

interface WidgetNativeModule {
  updateNowPlaying?: (info: WidgetNowPlayingInfo) => void
  diagnose?: () => Promise<WidgetDiagnosis>
  reloadTimelines?: () => void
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

export const diagnoseWidget = async(): Promise<WidgetDiagnosis | null> => {
  if (typeof native?.diagnose !== 'function') return null
  try {
    return await native.diagnose()
  } catch (err: any) {
    log.warn(`[Widget] 诊断失败: ${err?.message ?? err}`)
    return null
  }
}

export const reloadWidgetTimelines = () => {
  try {
    native?.reloadTimelines?.()
  } catch (err: any) {
    log.warn(`[Widget] 刷新失败: ${err?.message ?? err}`)
  }
}
