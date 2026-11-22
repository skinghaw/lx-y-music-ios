/**
 * sim-download-feedback.js
 *
 * 「下载要有可见反馈 + 可选音质」契约（2026-11-22 用户反馈）。
 *
 * ## 需求
 *
 * 用户原话：下载提示几乎没有，只有成功时一个小勾；希望能看到下载进度
 * （侧边小竖条 / 顶上小横条 + 进度）；另外希望点下载时能先选音质（可开关）。
 *
 * ## 事实（改动前）
 *
 * - 进度反馈只有一个 `components/DownloadBall`（右下角圆环），它挂在 `screens/Home`。
 *   而播放页 / 歌单页 / 设置详情都是 RNN 原生 push 页，会把 Home 整个视图树盖住 ——
 *   用户在这些页面点下载，圆环根本不在窗口上。这就是「提示几乎没有」的根因。
 * - 唯一的即时反馈是 `addTask` 里一条 2 秒 toast，且音质固定取 `download.quality`。
 *
 * ## 本次契约
 *
 * ① 进度浮层必须是 **RNN overlay**（任何页面可见），透明背景 + 不拦截外部触摸；
 * ② `addTask` 必须触发它（所有下载入口都汇到这里）；
 * ③ 单曲下载必须受 `download.askQuality` 控制是否先弹音质选择，批量下载不弹；
 * ④ 进度聚合：全部完成时收敛到 100%，越界 percent 要 clamp；
 * ⑤ 设置页要有对应开关，i18n 词条齐全。
 *
 * 运行：node scripts/sim-download-feedback.js
 */

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')

