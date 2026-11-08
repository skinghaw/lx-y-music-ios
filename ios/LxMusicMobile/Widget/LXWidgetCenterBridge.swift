import Foundation

#if canImport(WidgetKit)
import WidgetKit
#endif

/// WidgetCenter 的 Swift 侧桥。
///
/// 背景：`WidgetCenter` 是 WidgetKit 的 **Swift 类型**，Objective-C 里拿不到
/// （`#import <WidgetKit/WidgetKit.h>` 能编过，但 `WidgetCenter` 是未声明标识符，
/// 实测报 `use of undeclared identifier 'WidgetCenter'`）。
/// 所以由这个 Swift 文件把「刷新时间线」包成一个 ObjC 可见的类方法，
/// 供 LXWidgetModule.m 调用。
@objc(LXWidgetCenterBridge)
public final class LXWidgetCenterBridge: NSObject {

  @objc public static func reloadAllTimelines() {
    if #available(iOS 14.0, *) {
      WidgetCenter.shared.reloadAllTimelines()
    }
  }

  @objc public static func reloadTimelines(kind: String) {
    if #available(iOS 14.0, *) {
      WidgetCenter.shared.reloadTimelines(ofKind: kind)
    }
  }
}
