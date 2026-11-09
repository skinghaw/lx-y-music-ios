import settingState from '@/store/setting/state'
import {
  DEFAULT_PLATFORM_PRIORITY,
  DEFAULT_SOURCE_ORDER,
  getFailoverOrderMode,
  isFailoverSwitchEnabled,
  normalizeDisabledSources,
  normalizeFailoverChain,
  normalizeSourceOrder,
  type ToggleOrderMode,
} from '@/config/playStrategy'

/**
 * 当前这一次换源该用哪张顺序表。
 *
 * 2026-11-09 起「自动切换音源」与「切换平台」并入了失败处理链，两者是不同的步骤：
 * 失败链每走到一个步骤，会先用 `setToggleOrderMode()` 把本次的排序依据摆好，
 * 紧接着才发起取链 —— 取链内部（getOtherSource → sortOtherSourceByStrategy）
 * 读到的就是这一步该用的表。步骤之外的临时换源（手动换源面板等）沿用
 * 「链里第一个换源步骤」的模式。
 */
let activeMode: ToggleOrderMode | null = null

export const setToggleOrderMode = (mode: ToggleOrderMode | null) => {
  activeMode = mode
}

const resolveMode = (): ToggleOrderMode => {
  if (activeMode) return activeMode
  return getFailoverOrderMode(normalizeFailoverChain(settingState.setting['player.failoverChain']))
}

/**
 * 按用户设置的策略对「换源候选」排序。
 *
 * 上游 `getOtherSource` 返回的结果顺序是 findMusic 内部的平台遍历顺序，用户无法干预；
 * 这里在消费前重排一次：
 *   - source   模式：以「参与音源」顺序为准，并剔除未勾选的音源；
 *   - platform 模式：以「平台优先级」顺序为准，全部平台参与。
 *
 * 未参与排序的音源（例如用户顺序表里没有的新平台）统一排在末尾，保证结果可用。
 */
export const sortOtherSourceByStrategy = <T extends { source: string }>(list: T[]): T[] => {
  // 失败链里连一个换源步骤都没有（用户明确不要换源）→ 原样返回
  if (!isFailoverSwitchEnabled(normalizeFailoverChain(settingState.setting['player.failoverChain']))) {
    // 旧策略值仍为换源类的老配置兜底（其余情况确实不该换源）
    if (!activeMode) return list
  }

  const mode = resolveMode()
  const isPlatform = mode === 'platform'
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
