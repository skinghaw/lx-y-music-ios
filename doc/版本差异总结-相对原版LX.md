# 本版本相对原版 LX 的差异总结

> 生成：2026-11-21　最后更新：2026-11-22（补下载反馈与音质选择）
> 仓库：`skinghaw/lx-y-music-ios`（fork 自 `1970905901/LX-Y-Music-IOS`）
> 分支：`ios-new`
> 对比基线：`upstream/ios-adaptation` = `9079a8e4`（2026-11-05「全仓审计修复」）
> 数据来源：`git diff --shortstat 9079a8e4..ios-new`、`git diff --name-only`、`doc/changelog/` 全部 25 篇、`doc/LX-Y-维护手册.md`

---

## 一、总量

```
68 commits · 240 files changed · +22,688 / -1,491
```

改动集中在四处（按文件数）：

| 目录 | 改动文件数 | 说明 |
|---|---|---:|---|
| `src/screens/` | 75 | UI 层：设置页新增 6 个面板、播放页、歌单页、报告页 |
| `src/core/` | 44 | 业务核心：播放、缓存、统计、同步、初始化、下载浮层 |
| `src/utils/` | 22 | 数据层、音源 SDK、原生模块封装 |
| `ios/LxMusicMobile/` + `ios/LxMusicWidget/` | 19 | 原生：CarPlay、Widget、截长图 |
| `scripts/` | 12 | 新增契约测试（sim-*） |
| `src/components/` | 10 | 通用组件（返回按钮、分段 Tab） |
| `src/navigation/` | 4 | 两个新 overlay（下载进度 / 下载音质） |
| `src/plugins/` | 4 | 播放器插件：失败链、原生 FLAC |
| 其他（store/config/event/types/lang） | 12 | 设置键、事件、入口、词条 |

新增文件里有三类值得单独说：**原生三件套**（CarPlay / Widget / 截长图）、**12 个契约测试**、**6 个新业务模块**（`playStrategy`、`cachePolicy`、`platformMatchWriteBack`、`playStats`、`kMusicBackup`、`bplist`）。

---

## 二、功能层面的差异（按用户可感知程度排序）

### 2.1 播放失败链：从「单点兜底」变成「五步可配策略」

原版：播放失败基本只有「换源」一个动作，且音源顺序写死在 `findMusic` 内部。

本版本：

- 新增 `src/config/playStrategy.ts`，定义 **5 步失败链**（顺序即执行次序，`playNext` 恒在末尾兜底）：

  | 步骤 | 含义 | 成本 |
  |---|---|---|
  | `lowerQuality` | 同平台同音源，降档 | 近零 |
  | `refreshUrl` | 同平台同音源同档，重取一次 | 低 |
  | `switchSource` | 换**音源脚本**（`common.apiSource`） | 低（1~3s） |
  | `switchPlatform` | 换**平台**，搜同名歌（`musicInfo.source` 变化） | 高（联网搜多平台） |
  | `playNext` | 放弃本首 | — |

- **「平台」与「音源」被明确拆成两个正交概念**（2026-11-18 用户纠正）：平台 = 歌来自哪个音乐站（kw/kg/tx/wy/mg/bilibili/git/qs）；音源 = 用哪个自定义脚本取链（`user_api_xxx`）。换平台不动 `apiSource`，换音源不动 `musicInfo.source`。原版把两者混为一谈，导致两步做同一件事，而真正的自定义音源脚本从未进入失败链。
- 音源/平台顺序改由用户配置（`player.toggleSourceOrder` / `player.toggleSourceDisabled` / `player.platformPriority`），`src/core/music/toggleOrder.ts` 负责按其重排。
- 设置 UI：`PlaybackStrategy.tsx`（策略 4 选 1）、`SourceOrderEditor.tsx`（勾选 + ↑↓）。
- `src/core/player/player.ts` 的 `allowToggleSource` 由策略决定（原版恒 `true`）。

### 2.2 换源结果写回（原版只改内存）

`src/core/music/toggleWriteBack.ts` + `src/core/music/platformMatchWriteBack.ts`：换源/换平台成功后把结果写回原歌曲的 `meta.toggleMusicInfo`（不换 id、不打断播放），并同步写播放历史。原版换源结果只在当前歌单实例生效，重启即丢、下次重搜。

