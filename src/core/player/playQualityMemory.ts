/**
 * 「这首歌上一次实际播出来的音质」记忆表（仅内存）。
 *
 * 动机（2026-11-11 用户反馈）：
 *   设置里锁定某个音质后，播放页的音质徽标**总是显示锁定那一档**，
 *   看不到这次实际匹配到的是什么档位（平台没这个档位时接口会悄悄降级）。
 *
 * 原因有两层：
 *   ① 徽标的取值顺序是「单曲覆盖 > 当前流音质 > 按设置算出来的档位」，单曲覆盖
 *      与流音质都可能缺失（切歌瞬间、或这首歌刚进来还没取到链），一旦缺失就
 *      退回「按设置算」——那正好就是锁定值，看起来像没同步；
 *   ② 同一个歌手/歌单来回切歌时，上一首的档位带着旧 musicId，对新歌无效。
 *
 * 这里按 musicId 记住「上次真实取到的档位」，切歌后立刻就有真值可显示；
 * 只有从未播放过的歌才退回「按设置算」。上层（徽标 / 音质面板）优先读它。
 */
const known = new Map<string, LX.Quality>()
const MAX_KNOWN = 500

export const rememberPlayedQuality = (
  musicId: string | null | undefined,
  quality: LX.Quality | null | undefined,
) => {
  if (!musicId || !quality) return
  if (known.get(musicId) === quality) return
  if (known.size >= MAX_KNOWN) known.clear()
  known.set(musicId, quality)
}

export const getPlayedQuality = (musicId?: string | null): LX.Quality | null => {
  if (!musicId) return null
  return known.get(musicId) ?? null
}

export const clearPlayedQuality = (musicId?: string | null) => {
  if (!musicId) return
  known.delete(musicId)
}
