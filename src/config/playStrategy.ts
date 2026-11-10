/**
 * 播放失败自动切换策略。
 *
 * 与上游的区别：上游把「取地址失败 → 换源」写死在 music 层（allowToggleSource 恒为
 * true），用户既关不掉、也决定不了先试哪个平台。这里把它提成设置项：
 *
 *   playNext       直接放弃，交给「播放失败自动跳过」（不降音质、不刷新、不换源）
 *   lowerQuality   只降音质重试（不刷新 URL、不换源）
 *   toggleSource   降音质 → 刷新 URL ×2 → 按「参与音源」顺序换源
 *   togglePlatform 降音质 → 刷新 URL ×2 → 按「平台优先级」换源
 *
 * 三份数据：
 *   player.toggleSourceOrder     参与换源的音源「顺序」（全量，顺序即尝试顺序）
 *   player.toggleSourceDisabled  上述列表里**未勾选**的音源（不参与换源）
 *   player.platformPriority      平台优先级顺序（全部参与）
 *
 * 顺序表存全量而不是只存勾选项：这样后续版本新增平台时能自动补进列表，
 * 老用户也能看到它、决定要不要勾选。
 */

export type PlayStrategy = 'playNext' | 'lowerQuality' | 'toggleSource' | 'togglePlatform'

export const PLAY_STRATEGY_OPTIONS: Array<{ id: PlayStrategy, nameKey: string }> = [
  { id: 'toggleSource', nameKey: 'setting_play_failure_toggle_source' },
  { id: 'togglePlatform', nameKey: 'setting_play_failure_toggle_platform' },
  { id: 'lowerQuality', nameKey: 'setting_play_failure_lower_quality' },
  { id: 'playNext', nameKey: 'setting_play_failure_play_next' },
]

/**
 * 播放失败处理链的顺序（2026-11-09 用户需求：策略顺序要能自己调）。
 *
 * 旧模型是「4 选 1」，用户只能挑一条路；实际听歌时想要的是「先换平台，不行再降音质，
 * 再不行跳下一首」这种**顺序**。所以改成有序步骤表：
 *
 *   switchSource  按当前换源方式（参与音源 / 平台优先级）换源重新取链
 *   lowerQuality  当前档位不支持时逐级降音质重取
 *   playNext      放弃这一首，直接下一首（保底动作）
 *
 * 表里步骤的先后就是执行顺序；缺省补全，`playNext` 始终保留在末尾兜底。
 */
export type FailoverStep = 'lowerQuality' | 'refreshUrl' | 'switchSource' | 'switchPlatform' | 'playNext'

export const FAILOVER_STEP_IDS: FailoverStep[] = ['lowerQuality', 'refreshUrl', 'switchSource', 'switchPlatform', 'playNext']

/**
 * 默认链：完全对齐上游（1970905901/LX-Y-Music-IOS 的 controller）的失败阶梯 ——
 *   ① 音质逐级降级重试（`getNextTryQuality`）
 *   ② 同一首歌刷新 URL 重试（上游 retryNum < 2，这里作为一步）
 *   ③ 换到别的平台（用户在本项目里额外要的能力，参与音源 / 平台优先级两张表）
 *   ④ 放弃这一首 → 下一首 + 列表画灰
 *
 * 上游把 ①②③ 写死在 controller 里；这里拆成有序步骤，顺序可由用户调整，
 * 但每一步的**动作语义与上游一致**（这是「原版能奏效、我们的不动」的关键差别）。
 */
export const DEFAULT_FAILOVER_CHAIN: FailoverStep[] = ['lowerQuality', 'refreshUrl', 'switchSource', 'switchPlatform', 'playNext']

/** 「换源」这一步用哪张顺序表排候选 */
export type ToggleOrderMode = 'source' | 'platform'

/** 步骤 → 顺序表模式 */
export const FAILOVER_STEP_ORDER_MODE: Partial<Record<FailoverStep, ToggleOrderMode>> = {
  switchSource: 'source',
  switchPlatform: 'platform',
}

