/**
 * sim-url-cache.js
 *
 * 「记住取到的播放地址，点一下秒播」契约（2026-11-16 用户要求）。
 *
 * 用户原话：「可以缓存播放地址，怪不得你之前给我做的老是记不住我匹配到的播放地址，
 * 做到后续点一下秒匹配播放，原来是你没给我做缓存播放地址」。
 *
 * 原来为什么记不住（两处，必须一起改才有意义）：
 *   ① `player.cacheMusicUrl` 默认 false，且 `saveMusicUrl` 被 `shouldCacheMusicUrl()`
 *      卡住 —— 取到的地址从来不落盘；
 *   ② 预加载（core/player/preload.ts）把地址取回来就丢掉，起播时再取一次。
 *
 * 现在的三条链路（缺一条都会退化成「每次重新匹配」）：
 *   A. 默认开启 + 存量用户一次性迁移（否则老用户设置里写死的 false 会一直生效）；
 *   B. 落盘缓存带 **TTL（30 分钟）+ 条数上限（800）+ 索引清理**（否则过期地址
 *      会让起播直接失败，而且条目无限膨胀）；
 *   C. 内存交接表：预加载 → 起播，同一次会话内连读盘都省掉；手动换源/切音质要作废。
 *
 * 运行：node scripts/sim-url-cache.js
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const FILES = {
  defaults: 'src/config/defaultSetting.ts',
  setting: 'src/config/setting.ts',
  cache: 'src/utils/musicUrlCache.ts',
  data: 'src/utils/data.ts',
  handoff: 'src/core/player/urlHandoff.ts',
  musicIndex: 'src/core/music/index.ts',
  preload: 'src/core/player/preload.ts',
  preloadNext: 'src/core/init/player/preloadNextMusic.ts',
  playerCore: 'src/core/player/player.ts',
  clearCache: 'src/screens/Home/Views/Setting/settings/Player/ClearCache.tsx',
  listAction: 'src/screens/Home/Views/Mylist/MusicList/listAction.ts',
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((line) => line.replace(/\/\/.*$/, '')).join('\n')
const REAL = Object.fromEntries(Object.entries(FILES).map(([k, rel]) => [k, read(rel)]))

const invariants = (files) => {
  const reasons = []

  // A. 默认开启 + 存量迁移
  if (!/'player\.cacheMusicUrl': true/.test(stripComments(files.defaults))) {
    reasons.push('defaultSetting 里 player.cacheMusicUrl 不是默认 true（新装用户也记不住地址）')
  }
  if (!/player\.cacheMusicUrl\.legacyReset/.test(stripComments(files.setting))) {
    reasons.push('setting.ts 没有对存量用户做一次性迁移（老用户设置里写死的 false 会一直生效）')
  }

  // B. 缓存实现：TTL / 上限 / 索引
  const cache = stripComments(files.cache)
  if (!/MUSIC_URL_TTL_MS/.test(cache)) {
    reasons.push('地址缓存没有 TTL（签名过期后起播必失败）')
  }
  if (!/MAX_ENTRIES/.test(cache)) {
    reasons.push('地址缓存没有条数上限（条目会无限膨胀）')
  }
  if (!/storageDataPrefix\.musicUrlIndex/.test(cache)) {
    reasons.push('地址缓存没有索引键（启动时无法批量清理过期条目）')
  }
  if (!/getCachedMusicUrl/.test(stripComments(files.data)) || !/saveCachedMusicUrl/.test(stripComments(files.data))) {
    reasons.push('utils/data.ts 没有委托到新的地址缓存实现（调用方仍走旧的无 TTL 版本）')
  }

  // C. 内存交接
  const musicIndex = stripComments(files.musicIndex)
  if (!/takeUrlHandoff\(/.test(musicIndex)) {
    reasons.push('getMusicUrlInfo 没有消费预加载交接表（预加载取到的地址被丢掉）')
  }
  if (!/if \(!isRefresh\)[\s\S]{0,200}?takeUrlHandoff/.test(musicIndex)) {
    reasons.push('getMusicUrlInfo 在 isRefresh 时也消费交接表（换源会拿回同一个坏地址）')
  }
  // 预加载写入
  for (const key of ['preload', 'preloadNext']) {
    if (!/putUrlHandoff\(/.test(stripComments(files[key]))) {
      reasons.push(`${FILES[key]} 没有把地址写进交接表（切歌仍要重新取链）`)
    }
  }
  // 手动换源 / 切音质要作废
  const playerCore = stripComments(files.playerCore)
  const switchAt = playerCore.indexOf('export const switchCurrentMusicSource')
  const switchBody = switchAt < 0 ? '' : playerCore.slice(switchAt, switchAt + 1200)
  if (!/clearUrlHandoff\(/.test(switchBody)) {
    reasons.push('手动换源没有作废交接表（会用回原平台的旧地址）')
  }

  // D. 预加载竞态与假兜底
  const preload = stripComments(files.preload)
  if (!/requestId/.test(preload)) {
    reasons.push('预加载没有 requestId 竞态保护（切歌后在途结果会写错条目）')
  }
  if (/Fallback to next song/.test(preload)) {
    reasons.push('预加载还留着「换下一首」的假兜底（getNextPlayMusicInfo 每次都返回同一首）')
  }

  // E. 清理入口还在
  if (!/musicUrlKeys/.test(stripComments(files.clearCache))) {
    reasons.push('清理缓存页没有播放地址缓存的管理入口')
  }

  // F. 档位降级：写入按「实际档位」、读取按「请求档位」，必须同 id 兜底
  if (!/同 id 兜底/.test(files.cache) || !/startsWith\(prefix\)/.test(cache)) {
    reasons.push('地址缓存没有「同 id 兜底查」（平台降级返回时永远命中不到，还是会慢一次）')
  }

  // G. 单曲清缓存必须同步索引（否则索引留幽灵条目、条数不减）
  if (!/clearCachedMusicUrl\(cacheKeys\)/.test(stripComments(files.listAction))) {
    reasons.push('单曲「清除播放缓存」裸删存储键，没有同步地址缓存索引')
  }

  return reasons
}

// ---------------------------------------------------------------------------
// 行为模型
// ---------------------------------------------------------------------------
const TTL = 30 * 60 * 1000
const makeUrlCache = ({ max = 3 } = {}) => {
  const map = new Map()
  return {
    save(id, q, url, now) { map.set(`${id}_${q}`, { u: url, t: now }) },
    get(id, q, now) {
      const e = map.get(`${id}_${q}`)
      if (!e) return ''
      if (now - e.t > TTL) { map.delete(`${id}_${q}`); return '' }
      return e.u
    },
    /** 与 utils/musicUrlCache.getCachedMusicUrl 同构：精确未命中就按 id 找最新档位 */
    getOrFallback(id, q, now) {
      const exact = this.get(id, q, now)
      if (exact) return exact
      const prefix = `${id}_`
      let best = null
      for (const [k, e] of map) {
        if (!k.startsWith(prefix)) continue
        if (now - e.t > TTL) continue
        if (!best || e.t > best.t) best = e
      }
      return best ? best.u : ''
    },
    trim() {
      if (map.size <= max) return
      const sorted = [...map.entries()].sort((a, b) => a[1].t - b[1].t)
      for (let i = 0; i < map.size - max; i++) map.delete(sorted[i][0])
    },
    size() { return map.size },
  }
}

