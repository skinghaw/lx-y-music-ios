import settingState from '@/store/setting/state'

/**
 * 「连续失败跳歌」上限保护。
 *
 * 播放失败的处理链现在是「换源 → 降音质 → 跳下一首」，跳歌是**兜底**而不是停下来
 * （用户要求：能播就播，播不了就下一首，别停）。但兜底本身需要一个刹车：
 *   - 没网 / 音源全挂时，每一首都会失败 → 一首一首往下跳，几十秒内把整个歌单跳空，
 *     播放器看起来像「自己乱跳」，还白耗电；
 *   - 单曲循环 + 唯一的歌播不出来时，会在「失败→同一首→失败」之间无限打转。
 *
 * 所以记录最近一段时间内的自动失败跳歌次数，超过设置上限就停下来报错
 * （用户手动点播放 / 成功出声 / 切歌会清零，恢复正常后立刻继续工作）。
 */
const WINDOW_MS = 60_000
let failureAt: number[] = []

const prune = (now = Date.now()) => {
  if (!failureAt.length) return
  failureAt = failureAt.filter(at => now - at < WINDOW_MS)
}

/** 记一次「自动失败跳歌」 */
export const notePlayFailure = () => {
  const now = Date.now()
  prune(now)
  failureAt.push(now)
  // 上限保护本身只关心最近 60s，异常场景（同一次失败被重复记）也不该无限增长
  if (failureAt.length > 50) failureAt = failureAt.slice(-50)
}

/** 出声成功 / 用户主动操作时清零 */
export const resetPlayFailureGuard = () => {
  if (failureAt.length) failureAt = []
}

export const getRecentFailureCount = () => {
  prune()
  return failureAt.length
}

/**
 * 是否该停下自动跳歌。
 * 设置项 `player.failoverSkipLimit`：0 / 未设置 = 不限制（保持「永远往下跳」）。
 */
export const shouldStopAutoSkip = (): boolean => {
  const limit = Number(settingState.setting['player.failoverSkipLimit'])
  if (!Number.isFinite(limit) || limit <= 0) return false
  return getRecentFailureCount() >= limit
}
