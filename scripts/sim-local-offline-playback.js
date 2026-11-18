/**
 * sim-local-offline-playback.js
 *
 * 「本地歌只播本地」+「换平台缓存要能跨启动生效」契约（2026-11-15 用户反馈）。
 *
 * 三条用户可感知的症状：
 *   ① 歌单里明明是 local，播放时却去网上搜了一首别的歌播出来（音质/时长/版本都变了）；
 *   ② 本地文件其实还在，只是 iOS 沙盒容器 UUID 变了导致旧绝对路径失效 ——
 *      旧实现把「路径失效」当成「文件不存在」，于是转去联网匹配；
 *   ③ 换平台缓存（原歌 → 换到的平台）在 App 内有效，重启后就失效：落盘用的是普通
 *      setTimeout 节流，切后台被系统冻结；冷启动时也没等缓存从磁盘读完就开始判断。
 *
 * 断言：
 *   A. local / 下载源默认不联网回退；只有显式 allowOnlineFallback 的源（汽水）才允许
 *   B. 本地路径解析带「/Documents/ 之后重接到当前容器」的自愈
 *   C. 换平台缓存：写入用 BackgroundTimer、进后台/退出立即 flush、取链前 await 预热
 *
 * 运行：node scripts/sim-local-offline-playback.js
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const FILES = {
  localPlay: 'src/core/music/localPlay.ts',
  musicIndex: 'src/core/music/index.ts',
  cache: 'src/utils/data/platformMatchCache.ts',
  player: 'src/core/player/player.ts',
  controller: 'src/plugins/player/controller.ts',
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const REAL = Object.fromEntries(Object.entries(FILES).map(([k, rel]) => [k, read(rel)]))

const invariants = (files) => {
  const reasons = []

  // —— A. 本地播放不联网 ——
  const localPlay = files.localPlay
  if (!/allowOnlineFallback = false/.test(localPlay)) {
    reasons.push('localPlay.getMusicUrl 没有把 allowOnlineFallback 默认成 false（本地歌会偷偷联网播别的版本）')
  }
  if (!/if \(!allowOnlineFallback\) throw new Error\(global\.i18n\.t\('player__local_file_missing'\)\)/.test(localPlay)) {
    reasons.push('localPlay 在本地文件缺失时没有直接报错（会落到联网回退）')
  }
  // 联网回退必须发生在「显式允许」之后：searchCandidates 不能被无条件调用
  const urlFn = localPlay.split('export const getMusicUrl')[1] ?? ''
  const urlBody = urlFn.split('const readSidecarLyric')[0] ?? ''
  if (!/if \(!allowOnlineFallback\) throw/.test(urlBody)) {
    reasons.push('getMusicUrl 里没有「不允许回退就抛错」的分支')
  }
  if (!/allowOnlineFallback: true/.test(files.musicIndex)) {
    reasons.push('core/music/index.ts 里没有任何源显式允许联网回退（汽水会完全播不了）')
  }

  // —— B. 路径自愈 ——
  if (!/const resolveLocalFilePath = async/.test(localPlay)) {
    reasons.push('localPlay 缺 resolveLocalFilePath（沙盒 UUID 变更后本地歌会被判成不存在）')
  }
  if (!/const marker = '\/Documents\/'/.test(localPlay) || !/RNFS\.DocumentDirectoryPath/.test(localPlay)) {
    reasons.push('路径自愈没有把 /Documents/ 之后的部分重接到当前容器 Documents')
  }
  if (!/const localPath = await resolveLocalFilePath\(target\.filePath\)/.test(localPlay)) {
    reasons.push('歌词/封面读取没有走路径自愈（失效路径会触发联网匹配）')
  }

  // —— C. 换源缓存跨启动 ——
  const cache = files.cache
  if (!/BackgroundTimer\.setTimeout/.test(cache)) {
    reasons.push('换平台缓存节流仍用普通 setTimeout（切后台被冻结，记录永远不落盘）')
  }
  if (!/AppState\.addEventListener\('change'/.test(cache) || !/flushPlatformMatchCacheNow/.test(cache)) {
    reasons.push('换平台缓存没有在 App 进后台时立即落盘')
  }
  if (!/ensurePlatformMatchLoaded/.test(cache) || !/export const ensurePlatformMatchLoaded/.test(cache)) {
    reasons.push('换平台缓存没有提供「等预热完成」的入口（冷启动会误判未命中）')
  }
  if (!/await ensurePlatformMatchLoaded\(\)/.test(files.player)) {
    reasons.push('取链前没有 await 换平台缓存预热（重启后第一次播放一定重新搜索）')
  }
  if (!/flushPlatformMatchCacheNow/.test(files.controller)) {
    reasons.push('退出 App 前没有 flush 换平台缓存（换平台后立刻退出会丢记录）')
  }
  if (!/getCachedPlatformMatch\(baseInfo\.id/.test(files.player)) {
    reasons.push('取链没有按「歌曲 id + 原平台」查换平台缓存')
  }

  return reasons
}

// ---------------------------------------------------------------------------
// 行为模型：模拟 getMusicUrl 的分支（本地文件 / 是否允许联网）
// ---------------------------------------------------------------------------
const resolveModel = ({ hasFilePath, fileExists, allowOnlineFallback }) => {
  if (hasFilePath) {
    if (fileExists) return 'local'
    if (!allowOnlineFallback) return 'error'
    return 'online'
  }
  if (!allowOnlineFallback) return 'error'
  return 'online'
}

const models = [
  ['local 有文件 → 播本地', resolveModel({ hasFilePath: true, fileExists: true, allowOnlineFallback: false }) === 'local'],
  ['local 文件丢了 → 报错（不联网）', resolveModel({ hasFilePath: true, fileExists: false, allowOnlineFallback: false }) === 'error'],
  ['local 没有 filePath → 报错（不联网）', resolveModel({ hasFilePath: false, fileExists: false, allowOnlineFallback: false }) === 'error'],
  ['汽水（显式允许）无文件 → 联网匹配', resolveModel({ hasFilePath: false, fileExists: false, allowOnlineFallback: true }) === 'online'],
  ['下载项文件丢了但显式允许 → 联网兜底', resolveModel({ hasFilePath: true, fileExists: false, allowOnlineFallback: true }) === 'online'],
]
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

checkCase('本地播放退回「缺失就联网」（症状①）', {
  localPlay: tamper(REAL.localPlay, "if (!allowOnlineFallback) throw new Error(global.i18n.t('player__local_file_missing'))", 'if (!allowOnlineFallback) { /* 联网兜底 */ }'),
}, '没有直接报错')