const makeHandoff = () => {
  const map = new Map()
  return {
    put(id, url, q, now) { map.set(id, { url, q, now }) },
    take(id, q, now) {
      const e = map.get(id)
      if (!e) return null
      if (now - e.now > 10 * 60 * 1000) { map.delete(id); return null }
      if (q && e.q && q !== e.q) return null
      map.delete(id)
      return e
    },
    has(id) { return map.has(id) },
  }
}

const models = []
{
  const c = makeUrlCache()
  c.save('s1', '320k', 'http://a', 0)
  models.push(['刚写入的地址可命中', c.get('s1', '320k', 1000) === 'http://a'])
}
{
  const c = makeUrlCache()
  c.save('s1', '320k', 'http://a', 0)
  models.push(['超过 30 分钟按过期处理（不会被拿去起播）', c.get('s1', '320k', TTL + 1) === ''])
}
{
  const c = makeUrlCache({ max: 3 })
  ;[0, 1, 2, 3].forEach((i) => c.save(`s${i}`, '320k', `u${i}`, i))
  c.trim()
  models.push(['超过上限淘汰最旧', c.size() === 3])
}
{
  const h = makeHandoff()
  h.put('s1', 'http://a', '320k', 0)
  const first = h.take('s1', '320k', 100)
  const second = h.take('s1', '320k', 100)
  models.push(['交接表命中一次后取走（不会被重复使用）', first != null && second == null])
}
{
  const h = makeHandoff()
  h.put('s1', 'http://a', '128k', 0)
  models.push(['请求音质与预加载不同则不命中', h.take('s1', '320k', 100) == null])
}
{
  // 用户选「无损」，平台降级返回 320k → 写入落在 320k 档位键下。
  // 不兜底的话下次按 flac 查永远空，等于「白缓存」。
  const c = makeUrlCache()
  c.save('s1', '320k', 'http://downgraded', 0)
  models.push(['档位降级后按请求档位（flac）也能命中同 id 的地址', c.getOrFallback('s1', 'flac', 1000) === 'http://downgraded'])
}
{
  const c = makeUrlCache()
  c.save('s1', '320k', 'http://a', 0)
  c.save('s1', 'flac', 'http://b', 500)
  models.push(['同 id 兜底取最新的一条（升档后的地址优先）', c.getOrFallback('s1', 'hires', 1000) === 'http://b'])
}
{
  const c = makeUrlCache()
  c.save('s1', '320k', 'http://a', 0)
  models.push(['同 id 兜底也要过 TTL（过期地址不返回）', c.getOrFallback('s1', 'flac', TTL + 1) === ''])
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

checkCase('地址缓存又默认关掉（用户又要每次重搜）', {
  defaults: tamper(REAL.defaults, "'player.cacheMusicUrl': true", "'player.cacheMusicUrl': false"),
}, '不是默认 true')

checkCase('漏掉存量迁移（老用户一直不生效）', {
  setting: tamper(REAL.setting, "setting['player.cacheMusicUrl.legacyReset']", "'player.cacheMusicUrl.disabled'"),
}, '一次性迁移')

checkCase('isRefresh 也消费交接表（换源拿回坏地址）', {
  musicIndex: tamper(REAL.musicIndex, 'if (!isRefresh) {', 'if (true) {'),
}, 'isRefresh')

checkCase('预加载退回「假兜底」', {
  preload: tamper(REAL.preload, "preloadLog.warn('Preload failed, will fetch again on playback')", "preloadLog.info('Fallback to next song')"),
}, '假兜底')

checkCase('交接表没有 TTL', {
  cache: tamper(REAL.cache, 'MUSIC_URL_TTL_MS', 'MUSIC_URL_noexpire'),
}, '没有 TTL')

checkCase('去掉同 id 兜底（档位降级就永远命中不到）', {
  cache: tamper(REAL.cache, 'startsWith(prefix)', 'startsWith(prefix + "_never")'),
}, '同 id 兜底')

checkCase('单曲清缓存退回裸删（索引留幽灵条目）', {
  listAction: tamper(REAL.listAction, 'clearCachedMusicUrl(cacheKeys)', 'removeDataMultiple(cacheKeys)'),
}, '没有同步地址缓存索引')

const missed = cases.filter(([, ok]) => !ok)

console.log('=== sim-url-cache ===\n')
let failed = 0
const realReasons = invariants(REAL)
if (realReasons.length) {
  console.error(`FAIL  播放地址缓存契约未通过（${realReasons.length} 项）：`)
  for (const r of realReasons) console.error(`        - ${r}`)
  failed += 1
} else {
  console.log('PASS  默认开启 + 存量迁移 + TTL/上限/索引 + 内存交接 全部就位')
}

console.log('\n[行为模型]')
for (const [name, ok] of models) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`)
if (failedModels.length) failed += 1

console.log('\n[反例自检]')
for (const [name, ok, detail] of cases) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name} —— ${detail}`)
if (missed.length) failed += 1

console.log(`\n结果：${failed === 0 ? 'ALL PASS' : 'FAILED'}（不变量 ${realReasons.length ? '0/1' : '1/1'}；行为模型 ${models.length - failedModels.length}/${models.length}；反例 ${cases.length - missed.length}/${cases.length}）`)
process.exit(failed === 0 ? 0 : 1)
