/**
 * 「用户是不是主动暂停了」的唯一真相。
 *
 * 为什么需要它：引擎进入 buffering 时 controller 会发 `app_event.pause()`（让歌词和
 * 时钟冻结），这个事件同时把 `playerState.isPlay` 置为 false —— 于是「缓冲卡住」和
 * 「用户按了暂停」在状态上**长得一模一样**。
 *
 * 失败兜底看门狗必须能区分这两者：缓冲卡住要推进失败链（换源 / 降音质 / 下一首），
 * 用户主动暂停则绝不能动。只看 `playerState.isPlay` 会让看门狗在暂停时乱跳歌，
 * 只看引擎状态又会被缓冲事件骗到（引擎卡住时可能报 paused/stopped/idle）。
 *
 * 所以这里记录的是**用户意图**：只有 `play()` / `pause()` / 切歌这类显式操作会改写它，
 * 引擎事件一律不写。看门狗每轮读一次。
 */
let userPaused = false

export const markUserPaused = (value: boolean) => {
  userPaused = value
}

export const isUserPaused = () => userPaused
