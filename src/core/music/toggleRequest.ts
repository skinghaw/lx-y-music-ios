/**
 * 「这一次取链，不要用当前源，直接换到别的平台」的一次性标记。
 *
 * 为什么需要它：
 * `core/player/player.ts` 的取链入口会先试 `meta.toggleMusicInfo`（已经换过的那个源），
 * 且对那条路传 `allowToggleSource: false` —— 设计意图是「换过一次就别再乱跳」。
 * 但播放失败兜底要的恰恰相反：**当前源放不出来时必须真的换掉**。
 *
 * 之前「换源 / 换平台」两步只是重新调了一次 setMusicUrl，结果又走进
 * 「toggleMusicInfo + 禁换源」分支，拿回同一个放不出声的 URL —— 表现就是
 * 「一直缓冲、策略一步都没生效、更别说跳下一首」。用户实测反馈的正是这个。
 *
 * 这里只放一个「哪首歌要强制换源」的一次性标记：controller 在推进失败链时打标记，
 * 取链层读到就跳过本源、直接走换源分支，成功/失败后清掉。
 * 单通道播放，所以不需要队列；带 id 是为了避免切歌后旧标记误伤新歌。
 */
let pendingKey: string | null = null

/** 标记：这首歌下一次取链必须换到别的平台 */
export const markForceToggle = (musicId: string) => {
  pendingKey = musicId
}

/** 这首歌是否被要求强制换源（不清除标记） */
export const isForceToggle = (musicId: string) => pendingKey != null && pendingKey === musicId

/** 清除标记（取链结束、切歌、用户手动操作时都要调） */
export const clearForceToggle = () => {
  pendingKey = null
}
