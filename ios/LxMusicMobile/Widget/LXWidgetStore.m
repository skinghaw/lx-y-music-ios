#import "LXWidgetStore.h"

static NSString *const kLXAppGroupId = @"group.com.LX-YMusic.shuhao";
static NSString *const kLXWidgetBundleId = @"com.LX-YMusic.shuhao.widget";
static NSString *const kLXSnapshotFileName = @"lx_widget_snapshot.json";
static NSString *const kLXCoverDirName = @"LXCovers";

/// 容器探测结果缓存。updateNowPlaying 每 20 秒会调一次，
/// 每次都遍历 PluginKitPlugin 目录没必要，进程内缓存一份即可。
static NSURL *gActiveContainer = nil;
static BOOL gResolved = NO;

@implementation LXWidgetStore

+ (NSString *)appGroupId { return kLXAppGroupId; }
+ (NSString *)widgetBundleId { return kLXWidgetBundleId; }
+ (NSString *)snapshotFileName { return kLXSnapshotFileName; }

#pragma mark - 容器定位

/// ① App Group 容器。返回 nil = 签名里没有这条 entitlement（未签名 / 免费签名 / 未注册 group）
+ (nullable NSURL *)appGroupContainer {
  return [NSFileManager.defaultManager containerURLForSecurityApplicationGroupIdentifier:kLXAppGroupId];
}

/**
 * ② Widget 扩展的 PluginKit 容器。
 *
 * 系统为每个 appex 建的容器，路径里的 uuid 每台设备不同，靠
 * Documents 上一级的 .com.apple.mobile_container_manager.metadata.plist
 * 里的 MCMMetadataIdentifier 匹配 bundle id 才能定位。
 *
 * 越狱 / 巨魔环境主 App 有 platform-application 授权 → 能遍历、能写；
 * 正版沙盒下 contentsOfDirectoryAtPath 会被拒 → 返回 nil，自动退回 App Group。
 */
+ (nullable NSURL *)pluginKitContainer {
  NSFileManager *fm = NSFileManager.defaultManager;
  NSArray<NSString *> *roots = @[
    @"/var/mobile/Containers/Data/PluginKitPlugin",
    @"/private/var/mobile/Containers/Data/PluginKitPlugin",
  ];

  for (NSString *root in roots) {
    NSError *listError = nil;
    NSArray<NSString *> *names = [fm contentsOfDirectoryAtPath:root error:&listError];
    if (names == nil || listError != nil) continue;

    for (NSString *name in names) {
      NSString *dir = [root stringByAppendingPathComponent:name];
      NSDictionary *meta = [NSDictionary dictionaryWithContentsOfFile:
        [dir stringByAppendingPathComponent:@".com.apple.mobile_container_manager.metadata.plist"]];
      if (![meta isKindOfClass:[NSDictionary class]]) continue;
      NSString *identifier = meta[@"MCMMetadataIdentifier"];
      if (![identifier isKindOfClass:[NSString class]]) continue;
      if (![identifier isEqualToString:kLXWidgetBundleId]) continue;

      // 能读到 metadata 不代表能写（个别越狱环境只放开读），实测一次
      NSString *docs = [dir stringByAppendingPathComponent:@"Documents"];
      [fm createDirectoryAtPath:docs withIntermediateDirectories:YES attributes:nil error:nil];
      NSString *probe = [docs stringByAppendingPathComponent:@".lx_write_probe"];
      if ([@"ok" writeToFile:probe atomically:YES encoding:NSUTF8StringEncoding error:nil]) {
        [fm removeItemAtPath:probe error:nil];
        return [NSURL fileURLWithPath:dir isDirectory:YES];
      }
    }
  }
  return nil;
}

+ (nullable NSURL *)activeContainer {
  if (!gResolved) {
    gResolved = YES;
    gActiveContainer = [self appGroupContainer] ?: [self pluginKitContainer];
  }
  return gActiveContainer;
}

+ (NSString *)activeChannel {
  if ([self appGroupContainer] != nil) return @"appgroup";
  if ([self pluginKitContainer] != nil) return @"pluginkit";
  return @"none";
}

+ (void)resetCache {
  gResolved = NO;
  gActiveContainer = nil;
}

#pragma mark - 快照读写

+ (nullable NSURL *)documentsDirectory {
  NSURL *container = [self activeContainer];
  if (container == nil) return nil;
  NSURL *docs = [container URLByAppendingPathComponent:@"Documents" isDirectory:YES];
  [NSFileManager.defaultManager createDirectoryAtURL:docs withIntermediateDirectories:YES attributes:nil error:nil];
  return docs;
}

