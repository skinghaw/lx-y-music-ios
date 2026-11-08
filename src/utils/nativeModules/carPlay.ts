import { NativeEventEmitter, NativeModules } from 'react-native'

import { log } from '@/utils/log'

/**
 * CarPlay 原生桥（ios/LxMusicMobile/CarPlay/LXCarPlayModule.m）。
 *
 * - JS → 原生：updateCarPlaySnapshot(snapshot) 推界面数据；
 * - 原生 → JS：LXCarPlaySelect 事件（车主在车机上点了某首歌）。
 *
 * 非 iOS / 未编译进原生模块时全部降级为空操作，不会影响手机端逻辑。
 */
interface CarPlayNativeModule {
  updateSnapshot?: (snapshot: unknown) => void
  isConnected?: () => Promise<boolean>
}

const native = NativeModules.LXCarPlay as CarPlayNativeModule | undefined

export const isCarPlaySupported = typeof native?.updateSnapshot === 'function'

export const updateCarPlaySnapshot = (snapshot: unknown) => {
  if (!isCarPlaySupported) return
  try {
    native?.updateSnapshot?.(snapshot)
  } catch (err: any) {
    log.warn(`[CarPlay] 推送快照失败: ${err?.message ?? err}`)
  }
}

export const isCarPlayConnected = async(): Promise<boolean> => {
  if (typeof native?.isConnected !== 'function') return false
  try {
    return await native.isConnected()
  } catch {
    return false
  }
}

export interface CarPlaySelectInfo {
  id?: string
  listId?: string
}

export const addCarPlaySelectListener = (handler: (info: CarPlaySelectInfo) => void): (() => void) => {
  if (!isCarPlaySupported) return () => {}
  const emitter = new NativeEventEmitter(native as any)
  const subscription = emitter.addListener('LXCarPlaySelect', handler)
  return () => { subscription.remove() }
}
