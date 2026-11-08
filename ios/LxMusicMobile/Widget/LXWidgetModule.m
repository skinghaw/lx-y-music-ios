#import "LXWidgetModule.h"
// WidgetCenter 是 WidgetKit 的 Swift 类型，ObjC 侧拿不到；由 LXWidgetCenterBridge.swift
// 包一层（生成头文件名 = PRODUCT_MODULE_NAME + -Swift.h）。
#import "LxMusicMobile-Swift.h"

static NSString *const kLXWidgetAppGroupId = @"group.com.LX-YMusic.shuhao";
static NSString *const kLXWidgetKeyTitle = @"lx_now_title";
static NSString *const kLXWidgetKeyArtist = @"lx_now_artist";
static NSString *const kLXWidgetKeyPlaying = @"lx_now_is_playing";
static NSString *const kLXWidgetKeyUpdatedAt = @"lx_now_updated_at";

@implementation LXWidgetModule

RCT_EXPORT_MODULE(LXWidget)

+ (BOOL)requiresMainQueueSetup {
  return NO;
}

/// 更新小组件显示的「正在播放」
/// info: { title: string, artist: string, isPlaying: boolean }
RCT_EXPORT_METHOD(updateNowPlaying:(NSDictionary *)info) {
  NSUserDefaults *defaults = [[NSUserDefaults alloc] initWithSuiteName:kLXWidgetAppGroupId];
  if (defaults == nil) {
    // App Group 未授权（免费签名 / 缺 entitlement）：直接跳过，不影响主流程
    return;
  }

  NSString *title = [info[@"title"] isKindOfClass:[NSString class]] ? info[@"title"] : @"";
  NSString *artist = [info[@"artist"] isKindOfClass:[NSString class]] ? info[@"artist"] : @"";
  BOOL isPlaying = [info[@"isPlaying"] boolValue];

  [defaults setObject:title forKey:kLXWidgetKeyTitle];
  [defaults setObject:artist forKey:kLXWidgetKeyArtist];
  [defaults setBool:isPlaying forKey:kLXWidgetKeyPlaying];
  [defaults setDouble:[[NSDate date] timeIntervalSince1970] forKey:kLXWidgetKeyUpdatedAt];
  [defaults synchronize];

  // 通知 WidgetKit 立即刷新（等效于 Swift 的 WidgetCenter.shared.reloadAllTimelines()）
  [LXWidgetCenterBridge reloadAllTimelines];
}

@end