const FILES = {
  defaultSetting: 'src/config/defaultSetting.ts',
  download: 'src/core/download.ts',
  downloadProgress: 'src/core/downloadProgress.ts',
  downloadQuality: 'src/core/downloadQuality.ts',
  registerScreens: 'src/navigation/registerScreens.tsx',
  screenNames: 'src/navigation/screenNames.ts',
  progressOverlay: 'src/navigation/components/DownloadProgress.tsx',
  qualityModal: 'src/navigation/components/DownloadQualityModal.tsx',
  settingsIndex: 'src/screens/Home/Views/Setting/settings/Download/index.tsx',
  askQualitySetting: 'src/screens/Home/Views/Setting/settings/Download/IsAskQuality.tsx',
  messages: 'src/lang/zh-cn.json',
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .map((line) => line.replace(/\/\/.*$/, ''))
  .join('\n')

/** 取出一个函数的函数体（按大括号配平），找不到返回 '' */
const extractFunctionBody = (src, signatureRegex) => {
  const match = signatureRegex.exec(src)
  if (!match) return ''
  const start = src.indexOf('{', match.index + match[0].length - 1)
  if (start < 0) return ''
  let depth = 0
  for (let i = start; i < src.length; i++) {
    const ch = src[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return src.slice(start, i + 1)
    }
  }
  return ''
}

const REQUIRED_I18N_KEYS = [
  'setting_download_ask_quality',
  'setting_download_ask_quality_tip',
  'download_quality_modal_title',
  'download_progress_downloading',
  'download_progress_downloading_multi',
  'download_progress_completed',
]

const invariants = (files) => {
  const reasons = []

  const real = Object.fromEntries(
    Object.entries(files).map(([k, v]) => [k, stripComments(v)]),
  )

  // ① 默认值：askQuality 必须存在且默认开（用户抱怨「提示几乎没有」，默认关等于没做）
  if (!/'download\.askQuality':\s*true/.test(real.defaultSetting)) {
    reasons.push("defaultSetting 缺 'download.askQuality': true（默认关闭 = 用户点下载仍无音质选择）")
  }

  // ② 进度浮层：注册 + 透明 + 不拦截外部触摸
  if (!/DOWNLOAD_PROGRESS_SCREEN/.test(real.registerScreens) ||
    !/registerComponent\(DOWNLOAD_PROGRESS_SCREEN/.test(real.registerScreens)) {
    reasons.push('registerScreens 未注册 DOWNLOAD_PROGRESS_SCREEN')
  }
  if (!/registerComponent\(DOWNLOAD_QUALITY_MODAL/.test(real.registerScreens)) {
    reasons.push('registerScreens 未注册 DOWNLOAD_QUALITY_MODAL')
  }
  if (!/componentBackgroundColor:\s*'transparent'/.test(real.downloadProgress)) {
    reasons.push('downloadProgress 的 overlay 未设 componentBackgroundColor 透明（会盖住整个 App）')
  }
  if (!/interceptTouchOutside:\s*false/.test(real.downloadProgress)) {
    reasons.push('downloadProgress 的 overlay 未设 interceptTouchOutside: false（会挡住整页触摸）')
  }

  // ③ addTask 必须触发浮层（所有下载入口都汇到这里）
  const addTaskBody = extractFunctionBody(real.download, /export const addTask\s*=/)
  if (!addTaskBody) {
    reasons.push('download.ts 里找不到 addTask 函数')
  } else if (!/showDownloadProgress\(/.test(addTaskBody)) {
    reasons.push('addTask 未调用 showDownloadProgress（下载时不会有任何进度浮层）')
  }

  // ④ 单曲下载必须受 askQuality 控制，且批量下载不得进入弹窗分支
  const downloadMusicBody = extractFunctionBody(real.download, /export const downloadMusic\s*=/)
  if (!downloadMusicBody) {
    reasons.push('download.ts 里找不到 downloadMusic 函数')
  } else {
    if (!/download\.askQuality/.test(downloadMusicBody)) {
      reasons.push('downloadMusic 未读取 download.askQuality（开关无效）')
    }
    if (!/showDownloadQualityModal\(/.test(downloadMusicBody)) {
      reasons.push('downloadMusic 未调用 showDownloadQualityModal（点下载不会弹音质选择）')
    }
  }
  // batchDownload 必须仍然直接 addTask，不能弹窗
  const batchBody = extractFunctionBody(real.download, /export const batchDownload\s*=/)
  if (batchBody && /showDownloadQualityModal\(/.test(batchBody)) {
    reasons.push('batchDownload 里出现了 showDownloadQualityModal（几十首会连弹几十次）')
  }

  // ⑤ 弹窗必须真的能下单（否则选了音质没反应，比不弹更糟）
  if (!/downloadMusicWithQuality\(/.test(real.qualityModal)) {
    reasons.push('DownloadQualityModal 未调用 downloadMusicWithQuality（选了音质不会真的开始下载）')
  }
  if (!/dismissDownloadQualityModal\(/.test(real.qualityModal)) {
    reasons.push('DownloadQualityModal 不会关闭自己（选完音质弹窗不会消失）')
  }

  // ⑥ 进度聚合必须收敛：全部完成时 percent 为 1，且对越界值做 clamp
  if (!/isAllDone\s*\?\s*1/.test(real.progressOverlay)) {
    reasons.push('DownloadProgress 未在「全部完成」时把进度收敛到 1（失败任务会停在 30%~40%）')
  }
  if (!/clamp01\(/.test(real.progressOverlay)) {
    reasons.push('DownloadProgress 未对 percent 做 clamp01（原生回调可能越界，进度条会画过头）')
  }

  // ⑦ 设置页必须有开关，且词条齐全
  if (!/<IsAskQuality\s*\/>/.test(real.settingsIndex)) {
    reasons.push('下载设置页未挂载 <IsAskQuality />（用户找不到开关）')
  }
  if (!/'download\.askQuality'/.test(real.askQualitySetting)) {
    reasons.push('IsAskQuality 未读写 download.askQuality')
  }

  const messages = JSON.parse(files.messages)
  const missing = REQUIRED_I18N_KEYS.filter((k) => !(k in messages))
  if (missing.length) {
    reasons.push(`zh-cn.json 缺词条：${missing.join(', ')}`)
  }

  return reasons
}

/**
 * 行为模型：复刻 DownloadProgress 的进度聚合，验证数值语义。
 * 返回 true/false 由断言决定，不依赖 React。
 */
const aggregate = (tasks) => {
  const FINISHED = ['completed', 'error', 'paused']
  const clamp01 = (n) => (n < 0 ? 0 : n > 1 ? 1 : n)
  let finished = 0
  let sum = 0
  let total = 0
  for (const t of tasks) {
    total++
    if (FINISHED.includes(t.status)) {
      finished++
      sum += 1
    } else {
      const raw = Number(t.percent)
      sum += clamp01((Number.isFinite(raw) ? raw : 0) / 100)
    }
  }
  if (total === 0) return { total: 0, finished: 0, percent: 0, isAllDone: false }
  const isAllDone = finished === total
  return { total, finished, percent: isAllDone ? 1 : clamp01(sum / total), isAllDone }
}

const behaviorCases = () => {
  const cases = []
  const near = (a, b) => Math.abs(a - b) < 1e-9

  {
    const r = aggregate([{ status: 'downloading', percent: 50 }])
    cases.push(['单任务 50% → 0.5', near(r.percent, 0.5) && !r.isAllDone])
  }
  {
    const r = aggregate([
      { status: 'completed', percent: 100 },
      { status: 'downloading', percent: 50 },
    ])
    cases.push(['1 完成 + 1 半 → 0.75', near(r.percent, 0.75) && !r.isAllDone && r.finished === 1])
  }
  {
    // 失败任务 percent 停在 30%，但已结束：必须画满，否则「勾已完成、条只走一半」
    const r = aggregate([
      { status: 'completed', percent: 100 },
      { status: 'error', percent: 30 },
    ])
    cases.push(['全部结束（含失败停在 30%）→ 收敛到 1', near(r.percent, 1) && r.isAllDone])
  }
  {
    const r = aggregate([{ status: 'downloading', percent: 150 }])
    cases.push(['越界 150% → clamp 到 1', near(r.percent, 1)])
  }
  {
    const r = aggregate([{ status: 'downloading', percent: -20 }])
    cases.push(['负值 → clamp 到 0', near(r.percent, 0)])
  }
  {
    const r = aggregate([{ status: 'downloading', percent: NaN }])
    cases.push(['非法 percent → 当 0', near(r.percent, 0)])
  }
  {
    const r = aggregate([])
    cases.push(['空列表 → 不显示', r.total === 0 && !r.isAllDone])
  }
  {
    const r = aggregate([{ status: 'paused', percent: 40 }])
    cases.push(['暂停算结束（不阻塞关闭）', r.isAllDone && near(r.percent, 1)])
  }

  return cases
}

const counterExamples = (files) => {
  const cases = []

  // 反例 1：删掉 addTask 里的 showDownloadProgress → 必须报错
  {
    const patched = { ...files }
    patched.download = files.download.replace(/^\s*showDownloadProgress\(\)\s*$/m, '')
    const reasons = invariants(patched)
    cases.push(['删掉 addTask 的 showDownloadProgress 会被抓到',
      reasons.some((r) => r.includes('addTask 未调用 showDownloadProgress'))])
  }

  // 反例 2：把 askQuality 默认值改成 false → 必须报错
  {
    const patched = { ...files }
    patched.defaultSetting = files.defaultSetting.replace(/'download\.askQuality':\s*true/, "'download.askQuality': false")
    const reasons = invariants(patched)
    cases.push(['askQuality 默认值被改成 false 会被抓到',
      reasons.some((r) => r.includes('askQuality') && r.includes('true'))])
  }

  // 反例 3：overlay 改成拦截外部触摸 → 必须报错
  // 注意用 g 标志：文件头部的 JSDoc 里也出现了 `interceptTouchOutside: false` 这段字面量，
  // 不加 g 会只替换注释、代码仍是 false，反例就成了「假通过」。
  {
    const patched = { ...files }
    patched.downloadProgress = files.downloadProgress.replace(
      /interceptTouchOutside:\s*false/g,
      'interceptTouchOutside: true',
    )
    const reasons = invariants(patched)
    cases.push(['overlay 拦截外部触摸会被抓到',
      reasons.some((r) => r.includes('interceptTouchOutside'))])
  }

  // 反例 4：批量下载也弹窗 → 必须报错
  {
    const patched = { ...files }
    patched.download = files.download.replace(
      /(export const batchDownload\s*=[\s\S]*?toast\(`准备添加)/,
      '$1\n  showDownloadQualityModal({})\n',
    )
    const reasons = invariants(patched)
    cases.push(['批量下载弹窗会被抓到',
      reasons.some((r) => r.includes('batchDownload 里出现了 showDownloadQualityModal'))])
  }

  // 反例 5：删掉一条 i18n 词条 → 必须报错
  {
    const patched = { ...files }
    const messages = JSON.parse(files.messages)
    delete messages.download_progress_completed
    patched.messages = JSON.stringify(messages)
    const reasons = invariants(patched)
    cases.push(['缺词条会被抓到',
      reasons.some((r) => r.includes('download_progress_completed'))])
  }

  return cases
}

const main = () => {
  const files = Object.fromEntries(Object.entries(FILES).map(([k, rel]) => [k, read(rel)]))

  const reasons = invariants(files)
  const behavior = behaviorCases()
  const counter = counterExamples(files)

  const behaviorFailed = behavior.filter(([, ok]) => !ok)
  const counterFailed = counter.filter(([, ok]) => !ok)

  for (const [name, ok] of behavior) {
    console.log(`  ${ok ? '✓' : '✗'} 行为：${name}`)
  }
  for (const [name, ok] of counter) {
    console.log(`  ${ok ? '✓' : '✗'} 反例：${name}`)
  }
  if (reasons.length) {
    console.log('\n结构不变量失败：')
    for (const r of reasons) console.log('  ✗ ' + r)
  }

  const ok = reasons.length === 0 && behaviorFailed.length === 0 && counterFailed.length === 0
  console.log(
    `\n结果：${ok ? 'ALL PASS' : 'FAIL'}（不变量 ${reasons.length === 0 ? '1/1' : '0/1'}；` +
    `行为模型 ${behavior.length - behaviorFailed.length}/${behavior.length}；` +
    `反例 ${counter.length - counterFailed.length}/${counter.length}）`,
  )
  process.exit(ok ? 0 : 1)
}

main()
