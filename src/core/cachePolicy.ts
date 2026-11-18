/**
 * 缓存策略。
 *
 * 用户诉求（个人构建）：
 *   - 平时**不缓存**音频播放地址，避免成千上万条 URL 挤占存储；
 *   - **歌词永不缓存**（每次播放现取）；
 *   - 只有「拖动进度条」这种会触发重新取链的操作，把这一次的地址存下来，
 *     免得来回拖时反复请求。
 *
 * 注意：这里控制的只是「URL / 歌词」这两类缓存，跟「换平台结果」无关 ——
 * 换平台成功写的是歌单里 `meta.toggleMusicInfo`（见 core/music/platformMatchWriteBack.ts），
 * 那是用户真正在意、不能被挤占的数据。
 *
 * 单独成一个模块（不 import 任何 store）是为了让 utils/data.ts 能安全引用，
 * 不会和 settings 形成循环依赖。
 */

let cacheMusicUrlEnabled = true
let cacheLyricEnabled = false
/** 拖进度条后的一段「允许缓存一次」窗口 */
let seekCacheWindowUntil = 0

/** 从设置里同步策略（启动 + 设置变更时调用） */
export const applyCachePolicy = (setting: Partial<LX.AppSetting>) => {
  if (setting['player.cacheMusicUrl'] != null) {
    cacheMusicUrlEnabled = !!setting['player.cacheMusicUrl']
  }
  if (setting['player.cacheLyric'] != null) {
    cacheLyricEnabled = !!setting['player.cacheLyric']
  }
}

/** 用户拖动进度条 → 打开一次性缓存窗口 */
export const openSeekCacheWindow = (durationMs = 8000) => {
  seekCacheWindowUntil = Date.now() + durationMs
}

/** 是否允许写入音频地址缓存（拖进度条时为一次性放行） */
export const shouldCacheMusicUrl = (): boolean => {
  if (cacheMusicUrlEnabled) return true
  if (Date.now() <= seekCacheWindowUntil) {
    seekCacheWindowUntil = 0
    return true
  }
  return false
}

/** 是否允许写入歌词缓存 */
export const shouldCacheLyric = (): boolean => cacheLyricEnabled