配套：`playUrlCache` 让「匹配到的播放地址」跨启动记住（原版每次都重搜，要等 1~2 秒）。

### 2.3 听歌报告（原版没有）

| 文件 | 职责 |
|---|---|
| `src/core/playStats.ts` | 按 `(日期/歌曲, deviceId)` 落库，跨设备取 `max` 不累加 |
| `src/core/playStatsClock.ts` | 时长计时（位置增量 × 真实经过时间交叉校验） |
| `src/core/init/player/playProgress.ts` | 进度回调里记账 |
| `src/core/sync/webdavSync.ts` | 第 4 个同步文件 `play_stats.json` |
| `src/screens/.../Stats/index.tsx` | 报告页（全部/今年/本月、日/月、歌曲榜、导出长图） |
| `ios/LxMusicMobile/Snapshot/LXSnapshotModule.m` | 原生长图截屏 |

原版完全没有统计能力。

### 2.4 桌面小组件（原版没有）

`ios/LxMusicWidget/LxMusicWidget.swift`（WidgetKit，kind `LxNowPlayingWidget`，small/medium）+ `ios/LxMusicMobile/Widget/`（RN 桥 `LXWidgetModule`、`LXWidgetCenterBridge.swift`、`LXWidgetStore`）+ `src/core/init/widget.ts`（JS 侧推送）。

数据走 App Group `UserDefaults`，封面下载到容器 `Documents/LXCovers/`。

### 2.5 CarPlay（原版没有）

`ios/LxMusicMobile/CarPlay/` 6 个文件：`LXCarPlaySceneDelegate.m`（接管 `CPInterfaceController`）、`LXCarPlayBridge.m`（队列/我喜欢/歌单/最近播放四类 `CPListTemplate`）、`LXCarPlayModule.m`（RN 桥）+ `src/core/init/carPlay.ts`。
需 entitlements `com.apple.developer.carplay-audio`。

### 2.6 缓存策略（原版无差别全缓存）

`src/core/cachePolicy.ts`：默认**不缓存播放地址与歌词**，只在拖进度条后开 8 秒窗口存一次当前地址；歌词永不落盘。换源数据（`toggleMusicInfo`）走独立存储不受影响。
另有 `src/core/cache.ts` 的容量上限（原版无上限只能手清）、预加载仅 WiFi。

### 2.7 KMusic 备份互通（原版没有）

`src/utils/kMusicBackup.ts`（576 行）+ `src/utils/bplist.ts`（自研 bplist00/XML/base64-JSON 解析器，RN 无 plist 库）。按 KMusic 2.6.0 官方备份逐字段对齐，双向导入导出。

### 2.8 评论跨平台回退

`src/screens/Comment/crossSource.ts` + `utils.ts`：原平台失败 → 按 `platformPriority` 找同曲其他平台 → 首次成功即锁定，Tab 栏显示实际平台并可手动轮换。原版网易云评论挂了就永久「加载中」。

### 2.9 视觉/交互修正

- 平台徽标 `SourceQualityBadge`：修正死键 `gitee`→`git`、移除 `xm`、新增 inline 模式；音质徽标改为显示**实际播放档位**（原版一直显示设置里锁定的档）。
- iPad 横屏：标题行同行显示徽标、补「播放列表」入口、修「从歌单移除歌曲」失效、修「从歌单移除歌曲」与横屏删歌。
- 播放行高亮统一、歌词文字颜色可调、主题歌词底色、背景高斯模糊可调。
- 竖屏歌单页顶栏位置修正。
- 启动页可在设置里自定义（推荐/歌单/搜索/我的/设置，默认推荐）。

### 2.10 启动行为

- 不再恢复「上次退出的 Tab」→ 改为读 `common.startupPage`（默认推荐页）。
- 「启动自动播放」真正生效（原版即使关掉也会自己播，根因是 2 秒静音占位轨被当成可播内容）。
- 划掉后台重开保持暂停（防御性修复，`handleRestorePlay` else 分支补 `setIsPlay(false)` + `setPause()`）。
- 推荐页磁盘缓存 `@discovery_square_cache`，冷启动秒显 + 后台静默刷新。

