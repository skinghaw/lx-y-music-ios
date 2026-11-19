/**
 * sim-play-stats-sync.js
 *
 * 「听歌报告有没有正常同步」契约（2026-11-16 用户要求核查 WebDAV 统计同步）。
 *
 * 核查结论：数据本身的合并规则是对的（按 (日期/歌曲, deviceId) 取 max，
 * 展示时跨设备求和，同步多次不会重复计数），但**触发时机漏了一整类场景**：
 * 同步只有三条路径 —— 冷启动、歌单变化后 debounce、手动点「同步」。
 * 用户「只听歌、不改歌单」时，统计永远传不上去，另一台设备看到的一直是旧数字。
 *
 * 本次补的链路：
 *   playStats.flushPlayStats（5s debounce 落盘）成功
 *     → global.app_event.playStatsUpdated()
 *     → webdavSync.markPlayStatsChanged（2 分钟节流 + 仅前台）
 *     → syncPlayStats（只读写 play_stats.json，不重传歌单/设置/落雪快照）
 *
 * 运行：node scripts/sim-play-stats-sync.js
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const FILES = {
  stats: 'src/core/playStats.ts',
  sync: 'src/core/sync/webdavSync.ts',
  initSync: 'src/core/init/sync.ts',
  appEvent: 'src/event/appEvent.ts',
  controller: 'src/plugins/player/controller.ts',
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((line) => line.replace(/\/\/.*$/, '')).join('\n')
const REAL = Object.fromEntries(Object.entries(FILES).map(([k, rel]) => [k, read(rel)]))

const invariants = (files) => {
  const reasons = []
  const stats = stripComments(files.stats)
  const sync = stripComments(files.sync)
  const initSync = stripComments(files.initSync)
  const appEvent = stripComments(files.appEvent)
  const controller = stripComments(files.controller)

  // A. 落盘后发事件
  if (!/playStatsUpdated\(\)/.test(appEvent)) {
    reasons.push('appEvent 没有 playStatsUpdated 事件（同步层收不到「数据变了」）')
  }
  if (!/playStatsUpdated\?\.\(\)/.test(stats)) {
    reasons.push('flushPlayStats 落盘后没有发出 playStatsUpdated（只听说歌时永远不同步）')
  }

  // B. 同步层：节流 + 前台 + 独立上传
  if (!/export const markPlayStatsChanged/.test(sync)) {
    reasons.push('webdavSync 没有 markPlayStatsChanged（统计变化不触发同步）')
  }
  if (!/STATS_SYNC_DELAY/.test(sync)) {
    reasons.push('统计增量同步没有节流（每次落盘都上传）')
  }
  if (!/AppState\.currentState !== 'active'/.test(sync)) {
    reasons.push('统计增量同步没有前台判断（后台网络请求必失败，白刷日志）')
  }
  if (!/syncPlayStats\(\)[\s\S]{0,300}?statsSyncing = false/.test(sync)) {
    reasons.push('统计增量同步没有独立并发锁（会与手动同步撞车）')
  }

  // C. 事件必须绑在 app_event 就绪之后
  if (!/global\.app_event\.on\('playStatsUpdated', markPlayStatsChanged\)/.test(initSync)) {
    reasons.push('core/init/sync.ts 没有绑定 playStatsUpdated（事件没人接）')
  }

  // D. 合并语义：按 deviceId 取 max（相加会重复计数）
  if (!/item\.deviceId === data\.deviceId/.test(stats)) {
    reasons.push('统计条目没有按 deviceId 归属（多设备会互相覆盖或重复计数）')
  }
  if (!/local\.playStarts = Math\.max\(local\.playStarts/.test(stats) ||
      !/local\.listenedSeconds = Math\.max\(local\.listenedSeconds/.test(stats)) {
    reasons.push('合并没有取 max（同一份数据同步多次会越滚越大）')
  }

  // E. 退出前补一次落盘（并且必须等它写完再退出进程：saveData 是跨桥异步写，
  //    只发起不等待，进程结束时那一笔往往还没落盘）
  if (!/flushPlayStats\(\)/.test(controller)) {
    reasons.push('handleExitApp 没有 flushPlayStats（听完一首就退出会丢最后一段时长）')
  }
  if (!/await Promise\.all\([\s\S]{0,900}?flushPlayStats\(\)/.test(controller)) {
    reasons.push('handleExitApp 没有 await flushPlayStats（退出太快会丢最后一段时长）')
  }

  return reasons
}

// ---------------------------------------------------------------------------
// 行为模型：合并与触发
// ---------------------------------------------------------------------------
const merge = (local, remote) => {
  const key = (item) => `${item.id}__${item.deviceId}`
  const map = new Map(local.dayStats.map((item) => [key(item), { ...item }]))
  let changed = false
  for (const item of remote.dayStats) {
    const local = map.get(key(item))
    if (!local) {
      map.set(key(item), { ...item })
      changed = true
    } else if (item.listenedSeconds > local.listenedSeconds) {
      local.listenedSeconds = item.listenedSeconds
      changed = true
    }
  }
  return { dayStats: [...map.values()], changed }
}
const total = (data) => data.dayStats.reduce((sum, d) => sum + d.listenedSeconds, 0)

const models = []
{
  // 同一台设备听 3 小时 → 1 小时，取 max 不叠加
  const local = { dayStats: [{ id: '2026-11-16', deviceId: 'A', listenedSeconds: 3600 }] }
  const remote = { dayStats: [{ id: '2026-11-16', deviceId: 'A', listenedSeconds: 7200 }] }
  models.push(['同设备重复同步不重复计数（取较大值）', total(merge(local, remote)) === 7200])
}
{
  // 两台设备各 1 小时 → 2 小时
  const local = { dayStats: [{ id: '2026-11-16', deviceId: 'A', listenedSeconds: 3600 }] }
  const remote = { dayStats: [{ id: '2026-11-16', deviceId: 'B', listenedSeconds: 3600 }] }
  models.push(['跨设备时长求和', total(merge(local, remote)) === 7200])
}
{
  // 云端没有本地新的一天 → 必须上报（changed=true）
  const local = { dayStats: [{ id: '2026-11-16', deviceId: 'A', listenedSeconds: 60 }] }
  const remote = { dayStats: [{ id: '2026-11-15', deviceId: 'A', listenedSeconds: 60 }] }
  models.push(['本地新增一天时要上报', merge(local, remote).changed === true])
}
{
  // 本地已经在云端之上 → changed=false，但 updatedAt 更新，需要按时间戳判断上传
  const shouldUpload = (changed, localUpdatedAt, remoteUpdatedAt) => changed || localUpdatedAt > remoteUpdatedAt
  models.push(['本地更新更晚时仍然上传', shouldUpload(false, 3000, 2000) === true])
}
{
  const shouldUpload = (changed, localUpdatedAt, remoteUpdatedAt) => changed || localUpdatedAt > remoteUpdatedAt
  models.push(['云端更新更晚且本地无变化时不上传（避免无意义 PUT）', shouldUpload(false, 1000, 2000) === false])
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

checkCase('落盘后不发事件（只听说歌永不同步）', {
  stats: tamper(REAL.stats, 'global.app_event?.playStatsUpdated?.()', 'void 0'),
}, '没有发出 playStatsUpdated')

checkCase('事件没人接（同步层收不到）', {
  initSync: tamper(REAL.initSync, "global.app_event.on('playStatsUpdated', markPlayStatsChanged)", 'void markPlayStatsChanged'),
}, '没有绑定 playStatsUpdated')

checkCase('合并改成相加（多同步一次就翻倍）', {
  stats: tamper(REAL.stats, 'local.playStarts = Math.max(local.playStarts', 'local.playStarts = local.playStarts + item.playStarts + 0 * Math.max(local.playStarts'),
}, '没有取 max')

checkCase('去掉 deviceId 归属（多设备互相覆盖）', {
  stats: tamper(REAL.stats, 'item.deviceId === data.deviceId', "true || item.source === 'x'"),
}, '没有按 deviceId 归属')

checkCase('去掉前台判断（后台白刷失败日志）', {
  sync: tamper(REAL.sync, "if (AppState.currentState !== 'active') return", 'if (false) return'),
}, '没有前台判断')

checkCase('退出不补落盘（丢最后一段时长）', {
  controller: tamper(REAL.controller, 'flushPlayStats(),', 'void 0,'),
}, '没有 flushPlayStats')

const missed = cases.filter(([, ok]) => !ok)

console.log('=== sim-play-stats-sync ===\n')
let failed = 0
const realReasons = invariants(REAL)
if (realReasons.length) {
  console.error(`FAIL  听歌报告同步契约未通过（${realReasons.length} 项）：`)
  for (const r of realReasons) console.error(`        - ${r}`)
  failed += 1
} else {
  console.log('PASS  max 合并 + deviceId 归属 + 变化触发 + 节流/前台 + 退出落盘 全部就位')
}

console.log('\n[行为模型]')
for (const [name, ok] of models) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`)
if (failedModels.length) failed += 1

console.log('\n[反例自检]')
for (const [name, ok, detail] of cases) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name} —— ${detail}`)
if (missed.length) failed += 1

console.log(`\n结果：${failed === 0 ? 'ALL PASS' : 'FAILED'}（不变量 ${realReasons.length ? '0/1' : '1/1'}；行为模型 ${models.length - failedModels.length}/${models.length}；反例 ${cases.length - missed.length}/${cases.length}）`)
process.exit(failed === 0 ? 0 : 1)
