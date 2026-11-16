# 2026-11-16（五）WebDAV 流量优化 / 歌曲缓存上限 / 预加载仅 WiFi

## 一、WebDAV 同步：半个月 1G 上传流量

### 流量花在哪（逐处核对）

| 浪费点 | 原来 | 量级 |
| --- | --- | --- |
| ① 落雪格式快照 | `uploadLxBackupSnapshot()` **每次同步都无条件上传**一份全量 `lx_datas_v2.lxmc`（gzip 后几百 KB ~ 几 MB），哪怕歌单一个字都没改 | 最大头 |
| ② 每次都下载全文 | `triggerWebDAVSync` 一进来就 `downloadFile(playlists.json)`，只为看一眼内容里的 `lastModified` | 歌单大时每次几 MB 下行 |
| ③ 每次都全量上传 | `uploadLists` 每次 PUT 整份歌单，只改一首歌也重传全部 | 中 |
| ④ 防抖太短 | `markListsChanged` 3 秒防抖 —— 拖拽排序/批量删歌会连续触发多次 | 放大 ①②③ |
| ⑤ 统计文件 | `syncPlayStats` 只要走到上传分支就 PUT，不看内容是否变化 | 小 |

半个月 1G ≈ 每天 67MB，与「每次改歌单传 2~5MB × 一天几十次」完全对得上。

### 改法

1. **内容指纹去重**（`uploadIfChanged`）：上传前算 FNV-1a 指纹，与「上次成功上传的指纹」一致就跳过 PUT。
   文件里带 `lastModified` 的（会每次都变），指纹只算 `data` 部分，否则去重等于没做。
   状态存 `@webdav_sync_state_v1`；丢了只会退化成「多传一次」，不影响正确性。
2. **PROPFIND 前置**：`getStat(playlists.json)` 拿 `size + mtime` 当远端指纹（几百字节）。
   - 指纹没变 + 本地无改动 → **不下载、不上传**（原来这里会下载全文 + 传快照）
   - 指纹没变 + 本地有改动 → **直接上传，不下载全文**
   - 指纹变了 → 才下载全文并合并（原有逻辑）
3. **落雪快照 24 小时一次**：`LX_SNAPSHOT_MIN_INTERVAL`，手动同步强制刷新（`force`）。
   需要「立刻把最新数据导到电脑版」时点一次手动同步即可。
4. **歌单改动防抖 3s → 15s**：批量操作合并成一次。
5. **统计文件也走去重**：内容没变不再 PUT。

### 顺带修的判断缺陷

`hasRemoteUpdate` 原来是 `remoteTimestamp > localTimestamp`（比内容里的时间戳）。
另一台设备时钟偏慢时会出现「远端明明变了、本地却认为自己是新的」→ 直接覆盖云端。
现在能走到合并分支就说明「远端指纹变了」，一律按远端更新处理。

### 兼容性

- 文件格式完全不变（`version` / `lastModified` / `data` 结构照旧），其他端照常读；
- 首次同步弹窗（`lastSyncTimeLists === 0`）、冲突确认、合并、手动上传/下载全部保留；
- 手动操作一律 `force`，不会再被去重拦掉。

## 二、歌曲缓存上限自动清理

### 为什么之前没有

`player.cacheLimit` 管的是**应用缓存**（封面 / 云盘缓存 / 临时文件），原生 `enforceCacheLimit`
明确**跳过** TrackPlayer 音频目录（怕误删正在播放的流）。所以音频缓存一直没有上限，
只能手动「清空歌曲缓存」。

### 现在

- 原生新增 `CacheModule.enforceAudioCacheLimit(limitBytes)`：
  只清 `LXAudioCacheDirectories()`（`TrackPlayer` / `audio` / `music_cache`），
  按 `mtime` 最旧优先删除，直到总大小 ≤ 上限；
  **跳过最近 10 分钟修改过的文件**（AVPlayer 已持有句柄，删了会中断当前播放）。