### 2.11 性能与流量

| 问题 | 做法 |
|---|---|
| 列表滑动掉帧 | 虚拟化/记忆化，`getList` 走内存 Map |
| 播放历史全量解析 | `utils/data.ts` 内存缓存 + 800ms 合并落盘 + `flushPlayHistoryNow()`，返回浅拷贝 |
| 每首歌都上传几 MB 歌单 | 历史变更合并到 5 分钟，统计走 `playStats` 单独 2 分钟节流 |
| WebDAV 半月 1G | 只传变化文件、分流统计文件 |
| 取链超时过长（8~10s） | `playUrlTimeout` 20→12、`failoverStepTimeout` 8→5、跨平台搜索 12→8 |
| CarPlay 快照空转导致点击延迟 | CarPlay 初始化延迟到首帧后，快照节流 |

### 2.12 下载反馈与下载音质选择（2026-11-22）

原版：点下载只有一条 2 秒 toast（「已加入下载」），进度靠 `components/DownloadBall`
（Home 内右下角圆环）——**而播放页/歌单页是原生 push 页，会把 Home 整个盖住**，
用户在这些页面点下载时圆环根本不在窗口上，感知上就是「提示几乎没有，只有完成时一个小勾」。

本版本：

| 改动 | 实现 |
|---|---|
| 全局下载进度浮层 | 新增 `navigation/components/DownloadProgress.tsx` + `core/downloadProgress.ts`，用 **RNN overlay** 呈现，任何页面可见：屏幕顶端 3pt 通栏进度条 + 右上角胶囊（图标 / 「正在下载 1/3」/ 百分比 / 速度），完成变绿显示「下载完成」后延迟收起 |
| 进度聚合规则 | 只统计「本次浮层生命周期内见过的任务」（下载列表是全量历史，不过滤会让进度一开始就是 87%）；全部结束时收敛到 100%（失败任务 percent 停在 30%~40%，不收敛会出现「勾已完成、条只走一半」）；越界 percent 做 clamp |
| 下载音质可选 | 新增设置项 `download.askQuality`（默认开）+ 弹窗 `navigation/components/DownloadQualityModal.tsx` + `core/downloadQuality.ts`；点单曲下载先弹音质选择，选完才入队 |
| 批量下载不弹窗 | `batchDownload` 不经过 `downloadMusic`，几十首不会被弹几十次，固定用 `download.quality` |
| 入口统一 | 封面长按「下载歌曲」原本固定用 `player.playQuality`，现改走 `downloadMusic`，所有下载入口行为一致 |
| 旧悬浮球下线 | `Home` 不再挂 `DownloadBall`（与新浮层重复），文件保留以便回滚 |

顺带修复一个隐藏缺陷：主题里**没有** `c-success` 这个 key，`DownloadBall` 通过
`Record<string,string>` 强转骗过了 TS，运行时拿到 `undefined` —— 它的「完成变绿」其实一直无效。
新浮层改用固定色 `#34C759`，不再依赖不存在的主题键。

### 2.13 工程能力

- **12 个契约测试**（`scripts/sim-*.js`，共 83 个用例）：失败链、地址缓存、离线播放、跨源匹配、统计同步、WebDAV 流量、启动自动播放、不可播持久化、下载反馈与音质选择等。原版无测试。
- `dependencies-patch.js` 在 postinstall 里给 RN 依赖打本地补丁。
- 壳子仓库 `skinghaw/lx-y-build` 出未签名 IPA（public 免额度 → 跑完改回 private）。

---

## 三、代码层面的差异

### 3.1 新增模块（原版不存在）

