#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/**
 * 小组件快照的落盘通道。
 *
 * 为什么需要两条通道：
 *   ① App Group（group.com.LX-YMusic.shuhao）——正版/付费签名可用，需要
 *      com.apple.security.application-groups 真的签进**主 App 与扩展两边**，
 *      且 group 已在开发者账号注册。未签名包（巨魔）、免费签名都拿不到。
 *   ② Widget 扩展的 PluginKit 容器——/var/mobile/Containers/Data/PluginKitPlugin/<uuid>/。
 *      主 App 在越狱 / 巨魔环境带 platform-application 授权，可以无视沙盒直接写
 *      扩展自己的 Documents。扩展读自己容器是沙盒内行为，永远有权限。
 *
 * 因此「主 App 写 PluginKit 容器 → 扩展读自己容器」这条路不需要任何 entitlement，
 * 是未签名环境唯一可靠的通道。
 */
@interface LXWidgetStore : NSObject

@property (class, nonatomic, readonly) NSString *appGroupId;
@property (class, nonatomic, readonly) NSString *widgetBundleId;
@property (class, nonatomic, readonly) NSString *snapshotFileName;

/// 当前实际使用的写入通道：@"appgroup" / @"pluginkit" / @"none"
@property (class, nonatomic, readonly) NSString *activeChannel;

/// 写入快照（JSON）。无可用容器时返回 NO。
+ (BOOL)writeSnapshot:(NSDictionary *)snapshot;

/// 读取当前通道下的快照（诊断用）
+ (nullable NSDictionary *)readSnapshot;

/// 写入封面图，返回文件名；失败返回 nil
+ (nullable NSString *)writeCover:(NSData *)data seed:(NSString *)seed;

/// 用歌曲信息生成稳定的封面文件名（不落盘，仅算名字）
+ (NSString *)coverFileNameForSeed:(NSString *)seed;

/// 诊断信息（每次调用都重新检测，不走缓存）
+ (NSDictionary *)diagnose;

/// 清掉容器探测缓存（重装 / 重新签名后调用）
+ (void)resetCache;

@end

NS_ASSUME_NONNULL_END
