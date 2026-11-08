# 2026-11-08 — 评论加载失败自动换平台

## 0. 基本信息

| 项 | 值 |
|---|---|
| 日期 | 2026-11-08 |
| 分支 | `ios-new` |
| 起点 commit | `100245e` |
| 终点 commit | `a52af1f` |
| 上游基线 | `upstream/ios-adaptation @ 9079a8e` |
| 出包 run id | `42460021650` |
| 是否真机验证 | 待验证 |

---

## 1. 本轮要解决的问题

用户原话：

```
有时候评论加载会失败，这个逻辑能不能优化一下？换成其他平台的评论看。
```

拆成子项：

- [x] 歌曲所在平台没有评论能力时，能看其他平台的评论
- [x] 某平台评论接口失败时，自动换一个平台重试
- [x] 能手动指定看哪个平台的评论

---

## 2. 根因分析

| 问题 | 根因 | 定位方式 |
|---|---|---|
| 部分歌永远停在「加载中」 | `comment` 只在 wy/kg/kw/tx/mg 五个平台实现（各源 `comment.js`）。`CommentHot/CommentNew` 的 `handleShowComment` 里 `if (!musicInfo.id \|\| !music[source]?.comment) return` 直接返回，而它前面刚 `setStatus('loading')`，返回后没人再改状态 | `grep -rln getHotComment src/utils/musicSdk/` 只有 5 个结果；读两处 `handleShowComment` |
| 接口失败后列表卡住 / 只显示「加载失败」 | `handleShowComment` 只挂了 `.then`，没有 `.finally(updateStatus)`；`handleGetComment` 内部 catch 后 rethrow → 状态永不更新，还产生未处理的 rejection | 读 Promise 链 |
| 没有换平台的入口 | 候选顺序只服务「取播放地址」，评论层完全没有跨源概念 | 读 `screens/Comment/` 全目录 |

---

## 3. 改动清单

### 3.1 新增

| 路径 | 行数 | 职责 |
|---|---|---|
| `src/screens/Comment/crossSource.ts` | 约 150 | 候选链构建、平台锁定、手动轮换 |

候选链规则：

1. 原平台（仅当 `musicSdk[source].comment.getComment` 是函数）
2. 同曲其他平台 —— 复用 `getOtherSource()`，过滤出有评论能力的，按设置里的 `player.platformPriority` 排序
3. 首次成功即锁定；翻页 / 下拉刷新沿用锁定平台，不再搜索

### 3.2 修改

| 路径 | 改动点 | 风险 |
|---|---|---|
| `src/screens/Comment/utils.ts` | 新增 `fetchCommentWithFallback`：锁定平台 → 原平台 → 同曲其他平台；全失败才抛错 | 中 |
| `src/screens/Comment/CommentHot.tsx` | 去掉「无评论能力就 return」；首屏补 `.finally(updateStatus)` + `.catch`；上报实际平台 | 中 |
| `src/screens/Comment/CommentNew.tsx` | 同上（另删掉一处 `console.log('load')` 与未使用的 `music` 导入） | 中 |
| `src/screens/Comment/index.tsx` | 维护 `actualSource`；Tab 栏右侧平台按钮（点击轮换）；回退时顶部提示条；输入框按实际平台判断 | 中 |
| `src/lang/zh-cn.json` | +6 键（定点插入，未整体重写） | 低 |
| `components/CommentFloor.tsx`、`components/List.tsx` | 仅 import 顺序被 eslint 重排 | 无 |

### 3.3 新增设置键

无。复用已有的 `player.platformPriority`（自动换平台的优先级），让评论回退与播放换源偏好一致。

---

## 4. 与上游的冲突风险

| 文件 | 上游是否可能改动 | 合并策略 |
|---|---|---|
| `screens/Comment/utils.ts` | 可能 | 保留 `fetchCommentWithFallback`，不要把 `getHotComment/getNewComment` 改回单平台直调 |
| `screens/Comment/CommentHot.tsx` / `CommentNew.tsx` | 可能 | 保留 `.finally(updateStatus)`，否则首屏失败会再次卡住 |
| `screens/Comment/index.tsx` | 可能（UI 调整） | 保留 `actualSource` 与平台按钮 |
| `lang/zh-cn.json` | 是 | 只用 Edit 定点替换 |

---

## 5. 验证

### 5.1 门禁

| 命令 | 结果 |
|---|---|
| `tsc --noEmit` | 通过 |
| `eslint src/screens/Comment/` | 0 error 0 warning |
| `check-i18n-keys.js` | 3/3 通过（582 key / 843 引用） |
| `run-sim-all.js` | 71 项全通过 |

### 5.2 真机步骤

| # | 操作 | 预期 |
|---|---|---|
| 1 | 播一首网易云的歌，进评论页 | 无提示条，右上角显示「小芸音乐」 |
| 2 | 播一首 B 站（bilibili）的歌，进评论页 | 自动回退，顶部提示「原平台取不到评论，以下是 XX 的评论」 |
| 3 | 点右上角平台名 | 轮换到下一个候选，列表刷新，toast 提示已切换 |
| 4 | 断网进评论页 | 不再无限转圈，显示「加载失败，点击尝试重新加载」 |
| 5 | 用非网易云评论时 | 不出现评论输入框 |

---

## 6. 遗留

| 项 | 说明 |
|---|---|
| 首次回退可能等一次同曲搜索（最长 12s） | 有 toast 提示，但期间只显示「加载中」；后续可加进度反馈或缩短评论场景的搜索超时 |
| 已锁定的平台失效后会重新走完整链路 | 若该平台持续不稳定，每次刷新都会多试一轮 |

---

## 7. 一句话总结

```
评论从「原平台可用就看、不可用就卡住」变成「原平台 → 同曲其他平台按优先级兜底，且能手动换」，顺带修掉了首屏失败一直转圈的问题。
```
