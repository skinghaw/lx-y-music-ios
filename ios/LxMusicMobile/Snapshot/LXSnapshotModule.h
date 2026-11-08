#import <React/RCTBridgeModule.h>

/// 把当前页面（含超出屏幕的滚动内容）渲染成一张 PNG，用于「听歌报告导出长图」。
/// 不引入第三方依赖（react-native-view-shot 需要额外 pod），只用 UIKit。
@interface LXSnapshotModule : NSObject <RCTBridgeModule>
@end
