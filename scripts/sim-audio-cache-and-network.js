/**
 * sim-audio-cache-and-network.js
 *
 * 「歌曲缓存上限自动清理」+「预加载仅 WiFi」契约（2026-11-16 用户需求）。
 *
 * 一、歌曲缓存上限
 *   背景：`player.cacheLimit` 管的是「应用缓存」（封面/云盘/临时文件），原生
 *   `enforceCacheLimit` 明确**跳过** TrackPlayer 音频目录（怕误删正在播的流）。
 *   所以音频缓存一直没有上限，只能手动「清空歌曲缓存」。
 *   现在：
 *     - 原生新增 `CacheModule.enforceAudioCacheLimit`：只清音频目录，按 mtime
 *       LRU 删除，**跳过最近 10 分钟修改过的文件**（可能正在写/正在播）；
 *     - 设置项 `player.audioCacheLimit`（MB，0 = 不限制，默认 2048）；
 *     - 触发：冷启动 + 每次起播，内部 10 分钟节流（`core/player/audioCacheLimit.ts`）。
 *
 * 二、预加载仅 WiFi
 *   背景：预取下一首只省零点几秒，蜂窝下白烧流量。设置项
 *   `player.audioPreloadWifiOnly` 默认开；两条预加载链路统一走
 *   `core/player/preloadGuard.ts` 的 `canPreloadNext()`。
 *   网络类型由原生 `CacheModule.getNetworkType` 提供（getifaddrs，无 NetInfo 依赖），
 *   判断不出（unknown）按「不是 WiFi」处理。
 *
 * 运行：node scripts/sim-audio-cache-and-network.js
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const FILES = {
  native: 'ios/LxMusicMobile/AppDelegate.mm',
  cacheModule: 'src/utils/nativeModules/cache.ts',
  networkModule: 'src/utils/nativeModules/network.ts',
  limitCore: 'src/core/player/audioCacheLimit.ts',
  guard: 'src/core/player/preloadGuard.ts',
  preload: 'src/core/player/preload.ts',
  preloadNext: 'src/core/init/player/preloadNextMusic.ts',
  defaults: 'src/config/defaultSetting.ts',
  initPlayer: 'src/core/init/player/player.ts',
  playerCore: 'src/core/player/player.ts',
  clearCache: 'src/screens/Home/Views/Setting/settings/Player/ClearCache.tsx',
  preloadSetting: 'src/screens/Home/Views/Setting/settings/Player/IsEnableAudioPreload.tsx',
  messages: 'src/lang/zh-cn.json',
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((line) => line.replace(/\/\/.*$/, '')).join('\n')
const REAL = Object.fromEntries(Object.entries(FILES).map(([k, rel]) => [k, read(rel)]))

const invariants = (files) => {
  const reasons = []
  const native = stripComments(files.native)
  const cacheModule = stripComments(files.cacheModule)
  const network = stripComments(files.networkModule)
  const limitCore = stripComments(files.limitCore)
  const guard = stripComments(files.guard)
  const defaults = stripComments(files.defaults)

  // —— 一、歌曲缓存上限 ——
  if (!/RCT_REMAP_METHOD\(enforceAudioCacheLimit,/.test(native)) {
    reasons.push('原生没有 enforceAudioCacheLimit（音频缓存无法按上限自动清理）')
  }
  if (!/LXAudioCacheProtectMs = 10 \* 60 \* 1000/.test(native)) {
    reasons.push('原生清理没有「保护窗口」（可能删掉正在播放/正在写入的分片）')
  }
  if (!/export const enforceAudioCacheLimit/.test(cacheModule)) {
    reasons.push('JS 没有封装 enforceAudioCacheLimit')
  }
  if (!/MIN_INTERVAL_MS/.test(limitCore)) {
    reasons.push('自动清理没有节流（每次起播都遍历目录）')
  }
  if (!/'player\.audioCacheLimit': 2048/.test(defaults)) {
    reasons.push('defaultSetting 没有 player.audioCacheLimit（音频缓存没有上限）')
  }
  if (!/maybeEnforceAudioCacheLimit\(true\)/.test(stripComments(files.initPlayer))) {
    reasons.push('冷启动没有跑一次音频缓存清理')
  }
  if (!/maybeEnforceAudioCacheLimit\(\)/.test(stripComments(files.playerCore))) {
    reasons.push('起播路径没有检查音频缓存上限（听了很久也不会自动清）')
  }
  if (!/AUDIO_CACHE_LIMIT_OPTIONS/.test(stripComments(files.clearCache))) {
    reasons.push('清理缓存页没有「歌曲缓存上限」选项')
  }

  // —— 二、预加载仅 WiFi ——
  if (!/RCT_REMAP_METHOD\(getNetworkType/.test(native)) {
    reasons.push('原生没有 getNetworkType（无法判断是否 WiFi）')
  }
  if (!/export const isUnmeteredNetwork/.test(network)) {
    reasons.push('JS 没有封装 isUnmeteredNetwork')
  }
  if (!/type === 'wifi' \|\| type === 'wired'/.test(network)) {
    reasons.push('isUnmeteredNetwork 不是「只有 wifi/wired 放行」（unknown 会被当 WiFi 用）')
  }
  if (!/'player\.audioPreloadWifiOnly': true/.test(defaults)) {
    reasons.push('defaultSetting 没有 player.audioPreloadWifiOnly（默认开才省流量）')
  }
  if (!/player\.audioPreloadWifiOnly/.test(guard)) {
    reasons.push('canPreloadNext 没有读「仅 WiFi」开关')
  }
  if (!/if \(!await canPreloadNext\(\)\)/.test(stripComments(files.preload))) {
    reasons.push('起播预加载没有走 canPreloadNext（蜂窝下照样预取）')
  }
  if (!/if \(!await canPreloadNext\(\)\)/.test(stripComments(files.preloadNext))) {
    reasons.push('进度预加载（剩 20s）没有走 canPreloadNext')
  }
  if (!/audioPreloadWifiOnly/.test(stripComments(files.preloadSetting))) {
    reasons.push('设置页没有「仅 WiFi 下预加载」入口')
  }
  if (!/setting_play_audio_preload_wifi_only/.test(stripComments(files.messages))) {
    reasons.push('缺「仅 WiFi 下预加载」文案 key')
  }

  return reasons
}

// ---------------------------------------------------------------------------
// 行为模型
// ---------------------------------------------------------------------------
// 与原生 enforceAudioCacheLimit 同构：按 mtime 最旧优先删，跳过保护窗口
const enforce = (files, limitBytes, now, protectMs = 10 * 60 * 1000) => {
  let total = files.reduce((sum, f) => sum + f.size, 0)
  if (limitBytes <= 0 || total <= limitBytes) return { total, removed: [] }
  const sorted = [...files].sort((a, b) => a.mtime - b.mtime)
  const removed = []
  for (const f of sorted) {
    if (total <= limitBytes) break
    if (now - f.mtime < protectMs) continue
    total -= f.size
    removed.push(f.name)
  }
  return { total, removed }
}

const models = []
{
  const files = [
    { name: 'old', size: 600, mtime: 0 },
    { name: 'mid', size: 600, mtime: 5 * 60 * 1000 },
    { name: 'new', size: 600, mtime: 20 * 60 * 1000 },
  ]
  const now = 30 * 60 * 1000
  const r = enforce(files, 1000, now)
  models.push(['超过上限时删最旧的，直到回到上限内', r.total <= 1000 && r.removed[0] === 'old'])
}
{
  const files = [
    { name: 'a', size: 600, mtime: 0 },
    { name: 'b', size: 600, mtime: 0 },
  ]
  const r = enforce(files, 0, Date.now())
  models.push(['上限 0 = 不限制（一个都不删）', r.removed.length === 0])
}
{
  const now = 30 * 60 * 1000
  const files = [{ name: 'writing', size: 5000, mtime: now - 60 * 1000 }]
  const r = enforce(files, 1000, now)
  models.push(['刚写过（10 分钟内）的文件不删（可能正在播放）', r.removed.length === 0])
}
{
  const now = 60 * 60 * 1000
  const files = [
    { name: 'cold', size: 800, mtime: now - 30 * 60 * 1000 },
    { name: 'hot', size: 800, mtime: now - 60 * 1000 },
  ]
  const r = enforce(files, 1000, now)
  models.push(['只删凉的，热的留着', r.removed.length === 1 && r.removed[0] === 'cold'])
}
{
  // 网络判断：只有 wifi/wired 算「可以放心预加载」
  const canPreload = (type) => type === 'wifi' || type === 'wired'
  models.push(['WiFi 下允许预加载', canPreload('wifi') === true])
  models.push(['蜂窝下不预加载', canPreload('cellular') === false])
  models.push(['判断不出网络类型时保守不预加载', canPreload('unknown') === false])
}
{
  const shouldPreload = (enabled, wifiOnly, type) => {
    if (!enabled) return false
    if (!wifiOnly) return true
    return type === 'wifi' || type === 'wired'
  }
  models.push(['总开关关掉时任何网络都不预加载', shouldPreload(false, false, 'wifi') === false])
  models.push(['关掉「仅 WiFi」后蜂窝也预加载', shouldPreload(true, false, 'cellular') === true])
  models.push(['开着「仅 WiFi」时蜂窝不预加载', shouldPreload(true, true, 'cellular') === false])
}

const failedModels = models.filter(([, ok]) => !ok)

// ---------------------------------------------------------------------------
// 反例自检
// ---------------------------------------------------------------------------
const tamper = (src, find, replace) => {
  if (!src.includes(find)) throw new Error(`tamper 锚点未命中: ${find}`)
  return src.split(find).join(replace)
}
const cases = []
const checkCase = (name, mutated, expectSubstr) => {
  let reasons = []
  try {
    reasons = invariants({ ...REAL, ...mutated })
  } catch (err) {
    cases.push([name, false, `抛异常: ${err.message}`])
    return
  }
  const hit = reasons.some((r) => r.includes(expectSubstr))
  cases.push([name, hit, hit ? '已拦下' : `未拦下（reasons=${JSON.stringify(reasons)}）`])
}

checkCase('原生去掉音频清理（回退成只能手动清）', {
  native: tamper(REAL.native, 'RCT_REMAP_METHOD(enforceAudioCacheLimit,', 'RCT_REMAP_METHOD(enforceAudioLimitUnused,'),
}, '没有 enforceAudioCacheLimit')

checkCase('去掉保护窗口（会删正在播的分片）', {
  native: tamper(REAL.native, 'static const long long LXAudioCacheProtectMs = 10 * 60 * 1000;', 'static const long long LXAudioCacheProtectMs = 0;'),
}, '保护窗口')

checkCase('自动清理不节流（每次起播都扫目录）', {
  limitCore: tamper(REAL.limitCore, 'MIN_INTERVAL_MS', 'MIN_INTERVAL_UNSET'),
}, '没有节流')

checkCase('预加载绕过 canPreloadNext（蜂窝也预取）', {
  preload: tamper(
    REAL.preload,
    'if (!await canPreloadNext()) {',
    'if (false) {',
  ),
}, '起播预加载没有走 canPreloadNext')

checkCase('unknown 当成 WiFi（判断不出来就预加载）', {
  networkModule: tamper(REAL.networkModule, "return type === 'wifi' || type === 'wired'", 'return type !== \'cellular\''),
}, '不是「只有 wifi/wired 放行」')

checkCase('默认不省流量（仅 WiFi 默认关）', {
  defaults: tamper(REAL.defaults, "'player.audioPreloadWifiOnly': true", "'player.audioPreloadWifiOnly': false"),
}, '没有 player.audioPreloadWifiOnly')

const missed = cases.filter(([, ok]) => !ok)

console.log('=== sim-audio-cache-and-network ===\n')
let failed = 0
const realReasons = invariants(REAL)
if (realReasons.length) {
  console.error(`FAIL  音频缓存上限 / 仅 WiFi 预加载契约未通过（${realReasons.length} 项）：`)
  for (const r of realReasons) console.error(`        - ${r}`)
  failed += 1
} else {
  console.log('PASS  音频缓存上限自动清理（LRU + 保护窗口 + 节流）+ 预加载仅 WiFi 全部就位')
}

console.log('\n[行为模型]')
for (const [name, ok] of models) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`)
if (failedModels.length) failed += 1

console.log('\n[反例自检]')
for (const [name, ok, detail] of cases) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name} —— ${detail}`)
if (missed.length) failed += 1

console.log(`\n结果：${failed === 0 ? 'ALL PASS' : 'FAILED'}（不变量 ${realReasons.length ? '0/1' : '1/1'}；行为模型 ${models.length - failedModels.length}/${models.length}；反例 ${cases.length - missed.length}/${cases.length}）`)
process.exit(failed === 0 ? 0 : 1)
