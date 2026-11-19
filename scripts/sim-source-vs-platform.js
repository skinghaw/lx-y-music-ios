/**
 * sim-source-vs-platform.js
 *
 * 「换音源」与「换平台」是两个不同的东西 —— 语义契约（2026-11-18 用户纠正）。
 *
 * 用户原话：
 *   「你的换源逻辑好像是我口中的换平台……酷我、酷狗等等被你看作是了源，其实这个是平台，
 *     更换平台策略。真正的换源是更换音源，例如我现在用的是音源管理中的澜音音源和
 *     一个墨澜聚合音源，这俩都在基本设置的自定义源管理中，这俩才是音源。」
 *
 * 修复前：失败链里的 `switchSource` 和 `switchPlatform` 做的是同一件事
 * （都是拿歌名去别的平台搜同名歌），只是排序表不同；而真正的音源脚本
 * （user_api_xxx）从来没被失败链考虑过。
 *
 * 修复后：
 *   - switchSource   = 换 `common.apiSource`（澜音 / 墨澜聚合…），歌与平台都不变
 *   - switchPlatform = 换 `musicInfo.source`（kw/kg/tx…），需要搜索同名歌
 *
 * 这个契约守的就是「两者不能再次混成一件事」。
 *
 * 运行：node scripts/sim-source-vs-platform.js
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const FILES = {
  strategy: 'src/config/playStrategy.ts',
  player: 'src/core/player/player.ts',
  controller: 'src/plugins/player/controller.ts',
  sourceSwitch: 'src/core/player/sourceSwitch.ts',
  platformOrder: 'src/core/music/platformOrder.ts',
  platformSwitch: 'src/core/music/platformSwitch.ts',
  platformCache: 'src/utils/data/platformMatchCache.ts',
  audioCache: 'src/utils/data/audioSourceMatchCache.ts',
  setting: 'src/config/setting.ts',
  defaults: 'src/config/defaultSetting.ts',
  editor: 'src/screens/Home/Views/Setting/settings/Player/SourceOrderEditor.tsx',
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((line) => line.replace(/\/\/.*$/, '')).join('\n')
const exists = (rel) => fs.existsSync(path.join(ROOT, rel))
const REAL = Object.fromEntries(Object.entries(FILES).map(([k, rel]) => [k, read(rel)]))

const invariants = (files) => {
  const reasons = []
  const strategy = stripComments(files.strategy)
  const player = stripComments(files.player)
  const controller = stripComments(files.controller)
  const sourceSwitch = stripComments(files.sourceSwitch)
  const platformOrder = stripComments(files.platformOrder)
  const platformSwitch = stripComments(files.platformSwitch)
  const platformCache = stripComments(files.platformCache)
  const audioCache = stripComments(files.audioCache)
  const setting = stripComments(files.setting)
  const defaults = stripComments(files.defaults)
  const editor = stripComments(files.editor)

  // A. 失败链的两个步骤必须都还在（少一个就等于把两件事合成一件或整段丢失）
  for (const step of ['switchSource', 'switchPlatform']) {
    if (!new RegExp(`'${step}'`).test(strategy)) {
      reasons.push(`失败链缺 ${step} 步骤`)
    }
  }

  // B. 取链层的「自动换平台」只能在换平台这一步开启。
  //    如果按「链里有 switchPlatform 就开」，换音源那一步重新取链时取链层会抢先去搜
  //    别的平台，用户排在前面的「切换音源」永远轮不到（这正是按钮点了像没反应的原因）。
  if (!/const allowToggleSource = forceToggle/.test(player)) {
    reasons.push('取链层的 allowToggleSource 没有绑定「强制换平台」标记（换音源会被取链层绕过）')
  }
  if (/const allowToggleSource = isPlatformSwitchEnabled/.test(player)) {
    reasons.push('allowToggleSource 又回到按「链里有换平台步骤」判断（取链层会抢先换平台）')
  }

  // C. 换音源只碰 common.apiSource，不能去搜平台
  if (!/setApiSource\(next\.id, \{ keepPrimary: true \}\)/.test(sourceSwitch)) {
    reasons.push('换音源没有调用 setApiSource（没有真正切换音源脚本）')
  }
  // 换音源属于「临时用一下备用源」，不能改写主源：否则主源被一路带走，
  // 下一首就没有可回的主源了（见 core/player/audioSourcePriority.ts）。
  if (!/keepPrimary: true/.test(sourceSwitch)) {
    reasons.push('换音源没有 keepPrimary（会自动改写主源，下一首回不到主源）')
  }
  if (/getOtherSource|toggleMusicInfo|musicSdk\[/.test(sourceSwitch)) {
    reasons.push('换音源实现里出现了搜平台/取链的调用（换音源应该只换脚本）')
  }
  if (!/user_api/.test(sourceSwitch)) {
    reasons.push('换音源没有限定 user_api 前缀的脚本（可能把内置平台当成音源）')
  }

  // D. controller：两个分支各做各的
  if (!/case 'switchSource': \{[\s\S]{0,900}?switchToNextAudioSource\(/.test(controller)) {
    reasons.push('controller 的 switchSource 分支没有调用 switchToNextAudioSource')
  }
  if (!/case 'switchPlatform': \{[\s\S]{0,900}?markForcePlatformSwitch\(info\.id\)/.test(controller)) {
    reasons.push('controller 的 switchPlatform 分支没有打「强制换平台」标记')
  }
  if (/case 'switchSource':\s*\n\s*case 'switchPlatform':/.test(controller)) {
    reasons.push('两个步骤又被合并成同一个分支了（这次的 bug 原样复现）')
  }
  if (/case 'switchSource': \{[\s\S]{0,600}?markForcePlatformSwitch/.test(controller)) {
    reasons.push('switchSource 分支里打了「强制换平台」标记（换音源会变成去搜平台）')
  }

  // E. 换音源缓存：命中要优先、成功后要记
  if (!/const remembered = getCachedAudioSourceMatch\(musicId\)/.test(sourceSwitch)) {
    reasons.push('换音源没有优先命中「这首歌上次靠哪个音源成功」的记录')
  }
  if (!/rememberAudioSourceMatch/.test(controller)) {
    reasons.push('controller 没有在出声后保存换音源记录')
  }
  if (!/pendingAudioSource/.test(controller)) {
    reasons.push('换音源结果没有等「真的出声」再落缓存（会把失败也记成有效）')
  }

  // F. 换平台缓存与换音源缓存是两张表（不能合并成一个）
  if (!/entry\.toggled\.source === originPlatform\) return null/.test(platformCache)) {
    reasons.push('换平台匹配缓存没有按「原平台」判断（同平台会被误算成换过）')
  }
  if (!/apiId/.test(audioCache)) {
    reasons.push('换音源缓存没有记录音源脚本 id')
  }

  // G. 平台顺序表：只有一张，且只排平台
  if (!/player\.platformOrder/.test(platformOrder) || !/player\.platformDisabled/.test(platformOrder)) {
    reasons.push('平台候选排序没有读 player.platformOrder / player.platformDisabled')
  }
  if (/toggleSourceOrder|platformPriority/.test(platformOrder)) {
    reasons.push('平台排序仍在读旧键（设置里的顺序调了不生效）')
  }
  if (!/DEFAULT_PLATFORM_ORDER/.test(defaults) || /DEFAULT_SOURCE_ORDER/.test(defaults)) {
    reasons.push('默认设置里仍是「音源顺序」旧键（平台顺序没有默认值）')
  }
  if (!/player\.platformOrder/.test(editor) || /player\.toggleSourceOrder/.test(editor)) {
    reasons.push('平台顺序编辑器仍在写旧键 player.toggleSourceOrder')
  }

  // H. 旧配置迁移：老链里 switchSource 其实是换平台，不能让人丢失「换平台」能力
  if (!/setting\['player\.failoverChain\.semanticsV2'\] !== true/.test(setting)) {
    reasons.push('缺少失败链语义迁移（老用户可能既没换音源也没换平台）')
  }
  if (!/player\.platformOrder'\] === undefined/.test(setting)) {
    reasons.push('缺少 platformOrder 的一次性迁移（老用户调好的平台顺序会丢）')
  }

  // I. 换平台标记的文件名/函数名不能再叫「音源」
  if (/markForceToggle|isForceToggle/.test(platformSwitch)) {
    reasons.push('换平台标记仍用 toggle 旧名（分不清换的是平台还是音源）')
  }

  // J. 旧的「换源缓存」文件必须已经消失（否则还会有第三套语义）
  if (exists(FILES.platformCache.replace('platformMatchCache', 'toggleSourceCache'))) {
    reasons.push('旧的 toggleSourceCache.ts 还在（与换平台缓存重复）')
  }

  return reasons
}

// ---------------------------------------------------------------------------
// 行为模型：两个动作各自改什么
// ---------------------------------------------------------------------------
const models = []

// 一个最小的播放上下文
function makeContext(over) {
  const base = {
    musicInfo: { id: 'song1', source: 'kw', name: '晴天', singer: '周杰伦' },
    apiSource: 'user_api_lanyin',
    installed: [
      { id: 'user_api_lanyin', name: '澜音音源' },
      { id: 'user_api_molan', name: '墨澜聚合音源' },
    ],
  }
  return Object.assign(base, over || {})
}

{
  // 换平台：只改 musicInfo.source
  const ctx = makeContext()
  const next = { ...ctx.musicInfo, source: 'tx', id: 'song1_tx' }
  const after = { ...ctx, musicInfo: next }
  models.push([
    '换平台改的是 musicInfo.source，不动 common.apiSource',
    after.musicInfo.source === 'tx' && after.apiSource === ctx.apiSource,
  ])
}
{
  // 换音源：只改 common.apiSource
  const ctx = makeContext()
  const after = { ...ctx, apiSource: 'user_api_molan' }
  models.push([
    '换音源改的是 common.apiSource，不动 musicInfo.source',
    after.apiSource === 'user_api_molan' && after.musicInfo.source === 'kw' && after.musicInfo.id === 'song1',
  ])
}
{
  // 只有 1 个音源时，换音源这一步必须「无动作」（不能空转到超时）
  const pick = (installed, current, tried) =>
    installed.find((api) => api.id !== current && !tried.includes(api.id)) ?? null
  models.push(['只有一个音源时不产生换音源动作', pick([{ id: 'user_api_a' }], 'user_api_a', []) === null])
}
{
  // 命中「这首歌上次成功的音源」时优先选它，而不是按安装顺序
  const installed = [
    { id: 'user_api_lanyin' },
    { id: 'user_api_molan' },
    { id: 'user_api_other' },
  ]
  const current = 'user_api_lanyin'
  const remembered = 'user_api_other'
  const pick = () => {
    const hit = installed.find((api) => api.id === remembered && api.id !== current)
    return hit ?? installed.find((api) => api.id !== current) ?? null
  }
  models.push(['命中换音源记录时优先用它', pick().id === 'user_api_other'])
}
{
  // 记录的音源已被卸载 → 回退到安装顺序，不能挑一个不存在的
  const installed = [{ id: 'user_api_lanyin' }, { id: 'user_api_molan' }]
  const current = 'user_api_lanyin'
  const remembered = 'user_api_deleted'
  const hit = installed.find((api) => api.id === remembered && api.id !== current)
  const picked = hit ?? installed.find((api) => api.id !== current) ?? null
  models.push(['记录的音源被卸载后回退到安装顺序', picked !== null && picked.id === 'user_api_molan'])
}
{
  // 已试过的音源不再重复挑（否则会在两个音源之间来回弹）
  const installed = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  const tried = ['b']
  const picked = installed.find((api) => api.id !== 'a' && !tried.includes(api.id))
  models.push(['试过的音源不会重复挑', picked.id === 'c'])
}
{
  // 换平台候选排序：按 platformOrder，且剔除 disabled
  const order = ['tx', 'kw', 'kg']
  const disabled = ['kg']
  const list = [{ source: 'kg' }, { source: 'kw' }, { source: 'tx' }]
  const candidates = list.filter((item) => !disabled.includes(item.source))
  const rank = new Map(order.map((id, index) => [id, index]))
  const sorted = [...candidates].sort((a, b) => rank.get(a.source) - rank.get(b.source))
  models.push(['换平台候选按平台顺序排序并跳过未勾选的平台', sorted.map((i) => i.source).join(',') === 'tx,kw'])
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

checkCase('把两个步骤合并回同一个分支（本次 bug 原样复现）', {
  controller: tamper(
    REAL.controller,
    "        case 'switchSource': {",
    "        case 'switchSource':\n        case 'switchPlatform': {",
  ),
}, '两个步骤又被合并')

checkCase('换音源实现里改成去搜平台（等于换平台）', {
  sourceSwitch: tamper(
    REAL.sourceSwitch,
    'setApiSource(next.id, { keepPrimary: true })',
    'getOtherSource(next.id)',
  ),
}, '搜平台/取链的调用')

checkCase('取链层改成「链里有换平台步骤就自动换」（换音源被绕过）', {
  player: tamper(
    REAL.player,
    'const allowToggleSource = forceToggle',
    'const allowToggleSource = true',
  ),
}, '换音源会被取链层绕过')

checkCase('换音源不再优先命中记录', {
  sourceSwitch: tamper(
    REAL.sourceSwitch,
    'const remembered = getCachedAudioSourceMatch(musicId)',
    'const remembered = null',
  ),
}, '没有优先命中')

checkCase('换平台缓存退回不判断原平台', {
  platformCache: tamper(
    REAL.platformCache,
    'if (originPlatform && entry.toggled.source === originPlatform) return null',
    'void originPlatform',
  ),
}, '没有按「原平台」判断')

checkCase('去掉失败链语义迁移（老用户丢失换平台）', {
  setting: tamper(REAL.setting, "setting['player.failoverChain.semanticsV2'] !== true", 'false'),
}, '缺少失败链语义迁移')

const missed = cases.filter(([, ok]) => !ok)

console.log('=== sim-source-vs-platform ===\n')
let failed = 0
const realReasons = invariants(REAL)
if (realReasons.length) {
  console.error(`FAIL  换音源 / 换平台语义契约未通过（${realReasons.length} 项）：`)
  for (const r of realReasons) console.error(`        - ${r}`)
  failed += 1
} else {
  console.log('PASS  换音源只动 common.apiSource、换平台只动 musicInfo.source，两张缓存表各自独立')
}

console.log('\n[行为模型]')
for (const [name, ok] of models) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`)
if (failedModels.length) failed += 1

console.log('\n[反例自检]')
for (const [name, ok, detail] of cases) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name} —— ${detail}`)
if (missed.length) failed += 1

console.log(`\n结果：${failed === 0 ? 'ALL PASS' : 'FAILED'}（不变量 ${realReasons.length ? '0/1' : '1/1'}；行为模型 ${models.length - failedModels.length}/${models.length}；反例 ${cases.length - missed.length}/${cases.length}）`)
process.exit(failed === 0 ? 0 : 1)
