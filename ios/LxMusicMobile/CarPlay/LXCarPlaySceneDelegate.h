#import <UIKit/UIKit.h>
#import <CarPlay/CarPlay.h>

NS_ASSUME_NONNULL_BEGIN

/**
 * CarPlay 场景代理。
 *
 * Info.plist 的 UIApplicationSceneManifest 里登记了
 * CPTemplateApplicationSceneSessionRoleApplication → 本类，
 * 车机连上时系统会在这里把 CPInterfaceController 交给我们。
 *
 * 保持实现极薄：模板构建全部在 LXCarPlayBridge 里，这里只负责连接 / 断开，
 * 这样即使车机反复插拔也不会留下第二份界面状态。
 */
@interface LXCarPlaySceneDelegate : UIResponder <CPTemplateApplicationSceneDelegate>
@end

NS_ASSUME_NONNULL_END