+ (BOOL)writeSnapshot:(NSDictionary *)snapshot {
  NSURL *docs = [self documentsDirectory];
  if (docs == nil) return NO;
  NSData *data = [NSJSONSerialization dataWithJSONObject:snapshot options:0 error:nil];
  if (data == nil) return NO;
  return [data writeToURL:[docs URLByAppendingPathComponent:kLXSnapshotFileName] atomically:YES];
}

+ (nullable NSDictionary *)readSnapshot {
  NSURL *docs = [self documentsDirectory];
  if (docs == nil) return nil;
  NSData *data = [NSData dataWithContentsOfURL:[docs URLByAppendingPathComponent:kLXSnapshotFileName]];
  if (data == nil) return nil;
  id obj = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  return [obj isKindOfClass:[NSDictionary class]] ? obj : nil;
}

+ (NSString *)coverFileNameForSeed:(NSString *)seed {
  NSUInteger hash = [seed hash];
  return [NSString stringWithFormat:@"cover_%lx.jpg", (unsigned long)hash];
}

+ (nullable NSString *)writeCover:(NSData *)data seed:(NSString *)seed {
  NSURL *docs = [self documentsDirectory];
  if (docs == nil || data.length == 0) return nil;
  NSURL *dir = [docs URLByAppendingPathComponent:kLXCoverDirName isDirectory:YES];
  [NSFileManager.defaultManager createDirectoryAtURL:dir withIntermediateDirectories:YES attributes:nil error:nil];
  NSString *fileName = [self coverFileNameForSeed:seed];
  if (![data writeToURL:[dir URLByAppendingPathComponent:fileName] atomically:YES]) return nil;
  return fileName;
}

#pragma mark - 环境探测

/// 越狱 / 巨魔的常见特征路径。仅用于诊断页提示，不参与任何权限判断。
+ (BOOL)isJailbreakEnvironment {
  NSArray<NSString *> *paths = @[
    @"/var/jb",
    @"/Applications/TrollStore.app",
    @"/var/mobile/Library/TrollStore",
    @"/var/containers/Bundle/tweaksupport",
    @"/Library/MobileSubstrate",
    @"/usr/lib/libsubstrate.dylib",
    @"/usr/sbin/frida-server",
  ];
  for (NSString *path in paths) {
    if ([NSFileManager.defaultManager fileExistsAtPath:path]) return YES;
  }
  return NO;
}

+ (NSDictionary *)diagnose {
  NSMutableDictionary *result = [NSMutableDictionary dictionary];
  result[@"appGroupId"] = kLXAppGroupId;
  result[@"widgetBundleId"] = kLXWidgetBundleId;

  NSURL *appGroup = [self appGroupContainer];
  NSURL *pluginKit = [self pluginKitContainer];

  result[@"hasAppGroupContainer"] = @(appGroup != nil);
  result[@"appGroupPath"] = appGroup.path ?: @"";
  result[@"hasPluginKitContainer"] = @(pluginKit != nil);
  result[@"pluginKitPath"] = pluginKit.path ?: @"";
  result[@"channel"] = appGroup != nil ? @"appgroup" : (pluginKit != nil ? @"pluginkit" : @"none");

  NSURL *active = appGroup ?: pluginKit;
  result[@"containerPath"] = active.path ?: @"";

  BOOL writable = NO;
  NSString *probePath = @"";
  if (active != nil) {
    NSURL *docs = [active URLByAppendingPathComponent:@"Documents" isDirectory:YES];
    [NSFileManager.defaultManager createDirectoryAtURL:docs withIntermediateDirectories:YES attributes:nil error:nil];
    NSURL *probe = [docs URLByAppendingPathComponent:@"lx_probe.txt"];
    probePath = probe.path ?: @"";
    writable = [@"ok" writeToURL:probe atomically:YES encoding:NSUTF8StringEncoding error:nil];
  }
  result[@"containerWritable"] = @(writable);
  result[@"probePath"] = probePath;

  // 快照文件：这是小组件真正读的东西，比「UserDefaults 回读成功」可信
  NSDictionary *snapshot = [self readSnapshot];
  result[@"hasSnapshot"] = @(snapshot != nil);
  result[@"snapshot"] = snapshot ?: @{};
  result[@"snapshotPath"] = active != nil
    ? [[active URLByAppendingPathComponent:@"Documents" isDirectory:YES]
        URLByAppendingPathComponent:kLXSnapshotFileName].path ?: @""
    : @"";

  result[@"jailbreak"] = @([self isJailbreakEnvironment]);
  // 能读到 PluginKit 容器说明沙盒已被突破（越狱 / 巨魔）
  result[@"sandboxBroken"] = @(pluginKit != nil);

  return result;
}

@end
