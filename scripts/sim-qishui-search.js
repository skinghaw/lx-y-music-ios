/**
 * sim-qishui-search.js
 *
 * 「搜索 / 换源里能选汽水音乐」契约（2026-11-15 用户需求）。
 *
 * 需求原文：「在搜索里面选择匹配汽水音乐源，以及播放的时候平台也能选择汽水音乐平台」。
 *
 * 背景约束（很容易改错的地方）：
 *   汽水（qs）的平台入口是 2026-10-16 用户**主动要求下线**的（推荐页平台按钮、榜单页胶囊、
 *   歌单页平台…）。本次只需要它出现在「搜索」和「换源面板」里，不能顺手把
 *   `musicSdk.sources.sources` 里的入口加回去 —— 那会把当初关掉的 6 处 UI 一起复活。
 *
 * 另一条事实：汽水不提供明文播放地址（`/luna/h5/seo_track` 只有试听片段），
 * 因此「选汽水播放」= 用汽水元信息去匹配其它平台取链。搜索能出结果、
 * 换源面板能给页签，链路就成立。
 *
 * 断言：
 *   A. qs 注册了 musicSearch（否则搜索页/换源面板永远拿不到候选）
 *   B. qs **不在** `sources.sources` 平台入口枚举里（只进搜索源）
 *   C. 搜索源列表与设置默认值 / 老用户迁移都包含 qs
 *   D. 换源面板平台页签顺序包含 qs
 *   E. 链接直达：支持 track_id / 分享链接解析（关键词接口被风控时的兜底）
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const FILES = {
  sdkIndex: 'src/utils/musicSdk/index.js',
  qishuiIndex: 'src/utils/musicSdk/qishui/index.js',
  qishuiSearch: 'src/utils/musicSdk/qishui/search.js',
  searchState: 'src/store/search/music/state.ts',
  defaultSetting: 'src/config/defaultSetting.ts',
  setting: 'src/config/setting.ts',
  playSourcePanel: 'src/screens/PlayDetail/components/PlaySourcePanel.tsx',
  searchSourceFilter: 'src/screens/Home/Views/Setting/settings/Search/SearchSourceFilter.tsx',
  messages: 'src/lang/zh-cn.json',
  toggleCache: 'src/utils/data/toggleSourceCache.ts',
  playerCore: 'src/core/player/player.ts',
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((line) => line.replace(/\/\/.*$/, '')).join('\n')
const REAL = Object.fromEntries(Object.entries(FILES).map(([k, rel]) => [k, read(rel)]))

/** 解析 `sources.sources` 数组里的平台 id（只取未注释的真实条目） */
const enabledPlatformIds = (src) => {
  const body = stripComments(src)
  const start = body.indexOf('sources: [')
  const end = body.indexOf('\n  ]', start)
  const slice = start < 0 || end < 0 ? '' : body.slice(start, end)
  return [...slice.matchAll(/id:\s*'([a-z0-9_]+)'/g)].map((m) => m[1])
}

