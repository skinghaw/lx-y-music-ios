#import "LXWidgetModule.h"
// WidgetCenter 是 WidgetKit 的 Swift 类型，ObjC 侧拿不到；由 LXWidgetCenterBridge.swift
// 包一层（生成头文件名 = PRODUCT_MODULE_NAME + -Swift.h）。
#import "LxMusicMobile-Swift.h"

static NSString *const kLXWidgetAppGroupId = @"group.com.LX-YMusic.shuhao";
static NSString *const kLXWidgetKeyTitle = @"lx_now_title";
static NSString *const kLXWidgetKeyArtist = @"lx_now_artist";
static NSString *const kLXWidgetKeyPlaying = @"lx_now_is_playing";
static NSString *const kLXWidgetKeyUpdatedAt = @"lx_now_updated_at";
static NSString *const kLXWidgetKeyPosition = @"lx_now_position";
static NSString *const kLXWidgetKeyDuration = @"lx_now_duration";
static NSString *const kLXWidgetKeyCover = @"lx_now_cover";
static NSString *const kLXWidgetKeyCoverUrl = @"lx_now_cover_url";
static NSString *const kLXWidgetKeySongId = @"lx_now_song_id";

/// 封面缓存在 App Group 容器的 Documents/LXCovers/ 下
static NSString *const kLXCoverDirName = @"LXCovers";

/// 用歌曲 id 生成稳定的文件名（避免 URL / 歌名里的非法字符）
static NSString *LXCoverFileName(NSString *seed) {
  NSUInteger hash = [seed hash];
  return [NSString stringWithFormat:@"cover_%lx.jpg", (unsigned long)hash];
}

static NSURL *LXCoverDirectory(void) {
  NSURL *container = [NSFileManager.defaultManager containerURLForSecurityApplicationGroupIdentifier:kLXWidgetAppGroupId];
  if (!container) return nil;
  NSURL *dir = [container URLByAppendingPathComponent:@"Documents" isDirectory:YES];
  dir = [dir URLByAppendingPathComponent:kLXCoverDirName isDirectory:YES];
  [NSFileManager.defaultManager createDirectoryAtURL:dir withIntermediateDirectories:YES attributes:nil error:nil];
  return dir;
}

