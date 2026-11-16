import { enforceAudioCacheLimit } from '@/utils/nativeModules/cache'
import settingState from '@/store/setting/state'
import { log } from '@/utils/log'

/**
 * 歌曲缓存上限的「自动清理」调度（2026-11-16 用户需求）。
 *
 * 只做两件事：读设置、按间隔决定要不要调原生清理。
 * 真正的 LRU 删除在原生（`CacheModule.enforceAudioCacheLimit`），因为它要遍历
 * 目录、比较修改时间、跳过正在写入的文件 —— 放 JS 得为每个文件过一次桥。
 *
 * 触发时机（都走这里的节流）：
 *   - 冷启动
 *   - 每次切歌成功起播
 *   - 进后台（顺手做一次，用户感知不到）
 */

/** 两次自动清理之间的最小间隔：清理本身要遍历目录，不必太频繁 */
const MIN_INTERVAL_MS = 10 * 60 * 1000

let lastRunAt = 0
let running = false

export const maybeEnforceAudioCacheLimit = (force = false) => {
  const limitMb = Number(settingState.setting['player.audioCacheLimit']) || 0
  // 0 = 不限制（用户选了「不限制」或旧版本没这个键）
  if (limitMb <= 0) return
  const now = Date.now()
  if (!force && now - lastRunAt < MIN_INTERVAL_MS) return
  if (running) return
  lastRunAt = now
  running = true
  void enforceAudioCacheLimit(limitMb * 1024 * 1024)
    .then((freed) => {
      if (freed > 0) {
        log.info(`[audioCache] 超过上限（${limitMb}MB），已清理 ${(freed / 1048576).toFixed(1)}MB`)
      }
    })
    .catch((err: any) => {
      log.warn('[audioCache] 自动清理失败:', err?.message ?? err)
    })
    .finally(() => {
      running = false
    })
}
