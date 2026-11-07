// 自动切换策略：播放策略枚举与预设。
// 复刻 KMusic 设置页「自动切换策略」弹窗（截图 IMG_1679）的「播放策略」4 选 1，
// 底层映射到现有的 player.failureStrategy 顺序。

export type PlaybackStrategyId =
  | 'keepCurrentQuality'
  | 'qualityFirstAllowDowngrade'
  | 'originalSourceFirstAllowDowngrade'
  | 'currentSourceFirstAllowDowngrade'

export interface PlaybackStrategyOption {
  id: PlaybackStrategyId
  // 标题（i18n key 前缀，实际文案走 i18n）
  titleKey: string
  descKey: string
  // 对应的失败策略顺序（player.failureStrategy）
  failureStrategy: string[]
  // 是否允许音质降级（含 lowerQuality）
  allowsDowngrade: boolean
  // 优先轴：sourceFirst = 先换音源；platformFirst = 先换平台
  priorityAxis: 'sourceFirst' | 'platformFirst'
}

// 4 个播放策略（与截图 IMG_1679 文案一致）
export const PLAYBACK_STRATEGY_OPTIONS: PlaybackStrategyOption[] = [
  {
    id: 'keepCurrentQuality',
    titleKey: 'auto_switch_strategy_keep_quality',
    descKey: 'auto_switch_strategy_keep_quality_tip',
    failureStrategy: ['togglePlatform', 'toggleSource', 'playNext'],
    allowsDowngrade: false,
    priorityAxis: 'platformFirst',
  },
  {
    id: 'qualityFirstAllowDowngrade',
    titleKey: 'auto_switch_strategy_quality_first',
    descKey: 'auto_switch_strategy_quality_first_tip',
    failureStrategy: ['lowerQuality', 'togglePlatform', 'playNext', 'toggleSource'],
    allowsDowngrade: true,
    priorityAxis: 'sourceFirst',
  },
  {
    id: 'originalSourceFirstAllowDowngrade',
    titleKey: 'auto_switch_strategy_original_source_first',
    descKey: 'auto_switch_strategy_original_source_first_tip',
    failureStrategy: ['toggleSource', 'lowerQuality', 'togglePlatform', 'playNext'],
    allowsDowngrade: true,
    priorityAxis: 'sourceFirst',
  },
  {
    id: 'currentSourceFirstAllowDowngrade',
    titleKey: 'auto_switch_strategy_current_source_first',
    descKey: 'auto_switch_strategy_current_source_first_tip',
    failureStrategy: ['togglePlatform', 'lowerQuality', 'toggleSource', 'playNext'],
    allowsDowngrade: true,
    priorityAxis: 'platformFirst',
  },
]

export const DEFAULT_PLAYBACK_STRATEGY: PlaybackStrategyId = 'qualityFirstAllowDowngrade'

// 由当前 failureStrategy 顺序反推播放策略 id（用于旧数据兼容/兜底显示）。
export const strategyIdFromFailureStrategy = (strategy: string[] | undefined): PlaybackStrategyId => {
  if (!Array.isArray(strategy) || !strategy.length) return DEFAULT_PLAYBACK_STRATEGY
  const hasLowerQuality = strategy.includes('lowerQuality')
  const lowerIndex = strategy.indexOf('lowerQuality')
  const toggleSourceIndex = strategy.indexOf('toggleSource')
  const togglePlatformIndex = strategy.indexOf('togglePlatform')

  if (!hasLowerQuality) return 'keepCurrentQuality'
  // 音质优先：lowerQuality 在最前
  if (lowerIndex === 0) return 'qualityFirstAllowDowngrade'
  // 原平台优先：toggleSource 在 lowerQuality 前（先换音源再降级）
  if (toggleSourceIndex >= 0 && toggleSourceIndex < lowerIndex) return 'originalSourceFirstAllowDowngrade'
  // 当前音源优先：togglePlatform 在 lowerQuality 前（先换平台再降级）
  if (togglePlatformIndex >= 0 && togglePlatformIndex < lowerIndex) return 'currentSourceFirstAllowDowngrade'
  return DEFAULT_PLAYBACK_STRATEGY
}

// 参与自动换源的音源顺序（默认全平台，按 musicSdk 内置顺序）。
// id 与 musicSdk 的 sources 一致，qs = 汽水音乐。
export const AUTO_TOGGLE_SOURCE_IDS = ['kw', 'kg', 'tx', 'wy', 'mg', 'qs'] as const
