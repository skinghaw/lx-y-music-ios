#import "LXWidgetModule.h"
#import "LXWidgetStore.h"
// WidgetCenter 是 WidgetKit 的 Swift 类型，ObjC 侧拿不到；由 LXWidgetCenterBridge.swift
// 包一层（生成头文件名 = PRODUCT_MODULE_NAME + -Swift.h）。
#import "LxMusicMobile-Swift.h"

/// 封面下载：放到后台队列，成功后写进当前数据容器。
/// 失败就保留上一张，不影响文字信息。
static void LXDownloadCover(NSString *urlString, NSString *seed) {
  NSURL *url = [NSURL URLWithString:urlString];
  if (url == nil) return;

  [[NSURLSession.sharedSession dataTaskWithURL:url completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
    if (error != nil || data.length < 100) return;
    if ([LXWidgetStore writeCover:data seed:seed] == nil) return;
    dispatch_async(dispatch_get_main_queue(), ^{
      [LXWidgetCenterBridge reloadAllTimelines];
    });
  }] resume];
}

@implementation LXWidgetModule

RCT_EXPORT_MODULE(LXWidget)

+ (BOOL)requiresMainQueueSetup {
  return NO;
}

/// 更新小组件显示的「正在播放」
/// info: { title, artist, isPlaying, songId, coverUrl, position, duration }
///
/// 落盘通道由 LXWidgetStore 决定（App Group 优先，其次巨魔/越狱下的 PluginKit 容器），
/// 快照统一写成 JSON，扩展读自己容器的 Documents/lx_widget_snapshot.json。
RCT_EXPORT_METHOD(updateNowPlaying:(NSDictionary *)info) {
  NSString *title = [info[@"title"] isKindOfClass:[NSString class]] ? info[@"title"] : @"";
  NSString *artist = [info[@"artist"] isKindOfClass:[NSString class]] ? info[@"artist"] : @"";
  NSString *songId = [info[@"songId"] isKindOfClass:[NSString class]] ? info[@"songId"] : @"";
  NSString *coverUrl = [info[@"coverUrl"] isKindOfClass:[NSString class]] ? info[@"coverUrl"] : @"";
  BOOL isPlaying = [info[@"isPlaying"] boolValue];
  double position = [info[@"position"] doubleValue];
  double duration = [info[@"duration"] doubleValue];

  // 只有「歌变了 / 播放状态变了」才让 WidgetKit 重新渲染。
  // 播放中的进度补推（每 20 秒一次）只更新数据，不再 reload ——
  // 否则会吃掉系统给小组件的刷新预算，反而导致它长时间不刷新。
  NSDictionary *previous = [LXWidgetStore readSnapshot];
  NSString *previousSongId = [previous[@"songId"] isKindOfClass:[NSString class]] ? previous[@"songId"] : @"";
  NSString *previousTitle = [previous[@"title"] isKindOfClass:[NSString class]] ? previous[@"title"] : @"";
  NSString *previousCoverUrl = [previous[@"coverUrl"] isKindOfClass:[NSString class]] ? previous[@"coverUrl"] : @"";
  BOOL previousPlaying = [previous[@"isPlaying"] boolValue];
  BOOL needsReload = ![songId isEqualToString:previousSongId] ||
                     ![title isEqualToString:previousTitle] ||
                     (isPlaying != previousPlaying);

  // 封面文件名提前算好写进快照：图片还没下载完，扩展也能先显示占位而不是空白
  NSString *coverName = coverUrl.length
    ? [LXWidgetStore coverFileNameForSeed:(songId.length ? songId : title)]
    : @"";

  NSDictionary *snapshot = @{
    @"title": title,
    @"artist": artist,
    @"songId": songId,
    @"isPlaying": @(isPlaying),
    @"position": @(position),
    @"duration": @(duration),
    @"updatedAt": @([[NSDate date] timeIntervalSince1970]),
    @"cover": coverName,
    @"coverUrl": coverUrl,
  };

  if (![LXWidgetStore writeSnapshot:snapshot]) {
    // 两条通道都不可写：正版签名但漏勾 App Group，或非越狱的非签名安装。
    // 不阻断播放，只打一次日志（每 20 秒的进度补推不该刷屏）。
    static BOOL loggedOnce = NO;
    if (!loggedOnce) {
      loggedOnce = YES;
      NSLog(@"[LXWidget] 无可用数据通道：App Group 与 PluginKit 容器都写不了，小组件不会更新");
    }
    return;
  }

  // 换歌才重新下载封面（同一首歌的进度更新不该重复请求网络）
  if (coverUrl.length && ![coverUrl isEqualToString:previousCoverUrl]) {
    LXDownloadCover(coverUrl, songId.length ? songId : title);
  }

  if (needsReload) {
    // 通知 WidgetKit 立即刷新（等效于 Swift 的 WidgetCenter.shared.reloadAllTimelines()）
    [LXWidgetCenterBridge reloadAllTimelines];
  }
}

/// 诊断小组件的数据通道。
///
/// 注意：`NSUserDefaults(suiteName:)` 在 App Group 无效时**不会**返回 nil，
/// 它会把值写进主 App 私有沙盒的 Preferences/group.xxx.plist，读回也是成功的。
/// 所以「写入回读成功」不能证明小组件能读到 —— 这个旧字段已废弃，
/// 现在直接看 hasSnapshot / containerPath / channel。
RCT_EXPORT_METHOD(diagnose:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  resolve([LXWidgetStore diagnose]);
}

/// 重新探测容器（重装 / 重新签名后调用）
RCT_EXPORT_METHOD(resetContainerCache) {
  [LXWidgetStore resetCache];
}

/// 手动触发一次刷新（诊断用）
RCT_EXPORT_METHOD(reloadTimelines) {
  dispatch_async(dispatch_get_main_queue(), ^{
    [LXWidgetCenterBridge reloadAllTimelines];
  });
}

@end
