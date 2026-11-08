import { addListenedSeconds } from '@/core/playStats'

/**
 * 后台播放时长「墙钟记账」。
 *
 * 为什么要有这个模块：锁屏/后台听歌的时长必须继续统计，但 JS 原来只有一条路——
 * `BackgroundTimer.setInterval(3000)` 每 3 秒唤醒一次 JS 线程、跨桥取一次播放位置、
 * 再跑一遍统计逻辑。整夜锁屏放着，就是「每 3 秒一次 JS 唤醒」，纯耗电。
 *
 * 现在的做法是不再按秒取位置，而是**只看墙钟**：
 *   - 进后台（且正在播）→ 记一个锚点 `anchorAt = Date.now()`；
 *   - 暂停 / 切歌 / 回前台 / 低频兜底落盘 → 用 `Date.now() - anchorAt` 结算，
 *     一次性把这段时间加进统计，然后重新锚定。
 *
 * 正确性依据：
 *   - 后台期间不会 seek（锁屏不能拖进度条），播放器要么在播要么暂停；
 *   - 暂停、切歌、拔出耳机都会让 JS 收到事件（RNTP 的 pause / play 事件在后台
 *     照样送达），结算一定发生在「状态真的要变」之前；
 *   - 即便某次事件丢了，`BackgroundTimer` 还留着一条 **3 分钟** 一次的兜底，
 *     误差上限从 3 秒放大到 3 分钟，但只影响「进程被系统杀掉时的那一段」，
 *     不会影响累计结果——下一次结算仍然按真实墙钟算。
 *
 * 结论：统计精度不变，后台 JS 唤醒次数从「每 3 秒一次」降到「每 3 分钟一次」，
 * 约 60 倍。
 */
let anchorAt = 0

/** 进入后台且正在播放时调用（重复调用无副作用） */
export const startBackgroundAccrual = () => {
  if (anchorAt > 0) return
  anchorAt = Date.now()
}

/**
 * 结算后台时长。
 * @param keepAnchor true = 保留记账继续跑（低频兜底落盘用）；false = 结束本轮记账
 * @returns 本次结算的秒数（未在记账时返回 0）
 */
export const commitBackgroundAccrual = (keepAnchor = true): number => {
  if (anchorAt <= 0) return 0
  const now = Date.now()
  const seconds = (now - anchorAt) / 1000
  anchorAt = keepAnchor ? now : 0
  if (seconds <= 0) return 0
  addListenedSeconds(seconds)
  return seconds
}

/** 暂停 / 切歌 / 回前台：结算并结束本轮记账 */
export const stopBackgroundAccrual = (): number => commitBackgroundAccrual(false)

export const isBackgroundAccrualRunning = () => anchorAt > 0
