#import "LXCarPlaySceneDelegate.h"
#import "LXCarPlayBridge.h"

@implementation LXCarPlaySceneDelegate

- (void)templateApplicationScene:(CPTemplateApplicationScene *)templateApplicationScene
    didConnectInterfaceController:(CPInterfaceController *)interfaceController {
  NSLog(@"###LXCarPlay### 车机已连接");
  [[LXCarPlayBridge shared] attachInterfaceController:interfaceController];
}

- (void)templateApplicationScene:(CPTemplateApplicationScene *)templateApplicationScene
    didDisconnectInterfaceController:(CPInterfaceController *)interfaceController {
  NSLog(@"###LXCarPlay### 车机已断开");
  [[LXCarPlayBridge shared] detach];
}

@end
