#import <Foundation/Foundation.h>
#import <CarPlay/CarPlay.h>

NS_ASSUME_NONNULL_BEGIN

/// CarPlay 选中条目时发出的通知名，userInfo 里带 musicId / listId
extern NSString *const LXCarPlaySelectNotification;

/**
 * CarPlay 数据桥。
 *
 * 职责很薄，只做三件事：
 *  1. 接收 JS 推上来的「快照」（队列 / 最近播放 / 我喜欢 / 自建歌单）；
 *  2. 用快照拼 CPListTemplate，并在车机连接时刷新 root template；
 *  3. 用户点条目时发通知，由 LXCarPlayModule 转成 JS 事件。
 *
 * 为什么不直接读本地数据：落雪的歌单存在 AsyncStorage（sqlite）里，原生侧没有
 * 现成的读取通道；由 JS 推快照既能复用现有数据层，也避免两套数据源不一致。
 */
@interface LXCarPlayBridge : NSObject

+ (instancetype)shared;

/// 最近一次快照（供调试 / 重连时重建界面）
@property (nonatomic, copy, readonly, nullable) NSDictionary *snapshot;

/// 更新快照；若车机已连接会立即重建模板
- (void)updateSnapshot:(nullable NSDictionary *)snapshot;

/// 车机是否已连接
@property (nonatomic, assign, readonly) BOOL isConnected;

/// 车机连接 / 断开
- (void)attachInterfaceController:(CPInterfaceController *)controller;
- (void)detach;

@end

NS_ASSUME_NONNULL_END
