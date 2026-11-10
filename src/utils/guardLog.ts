/**
 * 播放兜底链的诊断日志。
 *
 * 这些日志是排查「卡在缓冲 / 策略不生效」最直接的证据（真机上连 Console 或
 * Xcode 的设备日志，按 `###LXPlayerGuard###` 过滤就能看到完整决策过程）。
 *
 * 但 Release 下每条 console.log 都会写进系统日志，正常播放每首歌也会留下
 * 1～2 条，把真正有用的系统日志淹掉。所以统一收口到「设置 → 日志」的开关：
 *   - 调试构建（__DEV__）始终输出；
 *   - Release 只在用户打开「启用日志」后输出。
 */
export const guardLog = (...args: any[]) => {
  if (!__DEV__ && !global.lx.isEnableLog) return
  console.log('###LXPlayerGuard###', ...args)
}
