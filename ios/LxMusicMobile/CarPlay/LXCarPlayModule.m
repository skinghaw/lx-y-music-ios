#import "LXCarPlayModule.h"
#import "LXCarPlayBridge.h"

@implementation LXCarPlayModule {
  BOOL _hasListeners;
  id _selectObserver;
}

RCT_EXPORT_MODULE(LXCarPlay)

+ (BOOL)requiresMainQueueSetup {
  return NO;
}

- (NSArray<NSString *> *)supportedEvents {
  return @[@"LXCarPlaySelect"];
}

- (void)startObserving {
  _hasListeners = YES;
  __weak typeof(self) weakSelf = self;
  _selectObserver = [[NSNotificationCenter defaultCenter]
    addObserverForName:LXCarPlaySelectNotification
                object:nil
                 queue:[NSOperationQueue mainQueue]
            usingBlock:^(NSNotification *note) {
    __strong typeof(weakSelf) strongSelf = weakSelf;
    if (strongSelf == nil || !strongSelf->_hasListeners) return;
    [strongSelf sendEventWithName:@"LXCarPlaySelect" body:note.userInfo ?: @{}];
  }];
}

- (void)stopObserving {
  _hasListeners = NO;
  if (_selectObserver != nil) {
    [[NSNotificationCenter defaultCenter] removeObserver:_selectObserver];
    _selectObserver = nil;
  }
}

/// 更新车机界面数据（JS → 原生）
RCT_EXPORT_METHOD(updateSnapshot:(NSDictionary *)snapshot) {
  dispatch_async(dispatch_get_main_queue(), ^{
    [[LXCarPlayBridge shared] updateSnapshot:snapshot];
  });
}

/// 车机是否已连接（JS 侧据此决定要不要定时推送快照）
RCT_EXPORT_METHOD(isConnected:(RCTPromiseResolveBlock)resolve
                      reject:(RCTPromiseRejectBlock)reject) {
  dispatch_async(dispatch_get_main_queue(), ^{
    resolve(@([[LXCarPlayBridge shared] isConnected]));
  });
}

@end