- 设置项 `player.audioCacheLimit`（MB，0 = 不限制，**默认 2048**）。
- 触发：冷启动 + 每次起播，内部 10 分钟节流（`core/player/audioCacheLimit.ts`）。
  放在起播路径而不是定时器：只有真的在听歌缓存才会涨，不播就不该唤醒 JS。
- 「设置 → 清理缓存」新增「歌曲缓存上限」选项组，改完立刻收敛一次。

与应用缓存上限互不影响，两套口径各清各的。

## 三、预加载下一首「仅 WiFi」

- 设置项 `player.audioPreloadWifiOnly`，**默认开**。
- 两条预加载链路（起播即预取 / 播到剩 20 秒预取）统一走
  `core/player/preloadGuard.ts` 的 `canPreloadNext()`，避免各写一套开关判断。
- 网络类型由原生 `CacheModule.getNetworkType` 提供：`getifaddrs` 读接口表
  （iOS 上 `en0` = WiFi，`pdp_ip*` = 蜂窝）。**没有引入 NetInfo 依赖**。
- 判断不出（`unknown`）按「不是 WiFi」处理 —— 宁可不预加载，也不偷跑流量。
- 设置页里「仅 WiFi」只在「启用音频预加载」打开时显示。

## 四、QingMusic 更新日志（v1.3.1 ~ v1.4.1）复盘

仓库仍只有 `README.md` / `LICENSE` / `logo.png` / `music.json` 四个文件，41 次提交几乎都是
README 更新，没有源码；10 个 release 的更新说明是目前唯一可参考的信息。

| 对方功能 | 我们的现状 | 判断 |
| --- | --- | --- |
| 下一曲预加载（仅 WiFi） | **本轮已做** | ✓ |
| 边听边缓存（上限 + 自动清理） | **本轮已做**（音频缓存上限） | ✓ |
| 播放器页屏幕常亮（默认开） | 只有歌词页常亮，封面页会息屏 | 值得做，加开关避免耗电 |
| 歌词延迟校准 | 无手动偏移 | 值得做，工作量中等 |
| 搜索联想词 | 无 | 可做，需各平台热词接口 |
| 综合搜索速度 / 自定义每线路页数 | 有并发上限，没有「每线路页数」设置 | 可做，收益一般 |
| 下载排队 / 断点续传 / 下载记录筛选 | iOS 无下载队列管理 | 工作量大，暂不做 |
| 自动备份歌单数据 | 有 WebDAV + 本地导入导出，没有「自动快照到本地」 | 可做，但 WebDAV 快照 24h 已经覆盖主要场景 |
| 随机播放老是重复 | 有 `playedList` 过滤，未发现必现重复 | 需真机复现再动 |
| 打开播放列表自动定位正在播放 | 已有 | — |
| 播放失败不自动下一曲 / 获取链接失败卡住 | 已做可配置失败链 + 灰标 | — |
| 重启恢复上次播放记录（含时长） | 已有 | — |
| 桌面歌词 / MV / 账号云端 / 音源脚本导入 | 系统限制或架构级改动 | 不做 |

下一轮建议顺序：**播放器页屏幕常亮 → 歌词延迟校准 → 搜索「播放全部」→ 随机播放重复排查**。

## 五、验证

- `npx tsc --noEmit`：通过
- `npm run lint`（`eslint .`）：0 error
- `node scripts/check-i18n-keys.js`：3/3
- `node scripts/run-sim-all.js`：**81/81**
  - 新增 `sim-webdav-traffic`（1 组结构不变量 + 9 行为模型 + 5 反例）
  - 新增 `sim-audio-cache-and-network`（1 组结构不变量 + 10 行为模型 + 6 反例）

## 六、待观察

- 真机：改一次歌单，看 WebDAV 上 `playlists.json` 是「一次 PUT」而不是连续多次；
  日志里应出现 `内容未变化，跳过上传` / `落雪快照距上次上传不足 24 小时，跳过`
- 真机：设置 → 清理缓存 → 「歌曲缓存上限」选 512MB，观察占用是否收敛、正在播放是否不受影响
- 真机：蜂窝网络下播放，日志里应出现 `当前不是 WiFi（或无法判断网络类型），跳过预加载`
