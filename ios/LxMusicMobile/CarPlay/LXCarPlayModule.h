#import <React/RCTEventEmitter.h>
#import <React/RCTBridgeModule.h>

NS_ASSUME_NONNULL_BEGIN

/**
 * CarPlay 的 RN 桥。
 *
 * JS → 原生：updateSnapshot: 推一份界面快照（队列 / 最近播放 / 我喜欢 / 歌单）。
 * 原生 → JS：LXCarPlaySelect 事件（用户在车机上点了某首歌）。
 *
 * 之所以由 JS 推快照而不是原生直接读库：歌单存在 AsyncStorage（sqlite）里，
 * 原生侧没有读取通道；推快照能保证车机与手机看到的是同一份数据。
 */
@interface LXCarPlayModule : RCTEventEmitter <RCTBridgeModule>
@end

NS_ASSUME_NONNULL_END
