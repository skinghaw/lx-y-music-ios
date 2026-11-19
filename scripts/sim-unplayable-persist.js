/**
 * sim-unplayable-persist.js
 *
 * 「播放失败（歌单里灰色）标记要落盘，并且和换源缓存一起留着」契约（2026-11-16 用户要求）。
 *
 * 需求原文：「歌曲播放失败灰色的缓存记录也要留着，跟那个记住播放链接和平台的缓存一起留着。」
 *
 * 背景：
 *   - 换平台匹配表 `@platform_match_cache_v1`（utils/data/platformMatchCache）是「提速索引」，
 *     清理缓存不会碰它；
 *   - 「播不出来」标记原来是**纯内存**，重启即丢 → 长期下架的歌每次冷启动都重搜五个
 *     平台、再失败一次、再画一次灰，白等几十秒。
 *
 * 本脚本断言（带反例自检）：
 *   A. 标记持久化到独立 storage 键（与换源缓存并列），不能再是纯内存 Set；
 *   B. 落盘节流用 BackgroundTimer（切后台/锁屏仍到期），退出前有立即 flush；
 *   C. 载入时做版本校验与「90 天过期」，避免半年前的一次网络抖动永久画灰；
 *   D. 「清理缓存」流程不会顺手清掉它，只保留用户主动点的独立入口；
 *   E. 行为模型：标记/清除/过期/条数上限。
 *
 * 运行：node scripts/sim-unplayable-persist.js
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const FILES = {
  unplayable: 'src/core/player/unplayable.ts',
  constants: 'src/config/constant.ts',
  controller: 'src/plugins/player/controller.ts',
  clearCache: 'src/screens/Home/Views/Setting/settings/Player/ClearCache.tsx',
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((line) => line.replace(/\/\/.*$/, '')).join('\n')
const REAL = Object.fromEntries(Object.entries(FILES).map(([k, rel]) => [k, read(rel)]))

const invariants = (files) => {
  const reasons = []
  const src = stripComments(files.unplayable)

  // A. 持久化到独立键
  if (!/storageDataPrefix\.unplayable/.test(src)) {
    reasons.push('unplayable 没有用独立 storage 键（重启后灰色标记会丢）')
  }
  if (!/unplayable: '@unplayable_tracks_v1'/.test(stripComments(files.constants))) {
    reasons.push('constant.ts 没有登记 unplayable 存储键')
  }
  if (!/saveData\(storageKey/.test(src) || !/getData<UnplayableStoreFile>/.test(src)) {
    reasons.push('unplayable 没有真正读写存储（只有内存 Map）')
  }

  // B. 落盘时机
  if (!/BackgroundTimer\.setTimeout\(/.test(src)) {
    reasons.push('落盘节流没有用 BackgroundTimer（切后台/锁屏后那一条会丢）')
  }
  if (!/export const flushUnplayableNow/.test(src)) {
    reasons.push('unplayable 缺少 flushUnplayableNow（退出前无法立即落盘）')
  }
  if (!/flushUnplayableNow\(\)/.test(stripComments(files.controller))) {
    reasons.push('controller 退出流程没有 flushUnplayableNow（判失败后立刻退出会丢）')
  }
  // 必须等落盘真正完成再退出：saveData 是跨桥异步写，只发起不等待等于没写
  if (!/await Promise\.all\([\s\S]{0,900}?flushUnplayableNow\(\)/.test(stripComments(files.controller))) {
    reasons.push('controller 没有 await flushUnplayableNow（退出太快，灰标还是会丢）')
  }

  // C. 版本 + 过期
  if (!/STORE_VERSION/.test(src) || !/data\.v !== STORE_VERSION/.test(src)) {
    reasons.push('载入时没有版本校验（结构变更后旧数据会被当成新格式读）')
  }
  if (!/EXPIRE_MS/.test(src)) {
    reasons.push('没有过期策略（一次网络抖动会让歌永久灰着）')
  }

  // D. 清理缓存不能顺手清掉
  const clear = stripComments(files.clearCache)
  if (!/getUnplayableCount/.test(clear)) {
    reasons.push('清理缓存页没有展示播放失败标记（用户看不到它在不在）')
  }
  if (!/handleClearUnplayable/.test(clear)) {
    reasons.push('清理缓存页缺少「清空播放失败标记」的独立入口')
  }
  // 只能出现在独立按钮的 handler 里，不能出现在「清空全部缓存」的批量调用链上
  const bulkAt = clear.indexOf('const handleCleanAppCache')
  const bulkEnd = bulkAt < 0 ? -1 : clear.indexOf('const ', bulkAt + 10)
  const bulkBody = bulkAt < 0 ? '' : clear.slice(bulkAt, bulkEnd < 0 ? clear.length : bulkEnd)
  if (/resetUnplayable\(/.test(bulkBody)) {
    reasons.push('「清空应用缓存」的批量流程里调用了 resetUnplayable（会把灰色标记一起清掉）')
  }

  return reasons
}

// ---------------------------------------------------------------------------
// 行为模型：与 unplayable.ts 的 mark/clear/过期/上限一致
// ---------------------------------------------------------------------------
const makeStore = ({ maxEntries = 2000, expireMs = 1000 * 60 } = {}) => {
  const marks = new Map()
  return {
    mark(id, now) {
      if (!id) return
      marks.set(id, now)
      if (marks.size > maxEntries) {
        const sorted = [...marks.entries()].sort((a, b) => a[1] - b[1])
        for (let i = 0; i < marks.size - maxEntries; i++) marks.delete(sorted[i][0])
      }
    },
    clear(id) { marks.delete(id) },
    has(id) { return marks.has(id) },
    load(items, now) {
      marks.clear()
      for (const [id, at] of Object.entries(items)) {
        if (now - at > expireMs) continue
        marks.set(id, at)
      }
    },
    size() { return marks.size },
  }
}

const models = []
{
  const store = makeStore()
  store.mark('a', 100)
  models.push(['标记一首后立即可查', store.has('a')])
}
{
  const store = makeStore()
  store.mark('a', 100)
  store.clear('a')
  models.push(['成功出声 / 手动换源后清除', !store.has('a')])
}
{
  const store = makeStore({ expireMs: 1000 })
  store.load({ a: 1, b: 1000 }, 2000)
  models.push(['载入时丢弃过期条目（a 过期、b 未过期）', !store.has('a') && store.has('b')])
}
{
  const store = makeStore({ maxEntries: 2 })
  store.mark('a', 1); store.mark('b', 2); store.mark('c', 3)
  models.push(['超过上限淘汰最旧', store.size() === 2 && !store.has('a') && store.has('c')])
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

checkCase('退回纯内存（重启即丢）', {
  unplayable: tamper(REAL.unplayable, 'const storageKey = storageDataPrefix.unplayable', 'const storageKey = null'),
}, '独立 storage 键')

checkCase('落盘改回普通 setTimeout（切后台会丢）', {
  unplayable: tamper(REAL.unplayable, 'flushTimer = BackgroundTimer.setTimeout(() => {', 'flushTimer = setTimeout(() => {'),
}, 'BackgroundTimer')

checkCase('清理全部缓存时顺手清掉灰色标记', {
  clearCache: tamper(REAL.clearCache,
    '        clearMusicUrl(),',
    '        clearMusicUrl(),\n        Promise.resolve(resetUnplayable()),'),
}, '批量流程里调用了 resetUnplayable')

checkCase('退出时不落盘（判失败后立刻退出会丢）', {
  controller: tamper(REAL.controller, 'flushUnplayableNow(),', 'void 0,'),
}, 'flushUnplayableNow')

const missed = cases.filter(([, ok]) => !ok)

console.log('=== sim-unplayable-persist ===\n')
let failed = 0
const realReasons = invariants(REAL)
if (realReasons.length) {
  console.error(`FAIL  播放失败标记持久化契约未通过（${realReasons.length} 项）：`)
  for (const r of realReasons) console.error(`        - ${r}`)
  failed += 1
} else {
  console.log('PASS  播放失败标记已持久化、与换源缓存同级、清理缓存不会顺手清掉')
}

console.log('\n[行为模型]')
for (const [name, ok] of models) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`)
if (failedModels.length) failed += 1

console.log('\n[反例自检]')
for (const [name, ok, detail] of cases) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name} —— ${detail}`)
if (missed.length) failed += 1

console.log(`\n结果：${failed === 0 ? 'ALL PASS' : 'FAILED'}（不变量 ${realReasons.length ? '0/1' : '1/1'}；行为模型 ${models.length - failedModels.length}/${models.length}；反例 ${cases.length - missed.length}/${cases.length}）`)
process.exit(failed === 0 ? 0 : 1)
