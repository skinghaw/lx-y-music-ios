/**
 * sim-horizontal-list-menu.js
 *
 * 「iPad 横屏下从歌单移除歌曲失效」契约（2026-11-16 用户反馈）。
 *
 * 现象：竖屏正常，横屏点菜单里的「删除」后那首歌还在。
 *
 * 根因：横屏下「我的」是常驻 master-detail 分栏（NewListUI 的 isHorizontal 分支），
 * 右栏 `<MusicList />` **不带 listId**，挂载时按「持久化的上次选中列表」载入歌曲；
 * 而菜单回调传的是**全局 `listState.activeListId`**：
 *   - `MusicList/index.tsx` 的 showMenu → listId: listState.activeListId
 *   - `List.tsx` 的 handleChange → 也用 activeListId 判断要不要刷新
 * 两者不相等时（`setActiveList` 在「id 没变」时直接 return、连 prevSelectId 都不写），
 * 删除作用在另一张表上、这一屏也不刷新 —— 用户看到的就是「删了没反应」。
 *
 * 修法：一律以「这一屏实际渲染的列表」为准：
 *   A. List 暴露 getListId()（currentListIdRef 优先）；
 *   B. showMenu / handleChange / saveListPosition 全部改用它；
 *   C. 横屏显式把 listId 传给 MusicList；
 *   D. 父级 listId 变化时能重新载入（右栏常驻，不能只在挂载时读一次）；
 *   E. 横屏点左栏时补一条 mylistToggled（setActiveList 早退时不会广播）。
 *
 * 运行：node scripts/sim-horizontal-list-menu.js
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const FILES = {
  list: 'src/screens/Home/Views/Mylist/MusicList/List.tsx',
  musicList: 'src/screens/Home/Views/Mylist/MusicList/index.tsx',
  newListUI: 'src/screens/Home/Views/Mylist/NewListUI.tsx',
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((line) => line.replace(/\/\/.*$/, '')).join('\n')
const REAL = Object.fromEntries(Object.entries(FILES).map(([k, rel]) => [k, read(rel)]))

const invariants = (files) => {
  const reasons = []
  const list = stripComments(files.list)
  const musicList = stripComments(files.musicList)
  const newListUI = stripComments(files.newListUI)

  // A. List 暴露「实际渲染的列表 id」
  if (!/getListId\s*(\(\)\s*:\s*string|:\s*\(\)\s*=>\s*string)/.test(list)) {
    reasons.push('List 没有暴露 getListId()（上层只能继续用全局 activeListId）')
  }
  if (!/getListId\(\)\s*\{\s*return currentListIdRef\.current/.test(list)) {
    reasons.push('getListId() 没有以 currentListIdRef 为准（会退回全局 activeListId）')
  }

  // B. 刷新 / 存位置按实际列表
  if (!/const id = currentListIdRef\.current \|\| listState\.activeListId/.test(list)) {
    reasons.push('handleChange 仍按全局 activeListId 判断（横屏删歌后这一屏不刷新）')
  }
  if (/saveListPosition\(listState\.activeListId/.test(list)) {
    reasons.push('saveListPosition 仍写全局 activeListId（横屏会把滚动位置写到别的歌单）')
  }

  // C. 菜单回调按实际列表
  if (!/listId:\s*listRef\.current\?\.getListId\(\)/.test(musicList)) {
    reasons.push('showMenu 仍传全局 activeListId（删除/添加/移动会作用在别的表上）')
  }

  // D. 横屏显式传 listId + 能响应 listId 变化
  if (!/<MusicList listId=\{/.test(newListUI)) {
    reasons.push('横屏右栏没有把 listId 传给 MusicList（退回持久化的上次选中列表）')
  }
  if (!/prevListIdPropRef/.test(list) || !/loadListRef\.current\?\.\(listId\)/.test(list)) {
    reasons.push('List 只在本挂载时读一次 listId（横屏右栏常驻，换表不生效）')
  }

  // E. 横屏点左栏补广播
  if (!/if \(isHorizontal\) global\.state_event\.mylistToggled\(item\.id\)/.test(newListUI)) {
    reasons.push('横屏点左栏列表时没有补 mylistToggled（setActiveList 早退时右栏不换表）')
  }

  return reasons
}

// ---------------------------------------------------------------------------
// 行为模型：菜单操作的 listId 解析
// ---------------------------------------------------------------------------
const models = []
{
  // 模拟横屏：右栏显示 A，全局 activeListId 是 B
  const resolve = (currentListId, activeListId) => currentListId || activeListId
  models.push(['菜单操作使用「这一屏显示的列表」，不是全局 activeListId', resolve('A', 'B') === 'A'])
}
{
  // 列表还没载入时退回全局值，不能返回空（否则删除会打到空 id 上）
  const resolve = (currentListId, activeListId) => currentListId || activeListId
  models.push(['列表尚未载入时退回 activeListId', resolve('', 'B') === 'B'])
}
{
  // 横屏点左栏：setActiveList 早退（不广播）时必须自己补一次切换
  const simulate = ({ activeEqual, isHorizontal }) => {
    const events = []
    if (!activeEqual) events.push('mylistToggled') // setActiveList 内部广播
    else if (isHorizontal) events.push('mylistToggled') // 我们补的
    return events.length
  }
  models.push(['横屏点在「已激活列表」上也会切换右栏', simulate({ activeEqual: true, isHorizontal: true }) === 1])
}
{
  // 竖屏不需要补（overlay 重新挂载会自己载入），避免重复取数
  const simulate = ({ activeEqual, isHorizontal }) => {
    const events = []
    if (!activeEqual) events.push('mylistToggled')
    else if (isHorizontal) events.push('mylistToggled')
    return events.length
  }
  models.push(['竖屏不重复广播 mylistToggled', simulate({ activeEqual: true, isHorizontal: false }) === 0])
}
{
  // 同一张表被再次点击：只做定位，不重新取整表
  const shouldReload = (currentListId, requested) => currentListId !== requested
  models.push(['点同一张列表不重新载入歌曲', shouldReload('A', 'A') === false])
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

checkCase('菜单回调退回全局 activeListId（本次 bug 原样复现）', {
  musicList: tamper(
    REAL.musicList,
    'listId: listRef.current?.getListId() || listId || listState.activeListId',
    'listId: listState.activeListId',
  ),
}, 'showMenu 仍传全局')

checkCase('handleChange 退回全局 activeListId（删了不刷新）', {
  list: tamper(
    REAL.list,
    'const id = currentListIdRef.current || listState.activeListId',
    'const id = listState.activeListId',
  ),
}, 'handleChange 仍按全局')

checkCase('横屏不传 listId（右栏载入错误的表）', {
  newListUI: tamper(REAL.newListUI, '<MusicList listId={activeListId || openListIdRef.current || undefined} />', '<MusicList />'),
}, '没有把 listId 传给 MusicList')

checkCase('去掉 listId 变化监听（右栏换表不生效）', {
  list: tamper(REAL.list, 'loadListRef.current?.(listId)', 'void listId'),
}, '只在本挂载时读一次')

checkCase('去掉横屏补广播（点左栏右栏不换表）', {
  newListUI: tamper(REAL.newListUI, 'if (isHorizontal) global.state_event.mylistToggled(item.id)', 'void isHorizontal'),
}, '没有补 mylistToggled')

const missed = cases.filter(([, ok]) => !ok)

console.log('=== sim-horizontal-list-menu ===\n')
let failed = 0
const realReasons = invariants(REAL)
if (realReasons.length) {
  console.error(`FAIL  横屏歌单菜单契约未通过（${realReasons.length} 项）：`)
  for (const r of realReasons) console.error(`        - ${r}`)
  failed += 1
} else {
  console.log('PASS  菜单/刷新/滚动位置/换表全部以「这一屏实际渲染的列表」为准')
}

console.log('\n[行为模型]')
for (const [name, ok] of models) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`)
if (failedModels.length) failed += 1

console.log('\n[反例自检]')
for (const [name, ok, detail] of cases) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name} —— ${detail}`)
if (missed.length) failed += 1

console.log(`\n结果：${failed === 0 ? 'ALL PASS' : 'FAILED'}（不变量 ${realReasons.length ? '0/1' : '1/1'}；行为模型 ${models.length - failedModels.length}/${models.length}；反例 ${cases.length - missed.length}/${cases.length}）`)
process.exit(failed === 0 ? 0 : 1)
