# 2026-11-08 — 本 fork 首轮功能扩展（模板填写示例）

> 本文件同时是「改动记录模板」的填写示例，后续每轮照此格式新建。

## 0. 基本信息

| 项 | 值 |
|---|---|
| 日期 | 2026-11-08 |
| 分支 | `ios-new` |
| 起点 commit | `9079a8e`（upstream/ios-adaptation） |
| 终点 commit | `ce4b859` |
| 上游基线 | `upstream/ios-adaptation @ 9079a8e` |
| 出包 run id | `42453081713`（最后一版） |
| 产物 | `LX-Y Music-v202611080609-ios-unsigned.ipa` |
| 是否真机验证 | 部分（用户已验：听歌报告入口、缓存开关、Tab 栏、液态玻璃） |

---

## 1. 本轮要解决的问题

用户反馈按轮次累积：

1. 播放页要能看出平台和音质
2. 播放失败要能自动换源 / 换平台，且顺序可控（换序按钮要真的生效）
3. 要有听歌报告
4. KMusic 备份要能双向互导（含听歌数据）
5. 平台徽标里的 `gitee` 键无效
6. iPad 横屏徽标要同行
7. 想要桌面小组件
8. 想要 CarPlay
9. 平时不要缓存歌曲和歌词，只有拖进度条才缓存；换平台的数据不能被挤占

子项验收：

- [x] 换序按钮点击立即生效
- [x] 策略 4 选 1 可保存、失败链按策略执行
- [x] 听歌报告有数据
- [x] KMusic 导出结构对齐官方
- [x] 小组件内置（真机数据待签名确认）
- [x] CarPlay 内置（待车机验证）
- [x] 缓存默认关闭

---

## 2. 根因分析

| 问题 | 根因 | 定位方式 |
|---|---|---|
| 换序按钮没反应 | 只写 setting，靠 `useSettingValue` 回读驱动 UI；数组型设置回读不触发 | 读 `SourceOrderEditor.tsx` + `store/setting/hook.ts` |
| 自动换源关不掉 | 上游 `player.ts` 里 `allowToggleSource` 恒 `true` | `grep -rn allowToggleSource src` |
| 换源顺序不听话 | 候选顺序写死在 `findMusic` 内部 | 读 `core/music/utils.ts` 的 `getOnlineOtherSourceMusicUrl` |
| 点「听歌报告」进错页 | `Setting/Main.tsx` 的 switch 漏 `case 'stats'`，掉到 default | 逐行读 switch |
| 听歌统计永远 0 | `initPlayStats` 排在 `initPlayer` 之后且 `void` 不等待，首曲被 `initialized` 守卫丢弃 | 读 `core/init/index.ts` 的顺序 |
| 后台听歌不涨时长 | 原来 `delta >= 2s` 直接丢弃，后台回调间隔变慢全丢 | 读 `playProgress.ts` 的 `handleProgress` |
| KMusic 导不进 | 4 处字段类型错：`favoriteDate` 用 Unix 数字、缺 `createdAt`/`schemaVersion`、`rawJson` 含对象、plist 键该是 Data 写成 dict | **用用户的官方备份逐字段对照** |
| 导入 KMusic 备份没反应 | `.json` 被系统标成通用类型，UTI 过滤后选不到；且导入侧没解 Data 层 | 读 `AppDelegate.mm` 的 UTI 映射 + `kMusicBackup.ts` |
| 小组件永远「暂无播放」 | 代码早已正确，卡在 App Group 未签进证书 | 加诊断页实测容器可访问性 |

---

## 3. 改动清单

### 3.1 新增文件（JS / TS）

| 路径 | 行数 | 职责 |
|---|---|---|
| `src/config/playStrategy.ts` | 86 | 策略枚举 + 默认音源/平台顺序 |
| `src/core/music/toggleOrder.ts` | 47 | 换源候选按用户顺序重排 |
| `src/core/music/toggleWriteBack.ts` | 89 | 换源结果写回 `meta.toggleMusicInfo` + 播放历史 |
| `src/core/playStats.ts` | 390 | 听歌统计存储 / 聚合 / 跨设备合并 |
| `src/core/cachePolicy.ts` | 49 | 缓存开关 + 拖进度条的一次性窗口 |
| `src/utils/bplist.ts` | 312 | 二进制 plist 解析（bplist00 / XML / base64-JSON） |
| `src/utils/kMusicBackup.ts` | 576 | KMusic 双向互导 |
| `src/core/init/carPlay.ts` | 174 | 推快照 + 处理车机点歌 |
| `src/core/init/widget.ts` | 74 | 推小组件快照（换歌立即、播放中 20s 补进度） |
| `src/utils/nativeModules/carPlay.ts` | 50 | CarPlay JS 桥 |
| `src/utils/nativeModules/widget.ts` | 81 | 小组件 JS 桥 + 诊断类型 |
| `src/utils/nativeModules/snapshot.ts` | 28 | 长图截屏 JS 桥 |
| `src/screens/.../Player/PlaybackStrategy.tsx` | 54 | 策略 4 选 1 |
| `src/screens/.../Player/SourceOrderEditor.tsx` | 210 | 参与音源 + 平台优先级换序 |
| `src/screens/.../Player/CachePolicy.tsx` | 49 | 缓存两个开关 |
| `src/screens/.../Stats/index.tsx` | 284 | 听歌报告页 |
| `src/screens/.../Backup/KMusicBackup.tsx` | 101 | KMusic 导入导出 UI |
| `src/screens/.../Device/index.tsx` | 150 | 车机与小组件说明 + 数据通道诊断 |

