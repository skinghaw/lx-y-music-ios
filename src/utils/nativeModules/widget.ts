import { NativeModules } from 'react-native'

import { log } from '@/utils/log'

/**
 * 桌面小组件原生桥（ios/LxMusicMobile/Widget/LXWidgetModule.m）。
 * 原生模块不存在时（Android / 未编译）全部降级为空操作。
 *
 * 数据通道有两条，原生侧自动选择：
 *   appgroup  —— App Group 容器，正版/付费签名（主 App 与扩展都签同一 group）
 *   pluginkit —— Widget 扩展的 PluginKit 容器，巨魔 / 越狱下主 App 无视沙盒直写
 */
export interface WidgetNowPlayingInfo {
  title: string
  artist: string
  isPlaying: boolean
  /** 歌曲 id：原生侧用它给封面文件命名 */
  songId?: string
  /** 封面地址：原生侧下载后存进容器，小组件从容器读图 */
  coverUrl?: string
  /** 当前播放位置（秒） */
  position?: number
  /** 总时长（秒） */
  duration?: number
}

export type WidgetChannel = 'appgroup' | 'pluginkit' | 'none'

export interface WidgetSnapshot {
  title?: string
  artist?: string
  songId?: string
  isPlaying?: boolean
  position?: number
  duration?: number
  updatedAt?: number
  /** 封面文件名（容器 LXCovers/ 下） */
  cover?: string
  coverUrl?: string
}

/** 小组件数据通道诊断结果 */
export interface WidgetDiagnosis {
  appGroupId: string
  widgetBundleId: string
  /** 实际写入通道 */
  channel: WidgetChannel
  /** App Group 容器是否可访问（false = 签名没带或 group 未注册） */
  hasAppGroupContainer: boolean
  appGroupPath: string
  /** Widget 扩展的 PluginKit 容器是否可达（可达 = 巨魔/越狱，沙盒已破） */
  hasPluginKitContainer: boolean
  pluginKitPath: string
  containerPath: string
  containerWritable: boolean
  probePath: string
  /** 快照文件是否已写入 —— 这是小组件真正读的东西 */
  hasSnapshot: boolean
  snapshotPath: string
  snapshot: WidgetSnapshot
  /** 检测到越狱 / 巨魔特征路径 */
  jailbreak: boolean
  /** 能读到 PluginKit 容器 = 沙盒已突破 */
  sandboxBroken: boolean
}

interface WidgetNativeModule {
  updateNowPlaying?: (info: WidgetNowPlayingInfo) => void
  diagnose?: () => Promise<WidgetDiagnosis>
  resetContainerCache?: () => void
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

/** 清掉原生侧的容器探测缓存（重装 / 重新签名后需要重新探测） */
export const resetWidgetContainerCache = () => {
  try {
    native?.resetContainerCache?.()
  } catch (err: any) {
    log.warn(`[Widget] 重置容器缓存失败: ${err?.message ?? err}`)
  }
}

export const reloadWidgetTimelines = () => {
  try {
    native?.reloadTimelines?.()
  } catch (err: any) {
    log.warn(`[Widget] 刷新失败: ${err?.message ?? err}`)
  }
}
