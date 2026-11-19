/**
 * sim-playback-failover.js
 *
 * 「播放失败兜底：能播就播、播不了换源降音质、最后跳下一首（不停播）」契约。
 *
 * 背景（2026-11-09 用户实测）：「我的」歌单里个别歌曲一直显示缓冲中，播放失败策略
 * 完全不生效，手动换源后立刻正常，日志过很久才出现 ERROR。定位到三处结构性缺陷：
 *
 *   ① controller 的加载看门狗每收到一次 buffering/loading 就 clear 后重设 25s，
 *      而引擎卡缓冲时这类事件会反复到来 → 看门狗永不到期，既没有 error（策略机不启动）
 *      也没有刷新，状态条永远停在「缓冲中」；
 *   ② playProgress 的缓冲看门狗把 `playerState.isPlay` 当作「还在播」的判定，但
 *      controller 收到 buffering 会发 app_event.pause() → isPlay 立刻为 false，
 *      看门狗在第一次 tick 就自己退出，「10 轮探测失败 → 跳下一首」永远走不到；
 *   ③ 取播放地址整条链没有任何总时长约束（音质降级 + 找源 12s + 逐平台 15s）。
 *
 * 另外两条产品行为也是本次契约的一部分：
 *   ④ 终态必须是「跳下一首」而不是停在错误上（连续失败上限内）；
 *   ⑤ 播放页的音质/平台徽标要能点：平台→换源面板，音质→音质面板，且音质**默认只改
 *      当前这一首**（旧行为只能改全局设置，听一首歌把所有歌一起换掉）。
 *
 * 运行：node scripts/sim-playback-failover.js
 * 退出码：不变量全过且全部反例被拦下时为 0，否则 1。
 */

const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

const PLAYER = 'src/core/player/player.ts'
const CONTROLLER = 'src/plugins/player/controller.ts'
const PROGRESS = 'src/core/init/player/playProgress.ts'
const BADGE = 'src/screens/PlayDetail/components/SourceQualityBadge.tsx'
const QUALITY_PANEL = 'src/screens/PlayDetail/components/PlayQualityPanel.tsx'
const SOURCE_PANEL = 'src/screens/PlayDetail/components/PlaySourcePanel.tsx'
const VERTICAL = 'src/screens/PlayDetail/Vertical/VerticalNew.tsx'
const HORIZONTAL = 'src/screens/PlayDetail/Horizontal/index.tsx'
const SETTING_PLAYER = 'src/screens/Home/Views/Setting/settings/Player/index.tsx'
const FAILOVER_POLICY = 'src/screens/Home/Views/Setting/settings/Player/FailoverPolicy.tsx'
const DEFAULT_SETTING = 'src/config/defaultSetting.ts'

const slice = (src, startAnchor, endAnchor, fallback = 2500) => {
  const start = src.indexOf(startAnchor)
  if (start < 0) return ''
  const end = src.indexOf(endAnchor, start + startAnchor.length)
  return end < 0 ? src.slice(start, start + fallback) : src.slice(start, end)
}

/**
 * 源码不变量。返回失败原因数组（空 = 全过）。
 * 传入的 files 允许被反例替换成「篡改后的内容」，从而验证断言真的能拦住回归。
 */
