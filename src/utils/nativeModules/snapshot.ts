import { NativeModules } from 'react-native'

import { log } from '@/utils/log'

/**
 * 长图截屏原生桥（ios/LxMusicMobile/Snapshot/LXSnapshotModule.m）。
 * 原生模块不存在时（Android / 未编译）返回 null，调用方自行降级。
 */
interface SnapshotNativeModule {
  capture?: (fileName: string) => Promise<string>
}

const native = NativeModules.LXSnapshot as SnapshotNativeModule | undefined

export const isSnapshotSupported = typeof native?.capture === 'function'

/**
 * 把当前页面（含滚动到屏幕外的内容）渲染成 PNG，返回临时文件的绝对路径。
 */
export const captureLongImage = async(fileName: string): Promise<string | null> => {
  if (!isSnapshotSupported) return null
  try {
    return await native!.capture!(fileName)
  } catch (err: any) {
    log.warn(`[Snapshot] 截图失败: ${err?.message ?? err}`)
    return null
  }
}