### 3.2 新增文件（原生）

| 路径 | 职责 |
|---|---|
| `ios/LxMusicWidget/LxMusicWidget.swift`（217） | WidgetKit 扩展，kind `LxNowPlayingWidget`，small/medium |
| `ios/LxMusicWidget/Info.plist`、`.entitlements` | 扩展点 + App Group |
| `ios/LxMusicMobile/Widget/LXWidgetModule.{h,m}`（184） | 写 App Group、下封面、诊断 |
| `ios/LxMusicMobile/Widget/LXWidgetCenterBridge.swift`（28） | `WidgetCenter.reloadAllTimelines` 的 ObjC 桥 |
| `ios/LxMusicMobile/CarPlay/LXCarPlayBridge.{h,m}`（119） | CPListTemplate 四类列表 |
| `ios/LxMusicMobile/CarPlay/LXCarPlaySceneDelegate.{h,m}` | 车机场景 delegate |
| `ios/LxMusicMobile/CarPlay/LXCarPlayModule.{h,m}`（56） | RN 桥 + 选中事件 |
| `ios/LxMusicMobile/Snapshot/LXSnapshotModule.{h,m}`（126） | 原生长图截屏 |

### 3.3 修改文件（关键点）

| 路径 | 改动点 | 风险 |
|---|---|---|
| `src/core/player/player.ts` | `allowToggleSource` 改由策略决定；换源成功写回 | 中 |
| `src/plugins/player/controller.ts` | 失败链按策略分支 | 中 |
| `src/core/music/utils.ts` | 候选消费走 `toggleOrder` | 低 |
| `src/config/defaultSetting.ts` | 6 个新设置键 | 低 |
| `src/config/setting.ts` | `DEEP_KEYS` 加 3 个数组键 | 低 |
| `src/core/init/index.ts` | `initPlayStats` 前置 + await；新增 CarPlay / Widget / 缓存策略初始化 | **高** |
| `src/core/init/player/playProgress.ts` | 统计调用 + seek 开缓存窗口 | 中 |
| `src/core/sync/webdavSync.ts` | 第四个同步文件 `play_stats.json` | 中 |
| `src/utils/data.ts` | `saveMusicUrl` / `saveLyric` 前置开关 | 低 |
| `src/screens/Home/Views/Setting/Main.tsx` | 补 `case 'stats'` / `device` | 低 |
| `src/screens/SettingDetail/index.tsx` | 平板侧同步注册 | 低 |
| `src/screens/PlayDetail/components/SourceQualityBadge.tsx` | `gitee`→`git`、去 `xm`、`inline` 模式 | 低 |
| `src/screens/PlayDetail/Horizontal/components/Header.tsx` | 标题行同行徽标 | 低 |
| `src/lang/zh-cn.json` | +55 键（定点替换，未整体重写） | 中 |
| `.github/workflows/ios-ipa.yml` | 移除全局 `PRODUCT_BUNDLE_IDENTIFIER` 覆盖 | **高** |

### 3.4 原生工程改动

| 项 | 内容 |
|---|---|
| `project.pbxproj` | 3 组 `C0FFEE` ID 段：`0A`(CarPlay) / `0B`(Widget target) / `0C`(Snapshot)；新增 `Embed Foundation Extensions` 阶段、`WidgetKit.framework` 链接、`ALWAYS_EMBED_SWIFT_STANDARD_LIBRARIES`、两个 target 的 `CODE_SIGN_ENTITLEMENTS` |
| `Info.plist` | 加 `CPTemplateApplicationSceneSessionRoleApplication`；`UIApplicationSupportsMultipleScenes` → `true` |
| `AppDelegate.mm` | CarPlay 角色返回 `nil`；UTI 映射加 `public.text` / `public.data` 兜底 |
| `entitlements` | 主 App 加 `carplay-audio` + App Group；扩展只有 App Group |
| 是否需要 `pod install` | **否**（未新增 Pod） |

### 3.5 新增设置键