const invariants = (files) => {
  const reasons = []

  // ① 加载看门狗不能被重复的引擎事件续命
  // 2026-11-09（第二轮）：起播与取链合并成一颗「等出声」看门狗（guardTimeout），由播放
  // 流程驱动（开始取链 / 资源交给引擎就开表），只有「真的出声」或「用户主动暂停」才关表。
  // 锚点因此从 startLoadingTimeout 换成 armGuard。
  const watchdog = slice(files.controller, 'const armGuard = () => {', 'const clearDelayNextTimeout', 9000)
  if (!watchdog) {
    reasons.push('controller 找不到 armGuard（看门狗被删除？）')
  } else {
    const guardAt = watchdog.indexOf('if (guardTimeout != null) return')
    const clearAt = watchdog.indexOf('clearGuard()')
    if (guardAt < 0) {
      reasons.push('armGuard 缺少 `if (guardTimeout != null) return`：重复 buffering 事件会不断续命，看门狗永不到期')
    } else if (clearAt >= 0 && clearAt < guardAt) {
      reasons.push('armGuard 在「已在计时」判断之前就 clear：等价于每次事件都重置计时')
    }
    // 2026-11-09：两阶段「重取地址 → 跳歌」升级为「按用户排序的失败链逐步推进」。
    // 断言改为：看门狗必须调 runFailoverStep（有下一步就继续等），且整份 controller
    // 必须有 failoverToNext（链走完兜底跳歌），否则会永远停在缓冲。
    if (!watchdog.includes('runFailoverStep')) {
      reasons.push('看门狗没有按失败链推进（runFailoverStep）：只会刷新同一个地址，永远停在缓冲')
    }
    // 「缓冲卡住」与「用户按了暂停」在 playerState.isPlay 上长得一样，看门狗必须能区分
    if (!watchdog.includes('isUserPaused')) {
      reasons.push('看门狗没有区分「用户主动暂停」与「缓冲卡住」：暂停时会被当成失败推进链')
    }
    // 用户要求把「自动切换音源」与「切换平台」都并入这条链
    if (!watchdog.includes("'switchPlatform'")) {
      reasons.push('失败链缺少 switchPlatform 步骤：「切换平台」没有并入可排序的失败处理链')
    }
    if (!files.controller.includes('const failoverToNext =')) {
      reasons.push('controller 缺少 failoverToNext：失败链走完后无法兜底跳下一首')
    }
    if (!files.controller.includes('normalizeFailoverChain')) {
      reasons.push('controller 未使用 normalizeFailoverChain：失败步骤的顺序不可配置（用户要求可自行调整）')
    }
  }

  // ② 缓冲看门狗必须按「引擎真在缓冲」判定，不能按 playerState.isPlay
  const buffering = slice(files.progress, 'const startBuffering = () => {', '// seek 落点确认', 3000)
  if (!buffering) {
    reasons.push('playProgress 找不到 startBuffering')
  } else {
    if (!buffering.includes('!isBufferingHold')) {
      reasons.push('startBuffering 未使用 isBufferingHold 判定缓冲中状态')
    }
    if (buffering.includes('!playerState.isPlay')) {
      reasons.push('startBuffering 仍用 playerState.isPlay 判定：buffering 时 controller 已发 pause（isPlay=false），看门狗会自己退出')
    }
  }

  // ③ 取链必须有总时长上界，且超时不重试整条链
  if (!files.player.includes('withPlayUrlDeadline')) {
    reasons.push('player.ts 缺少 withPlayUrlDeadline：取链无总上界，个别歌会一直卡在「缓冲中」')
  }
  if (!/return withPlayUrlDeadline\(requestUrl, musicInfo(?:, [^)]+)?\)/.test(files.player)) {
    reasons.push('getMusicPlayUrl 没有把整条取链链交给 withPlayUrlDeadline')
  }
  if (!files.player.includes("'player.playUrlTimeout'")) {
    reasons.push('取链上界未读取设置项 player.playUrlTimeout（不可调 = 违背「手动调整策略」）')
  }
  if (!files.player.includes('player__get_url_timeout')) {
    reasons.push('取链超时没有单独的错误标识：会被当成普通失败再整链重试一次，30s 变 60s')
  }

  // ③.5 「URL 拿到了但放不出来」必须有独立兜底
  //     —— 引擎的 loading/buffering 事件会被换源闸门丢弃，只靠它们启动看门狗等于没有。
  if (!files.controller.includes('onPlayerResourceSet')) {
    reasons.push('controller 未挂 onPlayerResourceSet：起播看门狗只能靠引擎事件启动，闸门一丢事件就永远不启动')
  }
  // 取链阶段与起播阶段分开计时（guardPhase === 'fetch'）：地址一直取不到时这一段没人管，
  // 整条失败链都走不到。
  if (!files.controller.includes("beginAwaitingSound('fetch')")) {
    reasons.push('controller 缺少取链阶段的兜底：平台无资源时取链会一直挂着，整条失败链都走不到')
  }
  if (!files.controller.includes("guardPhase === 'fetch'")) {
    reasons.push('看门狗没有区分取链阶段与起播阶段：取链的超时余量会被起播的步骤超时顶掉')
  }
  // 引擎卡缓冲时会补发 paused / stopped / idle —— 这几个分支绝不能关看门狗
  const pausedBranch = slice(files.controller, "case 'paused':", 'if (global.lx.isPlayedStop) void handleExitApp', 1200)
  if (/clearGuard()|stopAwaitingSound()/.test(pausedBranch)) {
    reasons.push('paused/stopped/idle 分支关闭了看门狗：引擎卡缓冲时补发的这些事件会让兜底彻底失效')
  }
  // 地址交付引擎那一刻就要放开闸门，否则紧接着的 loading/playing/error 全被丢弃
  const beforeSetResource = files.player.slice(0, files.player.indexOf('setResource(musicInfo, result.url'))
  if (beforeSetResource && !beforeSetResource.slice(-800).includes("global.lx.gettingUrlId = ''")) {
    reasons.push('player.ts 未在 setResource 之前释放换源闸门：地址已拿到，但引擎事件仍被丢弃（一直缓冲、什么策略都不触发）')
  }

  // ④ 终态必须跳下一首（连续失败上限内），而不是停在错误上
  const failover = slice(files.controller, 'const failoverToNext = (reason: string = \'error\') => {', 'const resetRecoveryState', 2000)
  if (!failover) {
    reasons.push('controller 缺少 failoverToNext（终态兜底跳歌）')
  } else {
    if (!failover.includes('playNext(true)')) reasons.push('failoverToNext 没有真正跳下一首')
    // 用户 2026-11-19：「最后一步的切歌时必须要能切歌，不能一直卡在这里」——
    // 一次 playNext 可能被闸门/音源初始化/Promise 吞掉，必须有「没动起来就再推一次」的补推。
    if (!failover.includes('nextRetryTimeout')) reasons.push('failoverToNext 缺少「跳歌未生效再推一次」的兜底（最后一步可能卡在切歌动作里）')
    if (!failover.includes('resourceGeneration')) reasons.push('failoverToNext 的补推没有「是否已开始装新资源」的判断（会一次失败连跳两首）')
    if (!failover.includes('shouldStopAutoSkip')) reasons.push('failoverToNext 缺少连续失败上限保护（无网时会把整张歌单跳空）')
    if (!failover.includes('autoSkipOnError')) reasons.push('failoverToNext 忽略 autoSkipOnError 开关（用户关掉自动跳过也不生效）')
  }
  if (!/failoverToNext\(/.test(files.controller.replace(/const failoverToNext[\s\S]*?\n {2}\}/, ''))) {
    reasons.push('没有任何调用点调用 failoverToNext')
  }
  if (files.controller.includes('setTimeout(addDelayNextTimeout)')) {
    reasons.push('controller 仍在用旧终态（setTimeout(addDelayNextTimeout)），未走 failoverToNext')
  }

  // ⑤ 播放页徽标可点 + 面板挂在两个屏幕根节点
  if (!files.badge.includes('openPlaySourcePanel')) reasons.push('平台徽标未接入换源面板')
  if (!files.badge.includes('openPlayQualityPanel')) reasons.push('音质徽标未接入音质面板')
  if (!files.qualityPanel.includes('applyPlayQualityToCurrent')) reasons.push('音质面板未走「改当前这一首」的通道')
  if (!files.sourcePanel.includes('switchCurrentMusicSource')) reasons.push('换源面板未走 switchCurrentMusicSource')
  for (const [name, src] of [['竖屏', files.vertical], ['横屏', files.horizontal]]) {
    if (!src.includes('<PlayQualityPanel')) reasons.push(`${name}播放页未挂载 PlayQualityPanel`)
    if (!src.includes('<PlaySourcePanel')) reasons.push(`${name}播放页未挂载 PlaySourcePanel`)
  }

  // ⑥ 音质切换默认只改当前歌曲（不复用全局设置当默认）
  if (!/const \[applyToAll, setApplyToAll\] = useState\(false\)/.test(files.qualityPanel)) {
    reasons.push('音质面板的「对之后所有歌曲生效」默认不是关闭：等于又变回「一改就全改」')
  }

  // ⑦ 设置项可调
  if (!files.settingPlayer.includes('<FailoverPolicy')) reasons.push('播放设置未挂载 FailoverPolicy（失败兜底/超时不可调）')
  if (!files.defaultSetting.includes("'player.failoverSkipLimit'")) reasons.push('缺少默认值 player.failoverSkipLimit')
  if (!files.defaultSetting.includes("'player.playUrlTimeout'")) reasons.push('缺少默认值 player.playUrlTimeout')

  return reasons
}

