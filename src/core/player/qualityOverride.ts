import settingState from '@/store/setting/state'

/**
 * 单曲音质覆盖（播放页点音质徽标切换）。
 *
 * 背景（2026-11-09 用户需求）：设置里的「优先播放的音质」是**全局**的 ——
 * 在播放页把这首歌切到无损，等于把之后所有歌都改成无损。用户要的是
 * 「点一下只改这一首」，全局策略保持不动。
 *
 * 所以这里存一份「歌曲 id → 音质」的内存覆盖表：
 *   - 取链时（core/player/player.ts 的 getMusicPlayUrl）优先读它，
 *     其次是设置里的全局音质；
 *   - 只存在内存里：重启后回到全局设置，避免用户忘了自己给某首歌设过什么；
 *   - 条数上限 300，超过整表清空（与 lastTryQualityMap 同一策略，
 *     防止长歌单听一整天把内存吃满）。
 *
 * 注意：这是**播放**音质，与下载音质（download.quality）无关。
 */
const overrides = new Map<string, LX.Quality>()
const MAX_OVERRIDES = 300

export const setQualityOverride = (musicId: string | null | undefined, quality: LX.Quality | null) => {
  if (!musicId) return
  if (!quality) {
    overrides.delete(musicId)
    return
  }
  if (overrides.size > MAX_OVERRIDES) overrides.clear()
  overrides.set(musicId, quality)
}

export const getQualityOverride = (musicId?: string | null): LX.Quality | null => {
  if (!musicId) return null
  return overrides.get(musicId) ?? null
}

export const clearQualityOverride = (musicId?: string | null) => {
  if (!musicId) return
  overrides.delete(musicId)
}

/**
 * 这首歌本次应当请求的音质：单曲覆盖 > 全局设置。
 * 取链层用它代替直接读 `player.playQuality`，否则播放页的单曲切换在下一次
 * 刷新 URL（换源、看门狗重取）时会被全局值覆盖回去。
 */
export const getTargetPlayQuality = (musicId?: string | null): LX.Quality =>
  getQualityOverride(musicId) ?? (settingState.setting['player.playQuality'] as LX.Quality)