| 键 | 默认值 | 加入 `DEEP_KEYS` |
|---|---|---|
| `player.playStrategy` | `'toggleSource'` | 否（标量） |
| `player.cacheMusicUrl` | `false` | 否 |
| `player.cacheLyric` | `false` | 否 |
| `player.toggleSourceOrder` | `DEFAULT_SOURCE_ORDER` | **是** |
| `player.toggleSourceDisabled` | `[]` | **是** |
| `player.platformPriority` | `DEFAULT_PLATFORM_PRIORITY` | **是** |

---

## 4. 与上游的冲突风险

| 文件 | 上游是否可能改动 | 合并策略 |
|---|---|---|
| `project.pbxproj` | 是（新增 target 时） | 保留双方，我们的 `C0FFEE` 段不能丢 |
| `defaultSetting.ts` | 是 | 取并集 |
| `setting.ts` 的 `DEEP_KEYS` | 是 | 取并集 |
| `core/init/index.ts` | 是 | 保留顺序：`initPlayStats` 在 `initPlayer` 前并 await |
| `core/player/player.ts` | 可能 | 必须保持「策略决定 allowToggleSource」 |
| `plugins/player/controller.ts` | 可能 | 保留策略分支 |
| `lang/zh-cn.json` | **是，且危险** | 只用 Edit 定点替换，禁止脚本重写（会合并重复 key、丢掉作者化名） |
| `Info.plist` / `AppDelegate.mm` | 可能 | 保留 CarPlay 场景与返回 nil 的逻辑 |
| `workflows/ios-ipa.yml` | 可能 | **不要重新加回全局 `PRODUCT_BUNDLE_IDENTIFIER`** |

---

## 5. 验证

### 5.1 本地门禁

| 命令 | 结果 |
|---|---|
| `tsc --noEmit` | 通过 |
| `eslint --fix` | 通过 |
| `check-i18n-keys.js` | 通过 |
| `run-sim-all.js` | 通过（71 项） |

### 5.2 产物自检

- `APP id=com.LX-YMusic.shuhao`、`WIDGET id=com.LX-YMusic.shuhao.widget`（不同）
- `UIDeviceFamily = [1,2]`
- `PlugIns/LxMusicWidget.appex` 存在，扩展点 `com.apple.widgetkit-extension`
- Info.plist 含 `CPTemplateApplicationSceneSessionRoleApplication`
- `main.jsbundle` 含 `schemaVersion` / `kmusic_recent_played` / `lx_now_cover` 等关键字

### 5.3 真机步骤（用户已执行部分）

| # | 操作 | 预期 | 实际 |
|---|---|---|---|
| 1 | 设置 → 听歌报告 | 有数字，播放后增长 | 通过（首版入口 bug 已修） |
| 2 | 导入 KMusic 官方备份 | 报「最近播放 N 条」+ 报告数字变化 | 首版失败 → 已按官方字段对齐，待复测 |
| 3 | 导出 KMusic 格式给 KMusic 导入 | 能被 KMusic 接受 | 首版被拒 → 已修 4 处类型，待复测 |
| 4 | 桌面小组件 | 显示封面/歌名/进度 | 首版无数据 → 病因定位为 App Group 签名，已加诊断 |
| 5 | 车机 | 出现四类列表 | 待验证 |
| 6 | 缓存开关 | 默认关，拖进度条后缓存一次 | 待验证 |

---

## 6. 本轮新增的坑（已并入维护手册第 8 节）

| 症状 | 根因 | 修法 |
|---|---|---|
| ObjC 编译失败（块内 self 赋值） | `__strong typeof(weakSelf) self = weakSelf;` | 改 `strongSelf` |
| `use of undeclared identifier 'WidgetCenter'` | Swift 类型 ObjC 不可见 | 加 Swift 桥 |
| `unknown type name 'SecTaskRef'` | 该 API 只在 macOS | 改为实测容器可写性 |
| `'tint' is only available in iOS 15.0` | 扩展部署目标 14.0 | Capsule 自绘 |
| 装包失败 / appex 与主 App 同 id | 命令行 `PRODUCT_BUNDLE_IDENTIFIER` 覆盖所有 target | 从 workflow 移除 |
| KMusic 拒收 | 4 处字段类型错 | 按官方备份逐字段对齐 |

---

## 7. 遗留问题

| 项 | 为什么没做 | 下一步 |
|---|---|---|
| KMusic 双向互导真机闭环 | 需在 KMusic 里实测 | 用户复测，失败则按其报错继续对齐 |
| 小组件真机数据 | 卡在证书 App Group 授权 | 用带 App Group 的证书重签，先看诊断页 |
| CarPlay 二级页 | 时间不够，先做平铺四类 | 后续加 `CPNowPlayingTemplate` + 歌单详情 |

---

## 8. 一句话总结

```
在保留上游 ios-adaptation 新 UI 的前提下，补齐了「可控的自动换源、听歌报告、KMusic 双向互导、桌面小组件、CarPlay」五块能力，并把缓存改成「默认不写、拖进度条才写一次」。
```
