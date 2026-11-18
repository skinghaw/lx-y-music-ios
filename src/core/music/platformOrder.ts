import settingState from '@/store/setting/state'
import {
  DEFAULT_PLATFORM_ORDER,
  normalizeDisabledPlatforms,
  normalizePlatformOrder,
} from '@/config/playStrategy'

/**
 * 按用户设置的「平台优先级」给**换平台候选**排序。
 *
 * 注意这里是**平台**（kw/kg/tx…），不是音源脚本。
 * 「换音源」走的是 `common.apiSource`（自定义音源脚本），不经过这个函数
 * —— 那一步只需要把当前歌重新取一次链，不需要对任何候选列表排序。
 *
 * 上游 `getOtherSource` 返回的结果顺序是 findMedia 内部的平台遍历顺序，用户无法干预；
 * 这里在消费前重排一次：
 *   - 顺序以 `player.platformOrder` 为准；
 *   - `player.platformDisabled` 里的平台不参与（用户明确不想用）；
 *   - 顺序表里没有的平台统一排在末尾，保证结果仍然可用。
 */
export const sortPlatformCandidates = <T extends { source: string }>(list: T[]): T[] => {
  const order = normalizePlatformOrder(settingState.setting['player.platformOrder'], DEFAULT_PLATFORM_ORDER)
  const disabled = normalizeDisabledPlatforms(settingState.setting['player.platformDisabled'])

  let candidates = list
  if (disabled.length) {
    const enabled = list.filter(item => !disabled.includes(item.source))
    // 全被取消勾选时退化为不筛选，避免「换平台完全失效」这种更难排查的状态
    if (enabled.length) candidates = enabled
  }

  const rank = new Map<string, number>()
  order.forEach((id, index) => rank.set(id, index))
  const last = order.length
  return [...candidates].sort((a, b) => (rank.get(a.source) ?? last) - (rank.get(b.source) ?? last))
}