/// 封面下载：放到后台队列，成功后写文件 + 通知小组件刷新。
/// 失败就保留上一张，不影响文字信息。
static void LXDownloadCover(NSString *urlString, NSString *seed) {
  NSURL *url = [NSURL URLWithString:urlString];
  if (!url) return;
  NSURL *dir = LXCoverDirectory();
  if (!dir) return;
  NSString *fileName = LXCoverFileName(seed.length ? seed : urlString);
  NSURL *fileUrl = [dir URLByAppendingPathComponent:fileName];

  [[NSURLSession.sharedSession dataTaskWithURL:url completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
    if (error || data.length < 100) return;
    if (![data writeToURL:fileUrl atomically:YES]) return;
    NSUserDefaults *defaults = [[NSUserDefaults alloc] initWithSuiteName:kLXWidgetAppGroupId];
    [defaults setObject:fileName forKey:kLXWidgetKeyCover];
    [defaults synchronize];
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
RCT_EXPORT_METHOD(updateNowPlaying:(NSDictionary *)info) {
  NSUserDefaults *defaults = [[NSUserDefaults alloc] initWithSuiteName:kLXWidgetAppGroupId];
  if (defaults == nil) {
    // App Group 未授权（免费签名 / 缺 entitlement）：直接跳过，不影响主流程
    return;
  }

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
  NSString *previousSongId = [defaults stringForKey:kLXWidgetKeySongId] ?: @"";
  NSString *previousTitle = [defaults stringForKey:kLXWidgetKeyTitle] ?: @"";
  BOOL previousPlaying = [defaults boolForKey:kLXWidgetKeyPlaying];
  BOOL needsReload = ![songId isEqualToString:previousSongId] ||
                     ![title isEqualToString:previousTitle] ||
                     (isPlaying != previousPlaying);

  [defaults setObject:title forKey:kLXWidgetKeyTitle];
  [defaults setObject:artist forKey:kLXWidgetKeyArtist];
  [defaults setObject:songId forKey:kLXWidgetKeySongId];
  [defaults setBool:isPlaying forKey:kLXWidgetKeyPlaying];
  [defaults setDouble:position forKey:kLXWidgetKeyPosition];
  [defaults setDouble:duration forKey:kLXWidgetKeyDuration];
  [defaults setDouble:[[NSDate date] timeIntervalSince1970] forKey:kLXWidgetKeyUpdatedAt];

  // 换歌才重新下载封面（同一首歌的进度更新不该重复请求网络）
  NSString *cachedCoverUrl = [defaults stringForKey:kLXWidgetKeyCoverUrl];
  if (coverUrl.length) {
    if (![coverUrl isEqualToString:cachedCoverUrl ?: @""]) {
      [defaults setObject:coverUrl forKey:kLXWidgetKeyCoverUrl];
      LXDownloadCover(coverUrl, songId.length ? songId : title);
    }
  } else {
    [defaults removeObjectForKey:kLXWidgetKeyCoverUrl];
    [defaults removeObjectForKey:kLXWidgetKeyCover];
  }
  [defaults synchronize];

  if (needsReload) {
    // 通知 WidgetKit 立即刷新（等效于 Swift 的 WidgetCenter.shared.reloadAllTimelines()）
    [LXWidgetCenterBridge reloadAllTimelines];
  }
}

/// 诊断小组件的数据通道。
///
/// 「JS 桥存在」不等于「数据能到小组件」：App Group 需要**签名里带上**
/// com.apple.security.application-groups（免费证书 / 只签主 App 没签扩展都会断）。
/// 这里把每一步都摊开，方便一眼看出是签名问题还是逻辑问题。
RCT_EXPORT_METHOD(diagnose:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  NSMutableDictionary *result = [NSMutableDictionary dictionary];
  result[@"appGroupId"] = kLXWidgetAppGroupId;

  // ① 共享容器是否可访问
  // 注：读签名里的 application-groups 授权要用 SecTaskCopyValueForEntitlement，
  // 那是 macOS API，iOS SDK 里没有（编译直接报 unknown type name 'SecTaskRef'），
  // 所以改成「直接测结果」：容器能不能拿到、文件能不能写进去。
  // 容器为 nil = 签名没带 App Group，写什么都白费。
  NSURL *container = [NSFileManager.defaultManager containerURLForSecurityApplicationGroupIdentifier:kLXWidgetAppGroupId];
  result[@"hasContainer"] = @(container != nil);
  result[@"containerPath"] = container.path ?: @"";

  // ② 容器内写文件（小组件读封面走的就是这条通道）
  NSString *probePath = @"";
  BOOL containerWritable = NO;
  if (container != nil) {
    NSURL *docs = [container URLByAppendingPathComponent:@"Documents" isDirectory:YES];
    [NSFileManager.defaultManager createDirectoryAtURL:docs withIntermediateDirectories:YES attributes:nil error:nil];
    NSURL *probe = [docs URLByAppendingPathComponent:@"lx_probe.txt"];
    probePath = probe.path ?: @"";
    containerWritable = [@"ok" writeToURL:probe atomically:YES encoding:NSUTF8StringEncoding error:nil];
  }
  result[@"containerWritable"] = @(containerWritable);
  result[@"probePath"] = probePath;

  // ③ 写入 / 回读
  NSUserDefaults *defaults = [[NSUserDefaults alloc] initWithSuiteName:kLXWidgetAppGroupId];
  result[@"hasDefaults"] = @(defaults != nil);
  NSString *token = [NSString stringWithFormat:@"%.0f", [[NSDate date] timeIntervalSince1970] * 1000];
  [defaults setObject:token forKey:@"lx_diag_token"];
  [defaults synchronize];
  result[@"writeOk"] = @([token isEqualToString:[defaults stringForKey:@"lx_diag_token"] ?: @""]);

  // ④ 当前快照内容
  result[@"title"] = [defaults stringForKey:kLXWidgetKeyTitle] ?: @"";
  result[@"artist"] = [defaults stringForKey:kLXWidgetKeyArtist] ?: @"";
  result[@"songId"] = [defaults stringForKey:kLXWidgetKeySongId] ?: @"";
  result[@"isPlaying"] = @([defaults boolForKey:kLXWidgetKeyPlaying]);
  result[@"position"] = @([defaults doubleForKey:kLXWidgetKeyPosition]);
  result[@"duration"] = @([defaults doubleForKey:kLXWidgetKeyDuration]);
  result[@"updatedAt"] = @([defaults doubleForKey:kLXWidgetKeyUpdatedAt]);
  NSString *coverFile = [defaults stringForKey:kLXWidgetKeyCover] ?: @"";
  result[@"coverFile"] = coverFile;
  NSURL *coverDir = LXCoverDirectory();
  result[@"coverExists"] = @(coverDir != nil && coverFile.length > 0 &&
    [NSFileManager.defaultManager fileExistsAtPath:[coverDir URLByAppendingPathComponent:coverFile].path]);

  resolve(result);
}

/// 手动触发一次刷新（诊断用）
RCT_EXPORT_METHOD(reloadTimelines) {
  dispatch_async(dispatch_get_main_queue(), ^{
    [LXWidgetCenterBridge reloadAllTimelines];
  });
}

@end
