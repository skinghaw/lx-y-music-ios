#import "LXCarPlayBridge.h"

NSString *const LXCarPlaySelectNotification = @"LXCarPlaySelectNotification";

static const NSInteger kMaxSectionItems = 80;

@interface LXCarPlayBridge ()
@property (nonatomic, weak, nullable) CPInterfaceController *interfaceController;
@property (nonatomic, copy, nullable) NSDictionary *snapshot;
@end

@implementation LXCarPlayBridge

+ (instancetype)shared {
  static LXCarPlayBridge *instance = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    instance = [[LXCarPlayBridge alloc] init];
  });
  return instance;
}

- (BOOL)isConnected {
  return self.interfaceController != nil;
}

- (void)attachInterfaceController:(CPInterfaceController *)controller {
  self.interfaceController = controller;
  [self reloadRootTemplateAnimated:YES];
}

- (void)detach {
  self.interfaceController = nil;
}

- (void)updateSnapshot:(NSDictionary *)snapshot {
  self.snapshot = snapshot;
  [self reloadRootTemplateAnimated:NO];
}

#pragma mark - 模板构建

/// 把一段 JSON 数组转成 CPListSection（空段直接丢弃，车机不允许空 section）
- (nullable CPListSection *)sectionFromDictionary:(NSDictionary *)dict {
  NSArray *items = dict[@"items"];
  if (![items isKindOfClass:[NSArray class]] || items.count == 0) return nil;

  NSInteger limit = MIN(items.count, kMaxSectionItems);
  NSMutableArray<CPListItem *> *listItems = [NSMutableArray arrayWithCapacity:limit];
  for (NSInteger i = 0; i < limit; i++) {
    NSDictionary *raw = items[i];
    if (![raw isKindOfClass:[NSDictionary class]]) continue;

    NSString *title = [raw[@"title"] isKindOfClass:[NSString class]] ? raw[@"title"] : @"";
    NSString *subtitle = [raw[@"subtitle"] isKindOfClass:[NSString class]] ? raw[@"subtitle"] : nil;
    CPListItem *item = [[CPListItem alloc] initWithText:title detailText:subtitle];
    item.accessoryType = CPListItemAccessoryTypeNone;

    NSString *musicId = [raw[@"id"] isKindOfClass:[NSString class]] ? raw[@"id"] : nil;
    NSString *listId = [raw[@"listId"] isKindOfClass:[NSString class]] ? raw[@"listId"] : nil;
    if (musicId.length > 0) {
      __weak typeof(self) weakSelf = self;
      item.handler = ^(id<CPSelectableListItem> selectableItem, dispatch_block_t completionBlock) {
        // 注意：ObjC 里不能给 self 赋值，这里必须用 strongSelf（曾写成 self 会直接编译失败）
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (strongSelf == nil) {
          if (completionBlock) completionBlock();
          return;
        }
        [[NSNotificationCenter defaultCenter] postNotificationName:LXCarPlaySelectNotification
                                                            object:nil
                                                          userInfo:@{
                                                            @"id": musicId,
                                                            @"listId": listId ?: @"",
                                                          }];
        if (completionBlock) completionBlock();
      };
    }
    [listItems addObject:item];
  }
  if (listItems.count == 0) return nil;

  NSString *header = [dict[@"title"] isKindOfClass:[NSString class]] ? dict[@"title"] : nil;
  return [[CPListSection alloc] initWithItems:listItems header:header sectionIndexTitle:nil];
}

- (void)reloadRootTemplateAnimated:(BOOL)animated {
  CPInterfaceController *controller = self.interfaceController;
  if (controller == nil) return;

  NSMutableArray<CPListSection *> *sections = [NSMutableArray array];
  NSArray *rawSections = self.snapshot[@"sections"];
  if ([rawSections isKindOfClass:[NSArray class]]) {
    for (NSDictionary *dict in rawSections) {
      if (![dict isKindOfClass:[NSDictionary class]]) continue;
      CPListSection *section = [self sectionFromDictionary:dict];
      if (section != nil) [sections addObject:section];
    }
  }

  NSString *title = [self.snapshot[@"title"] isKindOfClass:[NSString class]]
    ? self.snapshot[@"title"]
    : @"LX Music";

  if (sections.count == 0) {
    // 车机上不允许空模板：没有任何数据时给一条提示，避免 root template 报错
    CPListItem *empty = [[CPListItem alloc] initWithText:@"暂无播放内容"
                                             detailText:@"请在手机上添加歌曲后再试"];
    CPListSection *section = [[CPListSection alloc] initWithItems:@[empty] header:nil sectionIndexTitle:nil];
    sections = [NSMutableArray arrayWithObject:section];
  }

  CPListTemplate *root = [[CPListTemplate alloc] initWithTitle:title sections:sections];
  root.showsTabBadge = NO;

  [controller setRootTemplate:root animated:animated completion:nil];
}

@end