const invariants = (files) => {
  const reasons = []
  const messages = JSON.parse(files.messages)

  // A. qs 有搜索能力
  if (!/musicSearch,/.test(files.qishuiIndex)) {
    reasons.push('qishui/index.js 没有挂 musicSearch（搜索页与换源面板都拿不到汽水）')
  }
  if (!/async search\(str, page = 1, limit\)/.test(files.qishuiSearch)) {
    reasons.push('qishui/search.js 缺 search(str, page, limit) 实现')
  }
  if (!/source: 'qs'/.test(files.qishuiSearch)) {
    reasons.push('qishui/search.js 返回值没有标记 source: qs（结果会被算到别的平台）')
  }

  // B. 不得把平台入口加回来
  const platforms = enabledPlatformIds(files.sdkIndex)
  if (platforms.includes('qs')) {
    reasons.push('musicSdk.sources.sources 里又出现了 qs（会把 2026-10-16 下线的平台入口一起复活）')
  }
  if (!/searchSourceIds\.push\('qs'\)/.test(files.sdkIndex)) {
    reasons.push('searchMusic 没有把 qs 并入跨平台搜索（换源/封面匹配拿不到汽水）')
  }

  // C. 搜索源列表 / 默认值 / 老用户迁移
  if (!/const EXTRA_SEARCH_SOURCES: LX\.OnlineSource\[\] = \['qs'\]/.test(files.searchState)) {
    reasons.push('store/search/music/state.ts 没有把 qs 补进搜索源列表（搜索页看不到汽水页签）')
  }
  if (!/search\.enabledSources': \{[^}]*qs: true/.test(files.defaultSetting)) {
    reasons.push('defaultSetting 的 search.enabledSources 缺 qs（会被 enabledSources 过滤掉）')
  }
  if (!/enabledSources\.qs === undefined/.test(files.setting)) {
    reasons.push('setting.ts 没有给老用户补齐 search.enabledSources.qs（升级后搜索页仍看不到汽水）')
  }
  if (!/source_qs/.test(files.searchSourceFilter)) {
    reasons.push('搜索设置「启用搜索平台」列表里没有汽水开关')
  }
  if (!messages.source_qs) {
    reasons.push('zh-cn.json 缺 source_qs 词条（搜索页平台名会显示空）')
  }

  // D. 换源面板页签
  if (!/SOURCE_ORDER[^\n]*'qs'/.test(files.playSourcePanel)) {
    reasons.push('PlaySourcePanel 的平台页签顺序没有 qs（汽水结果不会显示/排序错乱）')
  }

  // E. 链接直达兜底
  if (!/track_id=\(\\d\+\)/.test(files.qishuiSearch) || !/seo_track/.test(files.qishuiSearch)) {
    reasons.push('qishui/search.js 缺「链接 / track_id → seo_track」直达兜底（关键词接口被风控时搜不到）')
  }
  if (!/resolveShareTrackId/.test(files.qishuiSearch)) {
    reasons.push('qishui/search.js 缺汽水分享短链解析')
  }

  // F. 不能拖慢其它平台：候选组合有上限、失败后进冷却
  const variantCount = (files.qishuiSearch.match(/\{ host: 'https:\/\//g) ?? []).length
  if (variantCount === 0 || variantCount > 2) {
    reasons.push(`关键词搜索候选组合数量异常（${variantCount} 个）：风控时会把一次聚合搜索拖到几十秒，最多 2 个`)
  }
  if (!/keywordCooldownUntil/.test(files.qishuiSearch)) {
    reasons.push('关键词搜索失败后没有冷却（每次搜索都要重试全部候选，白等超时）')
  }

  // G. 汽水不得进入「自动匹配 / 自动换源」候选（2026-11-16 真机回归）
  //    汽水只有元信息、没有明文播放地址，被自动链选中后只能再走一遍跨平台匹配，
  //    表现就是「卡在缓冲中来回换、不出声」。只允许出现在用户主动的入口：
  //    搜索页页签、播放页换源面板列表。
  const sdk = stripComments(files.sdkIndex)
  const findMusicAt = sdk.indexOf('export const findMusic')
  const filterAt = findMusicAt < 0 ? -1 : sdk.indexOf(".filter((item) => item?.source !== 'qs')", findMusicAt)
  if (findMusicAt < 0 || filterAt < 0) {
    reasons.push('findMusic 没有排除汽水候选（自动换源会挑到汽水 → 卡在缓冲中不切换）')
  }

  // H. 汽水不得被当成「换源成功」记录下来
  const tcache = stripComments(files.toggleCache)
  if (!/if \(toggled\.source === 'qs'\) return/.test(tcache)) {
    reasons.push('toggleSourceCache 允许把汽水写成换源结果（之后每次取链都会命中它，卡缓冲）')
  }
  if (!/entry\.toggled\.source === 'qs'\) continue/.test(tcache)) {
    reasons.push('toggleSourceCache 载入时没有丢弃旧的汽水记录（坏缓存会一直生效）')
  }
  if (!/metaToggle\?\.source === 'qs'/.test(stripComments(files.playerCore))) {
    reasons.push('取链时没有忽略歌单里存着的「换到汽水」记录（会一直用汽水取链）')
  }

  return reasons
}

// ---------------------------------------------------------------------------
// 行为模型：搜索参数与结果的组装
// ---------------------------------------------------------------------------
const buildCursor = (page, limit) => String(Math.max(0, page - 1) * limit)
const models = [
  ['第 1 页游标为 0', buildCursor(1, 30) === '0'],
  ['第 2 页游标按 limit 递增', buildCursor(2, 30) === '30'],
  ['非法页码（0 / 负数）不产生负游标', buildCursor(0, 30) === '0' && buildCursor(-3, 30) === '0'],
  ['track_id 链接可解析', /[?&]track_id=(\d+)/.test('https://music.douyin.com/qishui/share/track?track_id=7261863681808599080')],
  ['纯数字 ID 可解析', /^\s*(\d{10,})\s*$/.test(' 7261863681808599080 ')],
  ['普通歌名不会被当成 ID', !/^\s*(\d{10,})\s*$/.test('晴天 周杰伦') && !/[?&]track_id=(\d+)/.test('晴天 周杰伦')],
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

checkCase('顺手把汽水平台入口加回枚举（会复活 6 处已下线 UI）', {
  sdkIndex: tamper(REAL.sdkIndex, "      id: 'bilibili',", "      id: 'bilibili',\n    },\n    {\n      name: '汽水音乐',\n      id: 'qs',"),
}, '又出现了 qs')

checkCase('qs 没挂 musicSearch（搜索页空白）', {
  qishuiIndex: tamper(REAL.qishuiIndex, '  musicSearch,\n', ''),
}, '没有挂 musicSearch')

checkCase('搜索源没补 qs（搜索页没有汽水页签）', {
  searchState: tamper(REAL.searchState, "const EXTRA_SEARCH_SOURCES: LX.OnlineSource[] = ['qs']", 'const EXTRA_SEARCH_SOURCES: LX.OnlineSource[] = []'),
}, '没有把 qs 补进搜索源列表')

checkCase('老用户迁移漏了（升级后仍看不到汽水）', {
  setting: tamper(REAL.setting, 'enabledSources.qs === undefined', 'enabledSources.qs === true'),
}, '没有给老用户补齐')

checkCase('换源面板页签漏了 qs', {
  playSourcePanel: tamper(REAL.playSourcePanel, "'bilibili', 'qs']", "'bilibili']"),
}, '平台页签顺序没有 qs')

checkCase('自动换源不再排除汽水（回归：卡缓冲不切换）', {
  sdkIndex: tamper(REAL.sdkIndex, ".filter((item) => item?.source !== 'qs')", ''),
}, '自动换源会挑到汽水')

checkCase('把汽水写成换源成功结果（回归：每次取链都命中坏缓存）', {
  toggleCache: tamper(REAL.toggleCache, "  if (toggled.source === 'qs') return\n", ''),
}, '允许把汽水写成换源结果')

const missed = cases.filter(([, ok]) => !ok)

console.log('=== sim-qishui-search ===\n')
console.log('[源码不变量]')
const realReasons = invariants(REAL)
if (!realReasons.length) console.log('  PASS 汽水搜索 / 搜索源 / 换源页签 / 链接直达 全部就位')
else realReasons.forEach((r) => console.log('  FAIL ' + r))

console.log('\n[行为模型]')
for (const [name, ok] of models) console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}`)

console.log('\n[反例自检]')
for (const [name, ok, detail] of cases) console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name} —— ${detail}`)

const failed = realReasons.length + failedModels.length + missed.length
console.log(`\n结果：${failed ? `有 ${failed} 项失败` : 'ALL PASS'}（不变量 ${realReasons.length === 0 ? '1/1' : '有失败'}；行为模型 ${models.length - failedModels.length}/${models.length}；反例 ${cases.length - missed.length}/${cases.length}）`)
process.exit(failed ? 1 : 0)