const realFiles = {
  player: read(PLAYER),
  controller: read(CONTROLLER),
  progress: read(PROGRESS),
  badge: read(BADGE),
  qualityPanel: read(QUALITY_PANEL),
  sourcePanel: read(SOURCE_PANEL),
  vertical: read(VERTICAL),
  horizontal: read(HORIZONTAL),
  settingPlayer: read(SETTING_PLAYER),
  failoverPolicyExists: fs.existsSync(path.join(ROOT, FAILOVER_POLICY)),
  defaultSetting: read(DEFAULT_SETTING),
}

/** 反例自检：把关键修复改回旧写法，断言必须被拦下 */
const counterExamples = () => {
  const results = []
  const check = (name, tampered, detail) => {
    let ok = false
    try {
      ok = invariants(tampered).length > 0
    } catch {
      ok = true
    }
    results.push({ name, ok, detail: ok ? `被拦下（${detail}）` : `未拦住（${detail}）` })
  }
  const clone = (patch) => ({ ...realFiles, ...patch })

  // C1：看门狗每次都重置计时
  check('C1 看门狗续命', clone({
    controller: realFiles.controller.replace('    if (guardTimeout != null) return\n', '    clearGuard()\n'),
  }), '重复事件重置计时 → 永不到期')

  // C2：缓冲看门狗退回 isPlay 判定
  check('C2 缓冲看门狗用 isPlay', clone({
    progress: realFiles.progress.replace(/!isBufferingHold/g, '!playerState.isPlay'),
  }), 'buffering 时 isPlay=false → 看门狗自杀')

  // C3：取链去掉总上界
  check('C3 取链无上界', clone({
    player: realFiles.player.replace(/return withPlayUrlDeadline\(requestUrl, musicInfo(?:, [^)]+)?\)/, 'return requestUrl'),
  }), '取链可无限挂起')

  // C4：终态停在错误上（不跳歌）
  // 缩进不参与语义判断：终态跳歌现在包在 try 里（定时器回调抛错会变成 Release 闪退），
  // 2026-11-19 起还会挂一个「二次补推」（见 controller 的 nextRetryTimeout），
  // 所以这里按「把所有 playNext(true) 调用抹掉」来模拟，而不是匹配某一行。
  check('C4 终态不跳歌', clone({
    controller: realFiles.controller.replace(/playNext\(true\)/g, 'void 0'),
  }), '失败后停住，播放中断')

  // C5：音质默认改成「全部歌曲」
  check('C5 音质默认全局', clone({
    qualityPanel: realFiles.qualityPanel.replace('useState(false)', 'useState(true)'),
  }), '一改音质就影响所有歌')

  return results
}

const reasons = invariants(realFiles)
const ce = counterExamples()

console.log('=== sim-playback-failover ===\n')
console.log('[源码不变量]')
if (reasons.length === 0) console.log('  PASS 缓冲看门狗/取链上界/兜底跳歌/播放页换源换音质/设置项 全部就位')
else reasons.forEach(r => console.log('  FAIL ' + r))

console.log('\n[反例自检]')
ce.forEach(r => console.log(`  ${r.ok ? 'PASS' : 'FAIL'} ${r.name} —— ${r.detail}`))

const failed = reasons.length + ce.filter(r => !r.ok).length
console.log(`\n结果：${failed ? `有 ${failed} 项失败` : 'ALL PASS'}（不变量 ${reasons.length === 0 ? '1/1' : '有失败'}；反例 ${ce.filter(r => r.ok).length}/${ce.length}）`)
process.exit(failed ? 1 : 0)