checkCase('默认值改成允许联网', {
  localPlay: tamper(REAL.localPlay, 'allowOnlineFallback = false', 'allowOnlineFallback = true'),
}, '默认成 false')

checkCase('去掉沙盒路径自愈（症状②）', {
  localPlay: tamper(REAL.localPlay, "const marker = '/Documents/'", "const marker = '/DocumentsX/'"),
}, '路径自愈')

checkCase('换平台缓存退回普通 setTimeout（症状③）', {
  cache: tamper(REAL.cache, 'flushTimer = BackgroundTimer.setTimeout(', 'flushTimer = setTimeout('),
}, '切后台被冻结')

checkCase('取链不再等待缓存预热（症状③）', {
  player: tamper(REAL.player, 'await ensurePlatformMatchLoaded()\n', ''),
}, '没有 await 换平台缓存预热')

const missed = cases.filter(([, ok]) => !ok)

console.log('=== sim-local-offline-playback ===\n')
console.log('[源码不变量]')
const realReasons = invariants(REAL)
if (!realReasons.length) console.log('  PASS 本地歌不联网 / 路径自愈 / 换平台缓存跨启动 全部就位')
else realReasons.forEach((r) => console.log('  FAIL ' + r))

console.log('\n[行为模型]')
for (const [name, ok] of models) console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}`)

console.log('\n[反例自检]')
for (const [name, ok, detail] of cases) console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name} —— ${detail}`)

const failed = realReasons.length + failedModels.length + missed.length
console.log(`\n结果：${failed ? `有 ${failed} 项失败` : 'ALL PASS'}（不变量 ${realReasons.length === 0 ? '1/1' : '有失败'}；行为模型 ${models.length - failedModels.length}/${models.length}；反例 ${cases.length - missed.length}/${cases.length}）`)
process.exit(failed ? 1 : 0)