```
src/config/playStrategy.ts              播放策略 + 失败链定义（含概念说明）
src/core/cachePolicy.ts                 缓存开关 + 一次性窗口
src/core/playStats.ts                   听歌统计存储与聚合
src/core/playStatsClock.ts              时长计时
src/core/music/toggleOrder.ts           换源候选重排
src/core/music/toggleWriteBack.ts       换源结果写回
src/core/music/platformMatchWriteBack.ts 平台匹配写回
src/core/player/audioSourcePriority.ts  音源优先级
src/core/player/unplayable.ts           不可播持久化
src/core/player/timeoutExit.ts          卡死超时退出
src/core/init/carPlay.ts                CarPlay 桥
src/core/init/widget.ts                 Widget 桥
src/plugins/player/nativeFlac.ts        原生 FLAC 解码
src/core/downloadProgress.ts            全局下载进度浮层生命周期（RNN overlay）
src/core/downloadQuality.ts             下载音质弹窗入口
src/navigation/components/DownloadProgress.tsx    顶部进度条 + 胶囊
src/navigation/components/DownloadQualityModal.tsx 下载音质选择弹窗
src/screens/.../Download/IsAskQuality.tsx  「下载时选择音质」开关
src/utils/kMusicBackup.ts               KMusic 备份
src/utils/bplist.ts                     bplist 解析
src/utils/nativeModules/                13 个原生模块 TS 封装
src/components/common/PageBackButton.tsx
src/components/common/SegmentedTabs.tsx
```

### 3.2 新增设置键（`src/config/defaultSetting.ts`）

设置项从原版基数增至 **147 个**（分组：common 33 / player 49 / theme 16 / download 10 / sync 10 / list 9 / playDetail 8 / menu 6 / search 3 / artistDetail 1 / webdav 1 / version 1）。

其中本 fork 新增的关键键：

| 键 | 默认值 | 说明 |
|---|---|---|
| `player.playStrategy` | `'toggleSource'` | 4 选 1 |
| `player.failoverChain` | 5 步默认链 | 失败链顺序 |
| `player.cacheMusicUrl` | `false` | 缓存播放地址 |
| `player.cacheLyric` | `false` | 缓存歌词 |
| `player.toggleSourceOrder` / `toggleSourceDisabled` | — | 参与换源的音源 |
| `player.platformPriority` / `platformDisabled` | — | 换平台优先级 |
| `common.startupPage` | `'nav_discovery'` | 启动页 |
| `download.askQuality` | `true` | 点单曲下载时先弹音质选择（批量下载不弹） |

> 数组型设置**必须**加进 `src/config/setting.ts` 的 `DEEP_KEYS`，否则老用户升级后为 `undefined`（踩坑 #5、#70）。

### 3.3 持久化键（`src/config/constant.ts` 的 `storageDataPrefix`）

新增 `discoverySquareCache`、播放地址缓存、换源记录、不可播清单等键。全部带 `@` 前缀，与上游共用一个 AsyncStorage。

### 3.4 原生工程改动

| 项 | 内容 |
|---|---|
| pbxproj | 新增 4 组自增 ID 段（全部 `C0FFEE` 开头）：`0A00xx` CarPlay、`0B00xx` Widget、`0C00xx` Snapshot |
| 主 App | `ALWAYS_EMBED_SWIFT_STANDARD_LIBRARIES = YES` |
| entitlements | 主 App `carplay-audio`；Widget target 独立 entitlements |
| Info.plist | CarPlay 场景 role、`UIApplicationSupportsMultipleScenes = true` |
| AppDelegate.mm | CarPlay 角色 `configurationForConnectingSceneSession` 返回 nil |

---

## 四、与原版保持一致的部分（不要误改）

- 音源实现（`src/utils/musicSdk/` 119 文件 22,568 行）基本沿用上游，只做取链层防御（空 url 拦截）与若干平台字段修正。
- 播放器引擎仍基于 RN Track Player（`react-native-track-player`），未自研解码器；FLAC 走系统 `AVAudioFile` 封装。
- 歌单数据格式、WebDAV 三件套（`playlists.json` / `settings.json` / `user_apis.json`）保持上游兼容，仅新增 `play_stats.json`。
- LICENSE 仍为「仅限学习研究，禁止商用」。

---

## 五、一句话概括

> 原版是一个「能搜能播」的 RN 音乐客户端；本版本把它补成了一台「播放可靠、失败可恢复、状态可持久、跨设备可同步、能上车机能上桌面」的播放器，并为此加了 12 个契约测试（83 个用例）把行为钉住。
