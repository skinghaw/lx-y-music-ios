import { NativeModules } from 'react-native'
import { log } from '@/utils/log'

/**
 * 当前网络接入类型（2026-11-16）。
 *
 * 用途：预加载下一首默认「仅 WiFi」（`player.audioPreloadWifiOnly`）—— 蜂窝下预取
 * 下一首会白烧流量，而收益（切歌快一点）在流量面前不划算。
 *
 * 原生实现见 ios/LxMusicMobile/AppDelegate.mm 的 `CacheModule.getNetworkType`
 * （getifaddrs 读接口表：en0 = WiFi，pdp_ip* = 蜂窝）。项目没有 NetInfo 依赖，
 * 这样不用装新包，也不会让 CI 多装一个 native module。
 */

export type NetworkType = 'wifi' | 'cellular' | 'wired' | 'none' | 'unknown'

const { CacheModule } = NativeModules

/** 结果缓存：同一次播放链路里可能连问好几次，网络类型不会毫秒级变化 */
const CACHE_TTL_MS = 5000
let cachedType: NetworkType = 'unknown'
let cachedAt = 0

export const getNetworkType = async(): Promise<NetworkType> => {
  const now = Date.now()
  if (now - cachedAt < CACHE_TTL_MS) return cachedType
  if (!CacheModule?.getNetworkType) {
    cachedType = 'unknown'
    cachedAt = now
    return cachedType
  }
  try {
    const type = await CacheModule.getNetworkType() as string
    cachedType = (['wifi', 'cellular', 'wired', 'none'].includes(type) ? type : 'unknown') as NetworkType
  } catch (err: any) {
    log.warn('[network] 读取网络类型失败:', err?.message ?? err)
    cachedType = 'unknown'
  }
  cachedAt = now
  return cachedType
}

/**
 * 是否「可以放心预加载」：WiFi / 有线算，蜂窝与未知一律不算。
 * 未知按不放行处理 —— 宁可不预加载，也不在没确认的情况下偷跑流量。
 */
export const isUnmeteredNetwork = async(): Promise<boolean> => {
  const type = await getNetworkType()
  return type === 'wifi' || type === 'wired'
}
