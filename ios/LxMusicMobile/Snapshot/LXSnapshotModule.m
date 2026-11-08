#import "LXSnapshotModule.h"
#import <UIKit/UIKit.h>
#import <React/RCTUtils.h>

/// 单张图片的最大高度（pt）。再高就降采样，避免 PNG 过大导致分享/预览卡死。
static CGFloat const kMaxImageHeight = 4096;

@implementation LXSnapshotModule

RCT_EXPORT_MODULE(LXSnapshot)

+ (BOOL)requiresMainQueueSetup { return NO; }

- (dispatch_queue_t)methodQueue { return dispatch_get_main_queue(); }

#pragma mark - helpers

/// 递归找「面积最大的 UIScrollView」：页面里通常只有一个纵向滚动容器，
/// 取面积最大的那个可以避开横向的小滚动条（标签栏之类）。
static UIScrollView *LXFindScrollView(UIView *view, UIScrollView *best) {
  if ([view isKindOfClass:[UIScrollView class]]) {
    UIScrollView *sv = (UIScrollView *)view;
    CGFloat area = sv.bounds.size.width * sv.contentSize.height;
    CGFloat bestArea = best ? best.bounds.size.width * best.contentSize.height : 0;
    if (!best || area > bestArea) best = sv;
  }
  for (UIView *child in view.subviews) {
    best = LXFindScrollView(child, best);
  }
  return best;
}

static UIWindow *LXKeyWindow(void) {
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
    if (![scene isKindOfClass:[UIWindowScene class]]) continue;
    UIWindowScene *windowScene = (UIWindowScene *)scene;
    for (UIWindow *window in windowScene.windows) {
      if (window.isKeyWindow && window.rootViewController.view) return window;
    }
  }
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
    if (![scene isKindOfClass:[UIWindowScene class]]) continue;
    for (UIWindow *window in ((UIWindowScene *)scene).windows) {
      if (window.rootViewController.view) return window;
    }
  }
  return nil;
}

/// 渲染滚动视图的**全部内容**（而不是只截可见部分）。
/// 做法：临时去掉裁剪、把 layer.bounds 撑到内容尺寸，renderInContext 后还原。
/// RN 的视图基本都由 CALayer 承载，这条路径对文本/卡片/图片都有效。
static UIImage *LXRenderLongImage(UIScrollView *scrollView) {
  CGSize contentSize = scrollView.contentSize;
  if (contentSize.height <= 0 || contentSize.width <= 0) return nil;

  CGFloat scale = MIN(UIScreen.mainScreen.scale, MAX(1.0, kMaxImageHeight / contentSize.height));
  UIGraphicsImageRendererFormat *format = [UIGraphicsImageRendererFormat defaultFormat];
  format.scale = scale;
  format.opaque = NO;

  CGRect savedFrame = scrollView.frame;
  CGRect savedBounds = scrollView.layer.bounds;
  CGPoint savedOffset = scrollView.contentOffset;
  BOOL savedMasks = scrollView.layer.masksToBounds;

  scrollView.layer.masksToBounds = NO;
  scrollView.contentOffset = CGPointZero;
  scrollView.layer.bounds = CGRectMake(0, 0, contentSize.width, contentSize.height);

  UIGraphicsImageRenderer *renderer = [[UIGraphicsImageRenderer alloc] initWithSize:contentSize format:format];
  UIImage *image = [renderer imageWithActions:^(UIGraphicsImageRendererContext *ctx) {
    [scrollView.layer renderInContext:ctx.CGContext];
  }];

  scrollView.layer.bounds = savedBounds;
  scrollView.contentOffset = savedOffset;
  scrollView.layer.masksToBounds = savedMasks;
  scrollView.frame = savedFrame;

  return image;
}

#pragma mark - exported

/// capture(fileName) → 返回临时目录里的绝对路径
RCT_EXPORT_METHOD(capture:(NSString *)fileName
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  UIWindow *window = LXKeyWindow();
  UIView *root = window.rootViewController.view;
  if (!root) {
    reject(@"snapshot_failed", @"找不到当前窗口", nil);
    return;
  }

  UIImage *image = nil;
  UIScrollView *scrollView = LXFindScrollView(root, nil);
  if (scrollView && scrollView.contentSize.height > scrollView.bounds.size.height + 2) {
    image = LXRenderLongImage(scrollView);
  }
  if (!image) {
    // 兜底：截可见区域（比「导不出来」好）
    UIGraphicsImageRenderer *renderer = [[UIGraphicsImageRenderer alloc] initWithSize:root.bounds.size];
    image = [renderer imageWithActions:^(UIGraphicsImageRendererContext *ctx) {
      [root drawViewHierarchyInRect:root.bounds afterScreenUpdates:YES];
    }];
  }
  if (!image) {
    reject(@"snapshot_failed", @"渲染失败", nil);
    return;
  }

  NSString *safeName = fileName.length ? fileName : @"lx-snapshot.png";
  if (![safeName hasSuffix:@".png"]) safeName = [safeName stringByAppendingString:@".png"];
  NSString *path = [NSTemporaryDirectory() stringByAppendingPathComponent:safeName];
  NSData *data = UIImagePNGRepresentation(image);
  if (!data || ![data writeToFile:path atomically:YES]) {
    reject(@"snapshot_failed", @"写入文件失败", nil);
    return;
  }
  resolve(path);
}

@end
