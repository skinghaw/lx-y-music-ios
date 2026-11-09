import settingState from '@/store/setting/state'
import {
  DEFAULT_PLATFORM_PRIORITY,
  DEFAULT_SOURCE_ORDER,
  isToggleStrategy,
  normalizeDisabledSources,
  normalizeFailoverChain,
  normalizeSourceOrder,
} from '@/config/playStrategy'

/**
 * 按用户设置的策略对「换源候选」排序。
 *
 * 上游 `getOtherSource` 返回的结果顺序是 findMusic 内部的平台遍历顺序，用户无法干预；
 * 这里在消费前重排一次：
 *   - toggleSource   ：以「参与音源」顺序为准，并剔除未勾选的音源；
 *   - togglePlatform ：以「平台优先级」顺序为准，全部平台参与；
 *   - 其它策略       ：原样返回（此时上层根本不会走到换源分支）。
 *
 * 未参与排序的音源（例如用户顺序表里没有的新平台）统一排在末尾，保证结果可用。
 */
export const sortOtherSourceByStrategy = <T extends { source: string }>(list: T[]): T[] => {
  const strategy = settingState.setting['player.playStrategy'] as string
  // 2026-11-09 起「失败处理」改成有序步骤链（player.failoverChain）。链里只要有
  // 「换源」这一步就必须按顺序表重排，哪怕旧策略值还停在 lowerQuality/playNext
  // （老用户的持久化值），否则换源候选会按 findMusic 的内部顺序乱来。
  const chainSwitch = normalizeFailoverChain(settingState.setting['player.failoverChain'])
    .includes('switchSource')
  if (!isToggleStrategy(strategy) && !chainSwitch) return list

  const isPlatform = strategy === 'togglePlatform'
  const order = normalizeSourceOrder(
    isPlatform
      ? settingState.setting['player.platformPriority']
      : settingState.setting['player.toggleSourceOrder'],
    isPlatform ? DEFAULT_PLATFORM_PRIORITY : DEFAULT_SOURCE_ORDER,
  )

  let candidates = list
  if (!isPlatform) {
    const disabled = normalizeDisabledSources(settingState.setting['player.toggleSourceDisabled'])
    if (disabled.length) {
      const enabled = list.filter(item => !disabled.includes(item.source))
      // 全被取消勾选时退化为不筛选，避免「换源完全失效」这种更难排查的状态
      if (enabled.length) candidates = enabled
    }
  }

  const rank = new Map<string, number>()
  order.forEach((id, index) => rank.set(id, index))
  const last = order.length
  return [...candidates].sort((a, b) => (rank.get(a.source) ?? last) - (rank.get(b.source) ?? last))
}
