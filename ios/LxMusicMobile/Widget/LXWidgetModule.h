#import <React/RCTBridgeModule.h>

NS_ASSUME_NONNULL_BEGIN

/**
 * 桌面小组件的数据桥。
 *
 * JS 在播放状态变化时把「当前歌曲」写进 App Group 的 NSUserDefaults，
 * 然后通知 WidgetKit 刷新时间线。小组件（ios/LxMusicWidget）只读这份数据，
 * 不参与播放逻辑，因此主 App 不运行时也能显示上一首的状态。
 *
 * 前提：App Group（group.com.LX-YMusic.shuhao）需要付费开发者账号或越狱环境注入；
 * 免费 Personal Team 签名时 setObject 会静默失败，小组件显示默认文案。
 */
@interface LXWidgetModule : NSObject <RCTBridgeModule>
@end

NS_ASSUME_NONNULL_END
