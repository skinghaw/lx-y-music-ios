import settingState from '@/store/setting/state'
import { isUnmeteredNetwork } from '@/utils/nativeModules/network'
import { preloadLog } from '@/utils/preloadLog'

/**
 * 「现在能不能预取下一首」的统一判断（2026-11-16）。
 *
 * 两条预加载链路（起播即预取 `core/player/preload.ts`、播到剩 20 秒预取
 * `core/init/player/preloadNextMusic.ts`）都必须先过这一关，否则会各自写一套
 * 开关判断，改起来必漏一处。
 *
 * 条件：
 *   1) 总开关 `player.isEnableAudioPreload` 打开；
 *   2) 若开了 `player.audioPreloadWifiOnly`（默认开），当前必须是 WiFi / 有线。
 *      判断不出网络类型（unknown）也按「不放行」处理 —— 宁可不预加载，
 *      也不在没确认的情况下偷跑流量。
 */
export const canPreloadNext = async(): Promise<boolean> => {
  if (!settingState.setting['player.isEnableAudioPreload']) return false
  if (!settingState.setting['player.audioPreloadWifiOnly']) return true
  const ok = await isUnmeteredNetwork()
  if (!ok) preloadLog.info('当前不是 WiFi（或无法判断网络类型），跳过预加载；可在设置里关闭「仅 WiFi」')
  return ok
}