/**
 * 把持久化值规整成合法顺序表：过滤未知/重复项，缺失步骤补到末尾。
 * 与 normalizeSourceOrder 同一套容错思路（新增步骤时老配置自动补位）。
 */
export const normalizeFailoverChain = (value: unknown): FailoverStep[] => {
  const result: FailoverStep[] = []
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item !== 'string') continue
      if (!FAILOVER_STEP_IDS.includes(item as FailoverStep)) continue
      if (result.includes(item as FailoverStep)) continue
      result.push(item as FailoverStep)
    }
  }
  // 只强制补「下一首」：它是保底动作，缺了会让播放器停在错误态。
  // switchSource / lowerQuality 允许用户删掉（那就是明确不要这一步）。
  if (!result.includes('playNext')) result.push('playNext')
  // 「刷新 URL」是上游失败阶梯的核心一步（retryNum < 2），老版本配置里没有这个步骤 id。
  // 只在用户确实配了别的恢复动作时补 —— 纯「直接下一首」的配置保持原样，不擅自加动作。
  if (result.some(step => step !== 'playNext') && !result.includes('refreshUrl')) {
    const lowerIdx = result.indexOf('lowerQuality')
    result.splice(lowerIdx >= 0 ? lowerIdx + 1 : 0, 0, 'refreshUrl')
  }
  return result
}

/** 当前链里是否包含「换源 / 换平台」步骤（决定取链层 allowToggleSource 与顺序表是否生效） */
export const isFailoverSwitchEnabled = (chain: FailoverStep[]): boolean =>
  chain.includes('switchSource') || chain.includes('switchPlatform')

/**
 * 链里第一个「换源类」步骤决定候选排序方式（`switchSource`=参与音源顺序，
 * `switchPlatform`=平台优先级）。取链层在真正换源前用它选表。
 */
export const getFailoverOrderMode = (chain: FailoverStep[]): ToggleOrderMode => {
  for (const step of chain) {
    const mode = FAILOVER_STEP_ORDER_MODE[step]
    if (mode) return mode
  }
  return 'source'
}

/**
 * 可选音源（平台）ID。
 *
 * `git`（Gitcode）与 `qs`（汽水）虽然已从平台入口下线，但老歌单里的歌仍能取链播放，
 * 所以仍然可以参与换源。
 */
export const PLAY_SOURCE_IDS: string[] = [
  'kw',
  'kg',
  'tx',
  'wy',
  'mg',
  'bilibili',
  'git',
  'qs',
]

export const DEFAULT_SOURCE_ORDER: string[] = [...PLAY_SOURCE_IDS]
export const DEFAULT_PLATFORM_PRIORITY: string[] = [...PLAY_SOURCE_IDS]

/** 策略是否启用「取地址失败后换源/换平台」 */
export const isToggleStrategy = (strategy: string): boolean =>
  strategy === 'toggleSource' || strategy === 'togglePlatform'

/**
 * 把持久化值规整成合法顺序表：过滤未知/重复 id，再把缺失的已知音源追加到末尾
 * （新增平台自动补位），全部非法时回退到 fallback。
 */
export const normalizeSourceOrder = (value: unknown, fallback: string[] = DEFAULT_SOURCE_ORDER): string[] => {
  const result: string[] = []
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item !== 'string') continue
      if (!PLAY_SOURCE_IDS.includes(item)) continue
      if (result.includes(item)) continue
      result.push(item)
    }
  }
  if (!result.length) return [...fallback]
  for (const id of PLAY_SOURCE_IDS) {
    if (!result.includes(id)) result.push(id)
  }
  return result
}

/** 规整「未勾选音源」集合：只保留已知 id，且去重 */
export const normalizeDisabledSources = (value: unknown): string[] => {
  const result: string[] = []
  if (!Array.isArray(value)) return result
  for (const item of value) {
    if (typeof item !== 'string') continue
    if (!PLAY_SOURCE_IDS.includes(item)) continue
    if (result.includes(item)) continue
    result.push(item)
  }
  return result
}
