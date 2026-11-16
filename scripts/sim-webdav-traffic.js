/**
 * sim-webdav-traffic.js
 *
 * WebDAV 同步的「上传/下载流量」契约（2026-11-16 用户反馈：半个月 1G 上传流量）。
 *
 * 原来的三处浪费：
 *   1) `uploadLxBackupSnapshot()` **每次同步都无条件上传**一份全量「落雪格式」快照；
 *   2) `triggerWebDAVSync` 一进来就 `downloadFile(playlists.json)` 下载全文，
 *      只为了看一眼 `lastModified`（歌单大的话每次几 MB 下行）；
 *   3) `uploadLists` 每次全量 PUT 整份歌单，哪怕只改一首歌；配合 3 秒防抖，
 *      批量拖拽会连续触发多次全量上传。
 *
 * 现在的四条不变量：
 *   A. 上传前算内容指纹，相同就跳过 PUT（`uploadIfChanged`）；
 *   B. 用 PROPFIND（getStat）拿远端指纹，指纹没变**不下载全文**；
 *   C. 落雪快照 24h 最多一次（手动同步强制）；
 *   D. 歌单改动防抖 15s（原 3s）。
 *
 * 运行：node scripts/sim-webdav-traffic.js
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const FILE = 'src/core/sync/webdavSync.ts'

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((line) => line.replace(/\/\/.*$/, '')).join('\n')
const REAL = { sync: read(FILE) }

const invariants = (files) => {
  const reasons = []
  const sync = stripComments(files.sync)

  // A. 内容指纹去重
  if (!/const uploadIfChanged = async\(/.test(sync)) {
    reasons.push('没有 uploadIfChanged（上传前不去重，内容没变也照样 PUT）')
  }
  if (!/syncState\.uploaded\[path\] === hash/.test(sync)) {
    reasons.push('uploadIfChanged 没有比较上次上传的内容指纹（去重失效）')
  }
  if (!/const hashContent = \(content: string\): string =>/.test(sync)) {
    reasons.push('没有内容指纹函数 hashContent')
  }

  // 所有上传都必须经过 uploadIfChanged；只允许函数内部出现一次裸 uploadFile
  const uploadFileCount = (sync.match(/webdav\.uploadFile\(/g) || []).length
  if (uploadFileCount > 1) {
    reasons.push(`仍有 ${uploadFileCount - 1} 处绕过 uploadIfChanged 的裸 uploadFile（内容没变也会重传）`)
  }

  // B. 下载前先 stat（只看 triggerWebDAVSync 内部：手动「下载歌单」当然要下载）
  const triggerAt = sync.indexOf('export async function triggerWebDAVSync')
  const triggerBody = triggerAt < 0 ? '' : sync.slice(triggerAt)
  const statAt = triggerBody.indexOf('const remoteStat = await webdav.getStat(remoteListsPath)')
  const downloadAt = triggerBody.indexOf('webdav.downloadFile(remoteListsPath)')
  if (statAt < 0) {
    reasons.push('triggerWebDAVSync 没有先 getStat（每次同步都下载整份歌单）')
  } else if (downloadAt >= 0 && statAt > downloadAt) {
    reasons.push('getStat 出现在 downloadFile 之后（仍然会先下载全文）')
  }
  if (!/remoteFileFingerprint/.test(sync)) {
    reasons.push('没有远端指纹（size + mtime）比较')
  }
  if (!/!remoteChanged && !localDirty/.test(sync)) {
    reasons.push('缺少「远端未变 + 本地无改动 → 直接跳过」的快捷路径')
  }
  if (!/!remoteChanged\) \{\n\s+webDAVLog\.info\('\[Sync\] 远端未变化、本地有改动，直接上传（不下载全文）'\)/.test(sync)) {
    reasons.push('缺少「远端未变 + 本地有改动 → 不下载直接上传」的路径')
  }

  // C. 快照节流
  if (!/LX_SNAPSHOT_MIN_INTERVAL = 24 \* 60 \* 60 \* 1000/.test(sync)) {
    reasons.push('落雪快照没有上传间隔限制（每次同步都传一份全量快照）')
  }
  if (!/async function uploadLxBackupSnapshot\(force = false\)/.test(sync)) {
    reasons.push('uploadLxBackupSnapshot 没有 force 参数（手动同步无法强制刷新快照）')
  }
  if (!/syncState\.lxSnapshotAt/.test(sync)) {
    reasons.push('落雪快照没有记录上次上传时间（节流无法生效）')
  }

  // D. 防抖
  if (!/LISTS_SYNC_DEBOUNCE/.test(sync)) {
    reasons.push('歌单改动防抖仍是写死的 3s（批量操作会连续触发多次全量同步）')
  }
  if (!/}, LISTS_SYNC_DEBOUNCE\)/.test(sync)) {
    reasons.push('debouncedSync 没有使用 LISTS_SYNC_DEBOUNCE')
  }

  return reasons
}

// ---------------------------------------------------------------------------
// 行为模型
// ---------------------------------------------------------------------------
const hash = (str) => {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return `${(h >>> 0).toString(36)}-${str.length}`
}

const makeUploader = () => {
  const uploaded = {}
  const puts = []
  return {
    puts,
    uploadIfChanged(p, content, force = false, fp) {
      const key = hash(fp ?? content)
      if (!force && uploaded[p] === key) return false
      puts.push(p)
      uploaded[p] = key
      return true
    },
  }
}

const models = []
{
  const u = makeUploader()
  u.uploadIfChanged('/l/playlists.json', '{"a":1}')
  const second = u.uploadIfChanged('/l/playlists.json', '{"a":1}')
  models.push(['内容没变不重复上传', second === false && u.puts.length === 1])
}
{
  const u = makeUploader()
  u.uploadIfChanged('/l/playlists.json', '{"a":1}')
  u.uploadIfChanged('/l/playlists.json', '{"a":2}')
  models.push(['内容变了正常上传', u.puts.length === 2])
}
{
  const u = makeUploader()
  u.uploadIfChanged('/l/playlists.json', '{"a":1}')
  const forced = u.uploadIfChanged('/l/playlists.json', '{"a":1}', true)
  models.push(['强制上传（手动同步/冲突覆盖）仍会 PUT', forced === true && u.puts.length === 2])
}
{
  // lastModified 每次都变，但内容部分不变 → 仍应跳过
  const u = makeUploader()
  u.uploadIfChanged('/l/x.json', '{"lastModified":1,"data":[1]}', false, '{"data":[1]}')
  const second = u.uploadIfChanged('/l/x.json', '{"lastModified":2,"data":[1]}', false, '{"data":[1]}')
  models.push(['只变时间戳不算内容变化（否则去重等于没做）', second === false])
}
{
  // 远端指纹：size-mtime 相同 = 远端没变 = 不用下载
  const fp = (size, mtime) => `${size}-${mtime}`
  const shouldDownload = (remote, lastSeen) => remote !== lastSeen
  models.push(['远端指纹未变则不下载全文', shouldDownload(fp(2048, 1000), fp(2048, 1000)) === false])
  models.push(['远端指纹变化才下载', shouldDownload(fp(2048, 2000), fp(2048, 1000)) === true])
}
{
  const DAY = 24 * 60 * 60 * 1000
  const shouldSnapshot = (lastAt, now, force) => force || !lastAt || now - lastAt >= DAY
  models.push(['落雪快照 24 小时内不重复上传', shouldSnapshot(1000, 1000 + 60 * 1000, false) === false])
  models.push(['超过 24 小时自动上传一次', shouldSnapshot(1000, 1000 + DAY + 1, false) === true])
  models.push(['手动同步强制上传快照', shouldSnapshot(1000, 1000 + 1000, true) === true])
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

checkCase('去掉内容指纹去重（每次同步都全量 PUT）', {
  sync: tamper(REAL.sync, 'if (!force && syncState.uploaded[path] === hash) {', 'if (false) {'),
}, '没有比较上次上传的内容指纹')

checkCase('退回「一进来就下载全文」', {
  sync: tamper(REAL.sync, 'const remoteStat = await webdav.getStat(remoteListsPath).catch(() => null)', 'const remoteStat = null'),
}, '没有先 getStat')

checkCase('快照退回每次都传', {
  sync: tamper(REAL.sync, 'const LX_SNAPSHOT_MIN_INTERVAL = 24 * 60 * 60 * 1000', 'const LX_SNAPSHOT_MIN_INTERVAL = 0'),
}, '落雪快照没有上传间隔限制')

checkCase('防抖退回 3 秒', {
  sync: tamper(REAL.sync, '}, LISTS_SYNC_DEBOUNCE)', '}, 3000)'),
}, '没有使用 LISTS_SYNC_DEBOUNCE')

checkCase('绕过 uploadIfChanged 直接 PUT', {
  sync: tamper(
    REAL.sync,
    '  const uploaded = await uploadIfChanged(path, JSON.stringify(dataObject), force, fingerprintSource)',
    '  const uploaded = true\n  await webdav.uploadFile(path, JSON.stringify(dataObject))',
  ),
}, '绕过 uploadIfChanged')

const missed = cases.filter(([, ok]) => !ok)

console.log('=== sim-webdav-traffic ===\n')
let failed = 0
const realReasons = invariants(REAL)
if (realReasons.length) {
  console.error(`FAIL  WebDAV 流量契约未通过（${realReasons.length} 项）：`)
  for (const r of realReasons) console.error(`        - ${r}`)
  failed += 1
} else {
  console.log('PASS  内容指纹去重 + PROPFIND 前置 + 快照节流 + 15s 防抖 全部就位')
}

console.log('\n[行为模型]')
for (const [name, ok] of models) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}`)
if (failedModels.length) failed += 1

console.log('\n[反例自检]')
for (const [name, ok, detail] of cases) console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name} —— ${detail}`)
if (missed.length) failed += 1

console.log(`\n结果：${failed === 0 ? 'ALL PASS' : 'FAILED'}（不变量 ${realReasons.length ? '0/1' : '1/1'}；行为模型 ${models.length - failedModels.length}/${models.length}；反例 ${cases.length - missed.length}/${cases.length}）`)
process.exit(failed === 0 ? 0 : 1)
