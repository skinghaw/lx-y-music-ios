/**
 * 播放失败自动切换策略。
 *
 * ## 两个必须分清的概念（2026-11-18 用户纠正）
 *
 * 之前的实现把这两个概念混成了一个，导致：
 *   - 设置里出现了「自动切换音源」和「切换平台」两步，但**两步做的事完全一样**
 *     （都是拿歌名去别的平台搜同名歌），只是排序表不同；
 *   - 而用户放在「自定义源管理」里的真正的音源脚本（澜音音源、墨澜聚合音源…）
 *     从来没有被失败链考虑过 —— 音源脚本挂了只能手动去设置里换。
 *
 * 正确模型：
 *
 * | 概念 | 指什么 | 代码位置 | 换它意味着 |
 * | --- | --- | --- | --- |
 * | **平台** platform | 歌曲来自哪个音乐平台：kw / kg / tx / wy / mg / bilibili / git / qs | `musicInfo.source` | 换一首「同名歌」的另一个平台版本（需要搜索匹配） |
 * | **音源** audioSource | 用哪个脚本去取这个平台的播放地址：`user_api_xxx`（澜音、墨澜聚合…） | `common.apiSource` | 同一首歌、同一个平台，换一个实现去取链 |
 *
 * 两者正交：换平台不动 `common.apiSource`，换音源不动 `musicInfo.source`。
 *
 * 因此失败链里：
 *   - `switchSource`   = 切换音源（`common.apiSource` → 另一个 `user_api_xxx`）
 *   - `switchPlatform` = 切换平台（`musicInfo.source` → 另一个平台，搜同名歌）
 *
 * 换音源更便宜（只重新加载脚本 + 重新取链，通常 1~3 秒），换平台更贵（要搜多个平台），
 * 所以默认链把「换音源」放在「换平台」前面。
 */

export type PlayStrategy = 'playNext' | 'lowerQuality' | 'toggleSource' | 'togglePlatform'

export const PLAY_STRATEGY_OPTIONS: Array<{ id: PlayStrategy, nameKey: string }> = [
  { id: 'toggleSource', nameKey: 'setting_play_failure_toggle_source' },
  { id: 'togglePlatform', nameKey: 'setting_play_failure_toggle_platform' },
  { id: 'lowerQuality', nameKey: 'setting_play_failure_lower_quality' },
  { id: 'playNext', nameKey: 'setting_play_failure_play_next' },
]

/**
 * 播放失败处理链的步骤。
 *
 *   switchSource   切换**音源**：换另一个自定义音源脚本（user_api_xxx）重新取链
 *   switchPlatform 切换**平台**：搜同名歌的其他平台版本（musicInfo.source 变化）
 *   lowerQuality   降低音质：同一平台、同一音源，换更低的档位
 *   refreshUrl     刷新地址：同一平台、同一音源、同一档位，重新取一次（地址过期最有效）
 *   playNext       放弃这一首，直接下一首（保底动作）
 *
 * 表里步骤的先后就是执行顺序；缺省补全，`playNext` 始终保留在末尾兜底。
 */
export type FailoverStep = 'lowerQuality' | 'refreshUrl' | 'switchSource' | 'switchPlatform' | 'playNext'

export const FAILOVER_STEP_IDS: FailoverStep[] = ['lowerQuality', 'refreshUrl', 'switchSource', 'switchPlatform', 'playNext']

/**
 * 默认链：先便宜的后贵的。
 *
 *   ① 降音质        —— 同一平台同一音源，换档位，几乎零成本
 *   ② 刷新 URL      —— 同一平台同一音源，重取一次，成本也很低
 *   ③ 切换音源      —— 换另一个音源脚本（用户装了多个才有意义，没装会跳过）
 *   ④ 切换平台      —— 搜别的平台，最贵（要联网搜多个平台）
 *   ⑤ 下一首        —— 保底
 */
export const DEFAULT_FAILOVER_CHAIN: FailoverStep[] = ['lowerQuality', 'refreshUrl', 'switchSource', 'switchPlatform', 'playNext']

/**
 * 参与换平台的**平台** id。
 *
 * `git`（Gitcode）与 `qs`（汽水）虽然已从平台入口下线，但老歌单里的歌仍能取链播放，
 * 所以仍然可以参与换平台。
 */
export const PLAY_PLATFORM_IDS: string[] = [
  'kw',
  'kg',
  'tx',
  'wy',
  'mg',
  'bilibili',
  'git',
  'qs',
]

export const DEFAULT_PLATFORM_ORDER: string[] = [...PLAY_PLATFORM_IDS]

/**
 * 把持久化值规整成合法的平台顺序表：过滤未知/重复 id，再把缺失的已知平台追加到末尾
 * （新增平台自动补位），全部非法时回退到 fallback。
 */
export const normalizePlatformOrder = (value: unknown, fallback: string[] = DEFAULT_PLATFORM_ORDER): string[] => {
  const result: string[] = []
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item !== 'string') continue
      if (!PLAY_PLATFORM_IDS.includes(item)) continue
      if (result.includes(item)) continue
      result.push(item)
    }
  }
  if (!result.length) return [...fallback]
  for (const id of PLAY_PLATFORM_IDS) {
    if (!result.includes(id)) result.push(id)
  }
  return result
}

/** 规整「不参与换平台的平台」集合：只保留已知 id，且去重 */
export const normalizeDisabledPlatforms = (value: unknown): string[] => {
  const result: string[] = []
  if (!Array.isArray(value)) return result
  for (const item of value) {
    if (typeof item !== 'string') continue
    if (!PLAY_PLATFORM_IDS.includes(item)) continue
    if (result.includes(item)) continue
    result.push(item)
  }
  return result
}

/**
 * 把持久化值规整成合法步骤链：过滤未知/重复项，缺失步骤补到末尾。
 * 与 normalizePlatformOrder 同一套容错思路（新增步骤时老配置自动补位）。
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
  // 其它步骤允许用户删掉（那就是明确不要这一步）。
  if (!result.includes('playNext')) result.push('playNext')
  // 「刷新 URL」是上游失败阶梯的核心一步（retryNum < 2），老版本配置里没有这个步骤 id。
  // 只在用户确实配了别的恢复动作时补 —— 纯「直接下一首」的配置保持原样，不擅自加动作。
  if (result.some(step => step !== 'playNext') && !result.includes('refreshUrl')) {
    const lowerIdx = result.indexOf('lowerQuality')
    result.splice(lowerIdx >= 0 ? lowerIdx + 1 : 0, 0, 'refreshUrl')
  }
  return result
}

/**
 * 链里是否有「换平台」步骤。
 *
 * 取链层用它决定 `allowToggleSource`：只有用户要「换平台」时才允许
 * `getOtherSource` 去搜别的平台。换音源不需要这个权限（同平台重新取链）。
 */
export const isPlatformSwitchEnabled = (chain: FailoverStep[]): boolean =>
  chain.includes('switchPlatform')

/** 策略是否启用「取地址失败后换源/换平台」（旧 4 选 1 模型，仅兼容旧配置读取） */
export const isToggleStrategy = (strategy: string): boolean =>
  strategy === 'toggleSource' || strategy === 'togglePlatform'
