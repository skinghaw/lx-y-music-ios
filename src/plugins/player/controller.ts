import TrackPlayer from 'react-native-track-player'
import { AppState, Platform } from 'react-native'
import BackgroundTimer from 'react-native-background-timer'
import { exitApp } from '@/core/common'
import { isGettingUrlIdGateActive, playNext, setMusicUrl } from '@/core/player/player'
import { getNextTryQuality, getLastTryQuality, removeMusicUrl } from '@/core/music/utils'
import { setStatusText } from '@/core/player/playStatus'
import playerState from '@/store/player/state'
import settingState from '@/store/setting/state'
import { pauseNowPlaying, playNowPlaying, reportNowPlayingBridgeFailure } from '@/utils/nativeModules/nowPlaying'
import { startPreload, stopPreload } from '@/core/player/preload'
import { savePlayInfo, flushPlayHistoryNow } from '@/utils/data'
import { notePlayFailure, resetPlayFailureGuard, shouldStopAutoSkip } from '@/core/player/autoSkipGuard'
import { getTargetPlayQuality } from '@/core/player/qualityOverride'
import { markUnplayable, clearUnplayable, flushUnplayableNow } from '@/core/player/unplayable'
import { flushMusicUrlCacheNow } from '@/utils/musicUrlCache'
import { flushPlayStats } from '@/core/playStats'
import { forgetPlatformMatch, flushPlatformMatchCacheNow } from '@/utils/data/platformMatchCache'
import {
  ensureAudioSourceMatchLoaded,
  flushAudioSourceMatchCacheNow,
  forgetAudioSourceMatch,
  rememberAudioSourceMatch,
} from '@/utils/data/audioSourceMatchCache'
import { isUserPaused } from '@/core/player/playIntent'
import { normalizeFailoverChain, type FailoverStep } from '@/config/playStrategy'
import { clearForcePlatformSwitch, markForcePlatformSwitch } from '@/core/music/platformSwitch'
import { hasOtherAudioSource, resetSourceSwitchState, switchToNextAudioSource } from '@/core/player/sourceSwitch'
import { rememberCurrentAudioSource } from '@/core/player/audioSourcePriority'
import { guardLog } from '@/utils/guardLog'
import { getPositionStamped, elapsedSnapshotFields, isEmpty, setStop } from './utils'
import { getCurrentTrackId, isTempTrack } from './trackPlayerCore'
import { getNativeFlacTrackId, setNativeFlacRate, setNativeFlacVolume } from './nativeFlac'
import { initUnifiedPlayerEngine, onUnifiedPlayerEvent } from './engine'
import { updateMetaData } from './playList'

let isInitialized = false

/** 失败链每一步在状态栏显示的动作名（与设置页的行标题一致，用户不用学第二套词） */
const STEP_STATUS_KEY: Record<FailoverStep, string> = {
  lowerQuality: 'setting_play_failover_step_quality',
  refreshUrl: 'setting_play_failover_step_refresh',
  switchSource: 'setting_play_failover_step_source',
  switchPlatform: 'setting_play_failover_step_platform',
  playNext: 'player__error',
}

const handleExitApp = async(reason: string) => {
  global.lx.isPlayedStop = false
  // 退出前把节流窗口内的记录落盘：否则「换平台/换音源成功 → 立刻退出」这条记录丢掉，
  // 下次启动又得重新搜索（用户 2026-11-15 / 11-18 反馈的「重启后缓存不生效」）。
  //
  // ⚠️ 2026-11-19 修：旧实现只「发起」写入就 exitApp —— saveData 是异步跨桥写
  // AsyncStorage，进程结束时写入往往还没落盘，等于没写。这里必须 await 到真正完成。
  // 顺带把「预热未完成就写空表」的竞态也挡在缓存模块内部（见各自 flush 的注释）。
  await Promise.all([
    flushPlatformMatchCacheNow(), // 换平台匹配结果
    flushAudioSourceMatchCacheNow(), // 换音源命中记录（用户 2026-11-18 要求保存）
    flushUnplayableNow(), // 灰色「播不出来」标记（用户 2026-11-16 要求保留）
    flushMusicUrlCacheNow(), // 地址缓存索引（过期清理依赖它）
    // 听歌统计同样有 5 秒落盘节流：不补这一次，「听完一首就杀 App」会丢掉最后一段
    // 时长（统计同步依赖这条数据，见 core/playStats.ts / core/sync/webdavSync.ts）。
    flushPlayStats(),
    // 播放历史改成内存缓存 + 800ms 合并落盘（2026-11-19，见 utils/data.ts）：
    // 不补这一次，「刚听完一首就退出」这条历史会丢。
    flushPlayHistoryNow(),
  ]).catch(() => {})
  // 对齐上游 usePlaybackPersistence 的 beforeunload 兜底：退出前把当前进度落盘。
  // time 按开关取值（关闭「记住播放进度」存 0，下次从头播），与常规保存一致
  if (playerState.playMusicInfo.musicInfo && playerState.playMusicInfo.listId) {
    await savePlayInfo({
      time: settingState.setting['player.isSavePlayTime'] ? playerState.progress.nowPlayTime : 0,
      maxTime: playerState.progress.maxPlayTime,
      listId: playerState.playMusicInfo.listId,
      index: playerState.playInfo.playIndex,
    }).catch(() => {})
  }
  exitApp(reason)
}

export const initUnifiedPlayerController = () => {
  if (isInitialized) return
  initUnifiedPlayerEngine()

  let delayNextTimeout: number | null = null
  /**
   * 「兜底跳歌没生效」的二次补推定时器（用户 2026-11-19：最后一步切歌必须真的切，
   * 不能卡在切歌动作里）。判断依据是下面的 resourceGeneration —— 只要期间已经开始
   * 装新资源（取链开始 / 资源就绪 / trackChanged），就说明确实在切歌，不再补推。
   */
  let nextRetryTimeout: number | null = null
  /**
   * 「开始装新资源」的代数。取链开始 / 资源交给引擎 / 轨道切换时自增。
   * 只用来判断「兜底跳歌有没有真的动起来」，不参与播放逻辑。
   */
  let resourceGeneration = 0
  const bumpResourceGeneration = () => { resourceGeneration += 1 }
  /**
   * 这首歌已经做过的恢复动作计数（按 **歌 id** 归属）。
   *
   * 旧实现用单一游标 `chainIndex`：只要收到一次 `playing` 或一次 `trackChanged`
   * 就归零 —— 而引擎在「缓冲卡住」时的状态机是 buffering → playing(极短) →
   * buffering ……，每次 playing 都把游标打回 0，于是永远只走第一步，
   * 用户看到的就是「一直缓冲、策略一步都没生效、更别说跳下一首」。
   *
   * 改成按步骤计次：每首歌每步只做有限次（见 STEP_LIMITS），
   * 只有「真的稳定出声」才清空预算。
   */
  const stepCounts = new Map<FailoverStep, number>()
  // 当前计次归属的歌（切歌才清空）
  let recoveryTrackId = ''
  // 这首歌开始恢复的时刻：一首歌的恢复总时长有上界，避免极端情况下
  // 「降音质 3 次 + 刷新 2 次 + 换源 2 次」各等几十秒，用户只看到一直在转
  let recoveryStartedAt = 0
  // 一首歌的恢复总时长上界。
  // 2026-11-19 用户要求「逻辑要走完，但卡久了也必须到最后一步兜底，别让音乐断了」：
  // 这个值不是「多久开始恢复」，而是「最坏情况下多久放弃这一首、切下一首」。
  // 90s 的依据：默认链每一步至少给一次机会 = 降音质 8s + 刷新 8s + 换音源 20s
  // + 换平台 30s ≈ 66s，留一点重试余量。极端情况（每步反复卡）也一定在 90s 内切歌。
  const RECOVERY_MAX_MS = 90000
  // 本轮步骤是否已「因为取链还在跑」延长过一次（避免把正在换源的请求打断）
  let stepExtended = false
  /**
   * 「我们正在等这首歌出声」——看门狗的唯一开关。
   *
   * 这是第 N 次踩同一个坑之后改成的写法（2026-11-09）：旧实现把看门狗的生死绑在
   * 引擎的 loading/buffering/paused/... 事件上，结果
   *   · buffering 时 controller 自己发 app_event.pause → isPlay=false，看门狗自杀；
   *   · 引擎卡住时还会补发 paused / stopped / idle，每个分支都顺手 clear 一次计时器；
   *   · 于是「一直缓冲中、日志为零、设置全成摆设」。
   * 现在改成：**由播放流程驱动**（开始取链 / 资源交给引擎就开表），
   * 只有「真的出声了」或「用户主动暂停了」才关表，引擎状态事件一律不动它。
   */
  let awaitingSound = false
  // 当前这次等待属于哪首歌（切歌后旧计时必须作废）
  let awaitingTrackId = ''
  // 单一计时器：起播与取链共用（取链阶段额外多给一点余量）
  let guardTimeout: number | null = null
  let guardPhase: 'fetch' | 'start' = 'start'
  // 当前这一步的专属等待时长（null = 用 player.failoverStepTimeout）。
  // 换平台要「搜别的平台（12s 超时）+ 取链（20s 超时）」，用默认 8s 会在换源跑一半时
  // 被下一个 tick 打断 —— 用户看到的就是「换了但没换成功」。
  let stepWaitMs: number | null = null
  // 「出声确认」计时：playing 之后 N 秒内没有再进 loading/buffering 才算真的播起来了
  let settleTimeout: number | null = null
  // 已经按「播完」处理过的歌 id（见 handlePossibleTrackEnd：避免 stopped + idle 连跳两首）
  let endHandledTrackId = ''
  const SETTLE_CONFIRM_MS = 3000
  /**
   * 本次恢复「刚换到的新音源」——等到真的出声（playing）才写进换音源缓存。
   *
   * 不在切换成功时就写：脚本初始化成功 ≠ 这个音源能取到链，写早了会把
   * 「换了音源还是放不出来」记成有效记录，下次反而优先挑它、白等一轮。
   */
  let pendingAudioSource: { musicId: string, apiId: string, apiName: string } | null = null

  // 每一步最多做几次。
  //   lowerQuality   逐级降（最多 3 档）
  //   refreshUrl     刷新两次（对齐上游 retryNum < 2）
  //   switchSource   换音源：实际次数由「装了几个音源」决定，见 hasOtherAudioSource()
  //   switchPlatform 换平台：一次（一次就会搜遍所有候选平台）
  const STEP_LIMITS: Record<FailoverStep, number> = {
    lowerQuality: 3,
    refreshUrl: 2,
    switchSource: 3,
    switchPlatform: 1,
    playNext: 1,
  }

  const clearSettleTimeout = () => {
    if (settleTimeout == null) return
    BackgroundTimer.clearTimeout(settleTimeout)
    settleTimeout = null
  }


  // 每一步恢复动作的等待时长（默认 10s）。取链本身另有 playUrlTimeout 硬上界
  // （core/player/player.ts 的 withPlayUrlDeadline），这里只管「动作下发后多久没出声
  // 就算这一步失败、进入下一步」。
  const STEP_TIMEOUT_DEFAULT_SEC = 5
  /**
   * 后台时把每一步的等待时间放大。
   *
   * 起因（用户 2026-11-12 反馈「后台播放偶尔卡一下，像网卡，切前台就好」）：
   * iOS 给非活跃 App 的网络与 CPU 配额更低，音频流在后台缓冲变慢是常态，
   * 缓冲超过 8s 就够触发一次「刷新地址 / 换源」——而换源会真的重新拉流，
   * 用户听到的就是「卡一下」。前台网络快，同样的逻辑从不触发，所以只有后台有症状。
   * 后台按 2.5 倍等，同时 tick 里再加一道「位置还在推进就不打断」。
   */
  const BG_WAIT_FACTOR = 2.5
  const isAppInBackground = () => AppState.currentState !== 'active'
  // 上一次看门狗到期时记录到的播放位置，用来判断「是真卡住还是只是慢」
  let lastGuardPosition = -1
  const getStepTimeoutMs = () => {
    const sec = Number(settingState.setting['player.failoverStepTimeout'])
    const safeSec = Number.isFinite(sec) && sec >= 5 ? sec : STEP_TIMEOUT_DEFAULT_SEC
    return safeSec * 1000
  }

  const getFailoverChain = () => normalizeFailoverChain(settingState.setting['player.failoverChain'])

  const clearGuard = () => {
    if (guardTimeout == null) return
    BackgroundTimer.clearTimeout(guardTimeout)
    guardTimeout = null
  }

  /** 停止「等出声」。真的出声 / 用户主动暂停 / 换歌 时才调用。 */
  const stopAwaitingSound = () => {
    awaitingSound = false
    awaitingTrackId = ''
    clearGuard()
  }

  /**
   * 启动（或续上）看门狗。
   *
   * ⚠️ 这里的 if 是核心：**已经在计时就直接返回**，既不清零也不重设。
   * 旧实现每收到一次 buffering/loading 就 clear 后重设，而引擎卡在缓冲时会反复发
   * 这两类事件 → 计时器永远被续命、永不到期 → 没有 error、没有刷新、没有换源，
   * 状态条永远停在「缓冲中」。这是用户反复反馈「一直缓冲、策略全失效、日志为零」
   * 的直接原因。
   */
  const armGuard = () => {
    if (guardTimeout != null) return
    if (!awaitingSound) return
    // ⚠️ 这里**不检查** player.autoSkipOnError：
    // 那个开关的语义是「失败后要不要自动跳到下一首」，不是「要不要尝试恢复播放」。
    // 旧实现把它当成总开关，用户一关就整条失败链（降音质 / 刷新 / 换平台）全部停摆，
    // 只剩「卡在缓冲中」。现在只有最后的 playNext 动作受它控制。
    const sec = Number(settingState.setting['player.playUrlTimeout'])
    const fetchMs = (Number.isFinite(sec) && sec > 0 ? sec : 20) * 1000 + 5000
    const baseWaitMs = guardPhase === 'fetch' ? fetchMs : (stepWaitMs ?? getStepTimeoutMs())
    const waitMs = isAppInBackground() ? Math.round(baseWaitMs * BG_WAIT_FACTOR) : baseWaitMs
    guardLog(`看门狗启动（${guardPhase}，${waitMs}ms，已做步骤=${[...stepCounts.entries()].map(([k, v]) => `${k}x${v}`).join(',') || '无'}）`)
    guardTimeout = BackgroundTimer.setTimeout(() => {
      guardTimeout = null
      // ⚠️ 定时器回调里抛出的异常**不会被任何 Promise 捕获**：在 Release 下会走
      // RN 的 fatal 通道，连续几次之后进程直接被 RCTFatal 杀掉 —— 用户看到的就是
      // 「缓冲中走到换平台那一步，App 直接没了」。失败链本身（排序表、i18n 文案、
      // 取链同步段）任何一处意外抛错都不能升级成闪退，这里兜住并照常进入终态兜底。
      try {
        handleGuardTick(waitMs)
      } catch (err: any) {
        guardLog(`看门狗 tick 异常（按恢复失败处理）：${err?.message ?? err}`)
        try {
          stopAwaitingSound()
          failoverToNext('guard-exception')
        } catch (nextErr: any) {
          guardLog(`终态兜底也失败：${nextErr?.message ?? nextErr}`)
        }
      }
    }, waitMs)
  }

  /**
   * 开始等这首歌出声。
   * @param phase fetch = 还在取播放地址；start = 地址已交给引擎，等它真的出声
   */
  const beginAwaitingSound = (phase: 'fetch' | 'start') => {
    if (isUserPaused()) {
      guardLog('用户主动暂停，不启动失败兜底看门狗')
      return
    }
    const info = playerState.playMusicInfo.musicInfo
    if (!info) return
    awaitingSound = true
    awaitingTrackId = info.id
    lastGuardPosition = -1
    guardPhase = phase
    armGuard()
  }

  /** 已在等就什么都不做（不续命）；没在等就开表 */
  const ensureAwaitingSound = (phase: 'fetch' | 'start') => {
    if (!awaitingSound) {
      beginAwaitingSound(phase)
      return
    }
    guardPhase = phase
    armGuard()
  }

  /** 换歌就把「已做步骤」预算清空（同 id 的重载不清，否则会无限从头再来） */
  const ensureRecoveryScope = (musicId: string) => {
    if (recoveryTrackId === musicId) return
    recoveryTrackId = musicId
    recoveryStartedAt = Date.now()
    stepCounts.clear()
    stepExtended = false
    // 换音源的「已试过」是跟着歌走的：换歌要允许重新试（这首歌可能需要别的音源）
    resetSourceSwitchState()
    pendingAudioSource = null
  }

  const handleGuardTick = (waitMs: number) => {
    if (!awaitingSound) return
    if (global.lx.isPlayedStop) {
      stopAwaitingSound()
      return
    }
    // 用户主动暂停：绝不动播放（这条是「缓冲卡住」与「用户按了暂停」的分界线，
    // 见 core/player/playIntent.ts 的说明）
    if (isUserPaused()) {
      guardLog('用户已暂停，停止兜底')
      stopAwaitingSound()
      return
    }
    const info = playerState.playMusicInfo.musicInfo
    if (!info) {
      stopAwaitingSound()
      return
    }
    if (info.id !== awaitingTrackId) {
      guardLog('歌曲已切换，作废本轮兜底')
      stopAwaitingSound()
      return
    }
    ensureRecoveryScope(info.id)
    // 换源 / 降音质刚刚下发、正在搜别的平台时给它跑完的机会：只延长一次，
    // 否则 8s 一到就把一次本来能成功的换源掐断，用户会感觉「换源根本没用」。
    if (!stepExtended && isGettingUrlIdGateActive()) {
      stepExtended = true
      guardLog('取链仍在进行，本步延长一轮')
      armGuard()
      return
    }
    // 后台 + 位置仍在推进 = 只是缓冲慢，不是放不出来：再等一轮，不要换源打断它。
    // 这一步只延长一次，真卡死（位置不动）仍会照常推进失败链。
    const position = Number(playerState.progress.nowPlayTime)
    const stillMoving = Number.isFinite(position) && position > lastGuardPosition + 0.3
    lastGuardPosition = Number.isFinite(position) ? position : lastGuardPosition
    if (isAppInBackground() && stillMoving && !stepExtended) {
      stepExtended = true
      guardLog('后台播放仍在推进，延长一轮（不换源）')
      armGuard()
      return
    }
    stepExtended = false
    guardLog(`${waitMs}ms 未出声，推进失败链`)
    guardPhase = 'start'
    // 链走完 / 抛错都会落到终态兜底（画灰 + 下一首），见 advanceFailover 注释
    advanceFailover('stuck')
  }

  /**
   * 执行失败处理链的**下一步**（用户需求：顺序要能自己调）。
   *
   * 返回 true  = 已下发一个恢复动作，调用方重新开始看门狗计时；
   * 返回 false = 链已走完（或遇到 playNext），调用方进入终态兜底（标记 + 下一首）。
   *
   * 步骤含义：
   *   switchSource   按「参与音源」顺序换到其他平台重新取链（可剔除未勾选平台）
   *   switchPlatform 按「平台优先级」顺序换到其他平台重新取链
   *   lowerQuality   当前档位不支持时逐级降音质重取
   *   playNext       放弃这一首（保底动作）
   */
  /**
   * 状态栏播报「正在做第几步 / 共几步」。
   *
   * 用户反馈：卡缓冲时界面只有「缓冲中」三个字，其实后台正在搜别的平台，
   * 但用户完全感知不到「系统在工作」。把失败链的进度显示出来，
   * 等待就不再是黑盒：`降低音质（1/5）` → `刷新播放地址（2/5）` → `自动切换音源（3/5）`…
   */
  const announceStep = (step: FailoverStep) => {
    const chain = getFailoverChain()
    const idx = chain.indexOf(step)
    const action = global.i18n.t(STEP_STATUS_KEY[step])
    if (idx < 0) {
      setStatusText(action)
      return
    }
    setStatusText(global.i18n.t('player__failover_progress', {
      action,
      current: String(idx + 1),
      total: String(chain.length),
    }))
  }

  const runFailoverStep = (): boolean => {
    const info = playerState.playMusicInfo.musicInfo
    if (!info) return false
    ensureRecoveryScope(info.id)
    // 整首歌的恢复总时长为有上界：走不完也要给用户一个明确结果（画灰 + 下一首），
    // 不能让它无限在「缓冲 → 换源 → 缓冲」之间循环
    if (recoveryStartedAt > 0 && Date.now() - recoveryStartedAt > RECOVERY_MAX_MS) {
      guardLog('恢复总时长超限，直接兜底')
      return false
    }
    // 每进入新的一步，重新获得一次「因取链进行中而延长」的机会
    stepExtended = false
    const chain = getFailoverChain()

    for (const step of chain) {
      if ((stepCounts.get(step) ?? 0) >= STEP_LIMITS[step]) continue

      switch (step) {
        case 'playNext':
          // 用户把「下一首」排在了某个位置：到这里就结束恢复尝试
          return false

        case 'lowerQuality': {
          // 本地文件没有「音质档位」概念：把这步判为耗尽，继续看后面
          if (!('source' in info) || info.source == 'local') {
            stepCounts.set(step, STEP_LIMITS[step])
            continue
          }
          const onlineInfo = info
          const urlSourceInfo = (onlineInfo.meta.toggleMusicInfo ?? onlineInfo)
          const lastQuality = getLastTryQuality(urlSourceInfo.id) ?? getLastTryQuality(onlineInfo.id)
          const nextQuality = getNextTryQuality(
            getTargetPlayQuality(onlineInfo.id),
            urlSourceInfo,
            lastQuality,
          )
          if (!nextQuality) {
            // 已经降到最低档还不行 → 这一步没得做了
            stepCounts.set(step, STEP_LIMITS[step])
            continue
          }
          stepCounts.set(step, (stepCounts.get(step) ?? 0) + 1)
          guardLog(`失败链步骤 lowerQuality → ${nextQuality}`)
          if (lastQuality) {
            void removeMusicUrl(urlSourceInfo, lastQuality).catch(() => {})
            if (urlSourceInfo !== onlineInfo) {
              void removeMusicUrl(onlineInfo as LX.Music.MusicInfo, lastQuality).catch(() => {})
            }
          }
          // 降音质是「同一个源换档位」，不能带着上一轮的强制换源标记
          stepWaitMs = null
          clearForcePlatformSwitch()
          announceStep('lowerQuality')
          setMusicUrl(onlineInfo, true, nextQuality)
          return true
        }

        case 'refreshUrl': {
          // 上游失败阶梯的第 ② 步：同一个源、同一个档位，重新取一次地址。
          // 很多平台是「地址过期 / 签名失效」而不是「没有资源」，刷新就能救回来。
          stepCounts.set(step, (stepCounts.get(step) ?? 0) + 1)
          guardLog(`失败链步骤 refreshUrl（第 ${stepCounts.get(step)} 次）`)
          stepWaitMs = null
          clearForcePlatformSwitch()
          announceStep('refreshUrl')
          setMusicUrl(info, true, undefined, true)
          return true
        }

        case 'switchSource': {
          // 切换**音源**：换另一个自定义音源脚本（user_api_xxx，见「自定义源管理」），
          // 同一首歌、同一个平台重新取链。不需要跨平台搜索，也不写回歌单。
          if (!hasOtherAudioSource(info.id)) {
            // 没装第二个音源，或都试过了 → 这一步没得做，继续看下一步（通常是换平台）
            stepCounts.set(step, STEP_LIMITS[step])
            continue
          }
          stepCounts.set(step, (stepCounts.get(step) ?? 0) + 1)
          guardLog('失败链步骤 switchSource（切换音源）')
          announceStep('switchSource')
          // 换音源不是换平台：清掉「强制换平台」标记，否则新音源会在
          // 「跳过本源去搜别的平台」的分支里白跑一趟，等于没换音源。
          clearForcePlatformSwitch()
          // 脚本初始化 + 重新取链，给足时间（聚合源冷启动可能 5~10s）
          stepWaitMs = 20000
          const switchMusicId = info.id
          void (async() => {
            // 换音源缓存的预热：读盘是异步的，冷启动后几秒内就失败的话
            // 不等预热会判「没记录」，于是按安装顺序盲试（用户要的是「优先用上次成功的」）
            await ensureAudioSourceMatchLoaded()
            const result = await switchToNextAudioSource(switchMusicId)
            if (global.lx.isPlayedStop) return
            const cur = playerState.playMusicInfo.musicInfo
            if (!cur || cur.id !== switchMusicId) return
            if (result.ok && result.id) {
              // 记下「这首歌这次是用哪个音源救的」，等真的出声再落缓存
              pendingAudioSource = { musicId: switchMusicId, apiId: result.id, apiName: result.name ?? result.id }
              // common.apiSource 已经是新脚本了，用同一首歌重新取链
              setMusicUrl(cur, true, undefined, true)
              return
            }
            // 切换失败/超时：这一步记为耗尽，立刻推进到下一步（通常是换平台），
            // 不能等看门狗到期再动 —— 脚本初始化已经把 stepWaitMs 吃掉一半了。
            pendingAudioSource = null
            stepCounts.set('switchSource', STEP_LIMITS.switchSource)
            advanceFailover('source-switch-failed')
          })()
          return true
        }

        case 'switchPlatform': {
          // 切换**平台**：拿歌名去别的平台搜同名歌（kw/kg/tx…），按用户调的
          // 平台优先级排序，跳过被取消勾选的平台。这是最贵的一步（要联网搜多个平台）。
          stepCounts.set(step, (stepCounts.get(step) ?? 0) + 1)
          guardLog('失败链步骤 switchPlatform（切换平台）')
          announceStep('switchPlatform')
          // 一旦开始换平台，「这首歌是靠换音源救的」这个待写入标记就作废了 ——
          // 接下来哪怕播成功，功劳也在「换了平台」，记成音源记录会让下次优先挑一个
          // 对这首歌其实没用的脚本。见 pendingAudioSource 的注释。
          pendingAudioSource = null
          // ⚠️ 必须先打「强制换平台」标记：
          // 不打标记时 setMusicUrl 会先试 meta.toggleMusicInfo 且 allowToggleSource=false，
          // 于是又拿回同一个放不出声的地址 —— 这一步等于空转，正是用户反馈的
          // 「该平台没音质就卡缓冲、换平台根本不发生」。
          markForcePlatformSwitch(info.id)
          // 换平台要搜全部候选平台 + 取链，给足 30s，别让下一个 tick 打断
          stepWaitMs = 30000
          // force：闸门可能正压着这首歌（之前那次取链没 settle），不 force 会被挡掉
          setMusicUrl(info, true, undefined, true)
          return true
        }
      }
    }
    return false
  }

  /**
   * 资源已交给引擎（plugins/player/utils.ts 的 setResource 回调）。
   *
   * 这是「等出声」的**主入口**：不再等引擎的 loading / buffering 事件。
   * 那两类事件在换源闸门活跃时会被本文件的事件闸门整体丢弃，而「平台没资源、
   * URL 拿到了但放不出来」恰恰就发生在闸门刚关闭的窗口里。
   */
  ;(global.lx as any).onPlayerResourceSet = () => {
    // 已经在装新资源：兜底跳歌的二次补推据此判断「切歌是否真的动了」
    bumpResourceGeneration()
    if (global.lx.isPlayedStop) return
    if (isUserPaused()) return
    const info = playerState.playMusicInfo.musicInfo
    if (!info) return
    ensureRecoveryScope(info.id)
    // 地址到手：从「取链阶段」切到「起播阶段」，重新计时（取链那一段的余量不再需要）
    awaitingSound = true
    awaitingTrackId = info.id
    guardPhase = 'start'
    // 地址到手 = 恢复动作已结束，回到默认的一步等待时长
    stepWaitMs = null
    clearSettleTimeout()
    clearGuard()
    armGuard()
  }

  /**
   * 开始取播放地址（core/player/player.ts 的 setMusicUrl 入口回调）。
   * 取链阶段单独计时 —— 平台没资源时这一段会一直挂着，不产生任何引擎事件。
   */
  ;(global.lx as any).onPlayerLoadStart = () => {
    bumpResourceGeneration()
    if (global.lx.isPlayedStop) return
    const info = playerState.playMusicInfo.musicInfo
    if (!info) return
    // 换歌才重置预算；同一首歌的恢复动作（降音质 / 刷新 / 换源）都会走
    // setMusicUrl → 这里，如果每来一次就清零，失败链永远走不到第二格。
    ensureRecoveryScope(info.id)
    beginAwaitingSound('fetch')
  }

  const clearDelayNextTimeout = () => {
    if (delayNextTimeout) {
      BackgroundTimer.clearTimeout(delayNextTimeout)
      delayNextTimeout = null
    }
    if (nextRetryTimeout) {
      BackgroundTimer.clearTimeout(nextRetryTimeout)
      nextRetryTimeout = null
    }
  }

  /**
   * 终态兜底：标记这一首播不出来，然后跳到下一首。
   *
   * 用户要求：能播就播，播不了就下一首 —— 切下一首是**兜底**，不要让播放器停在
   * 「音频加载出错」上。只有两种情况例外：
   *   ① 用户关掉了「播放失败时自动跳下一首」（明确的个人选择，尊重它）；
   *   ② 连续失败达到设置上限（没网时避免把整张歌单跳空，见 autoSkipGuard）。
   */
  const failoverToNext = (reason: string = 'error') => {
    // 已经在等「跳下一首」：引擎会连发 error / buffering / idle，
    // 不挡会重复标记、重复计数，甚至一次失败连跳两三首
    if (delayNextTimeout != null) return
    setStatusText(global.i18n.t('player__error'))
    // 在歌单里留下痕迹：这首歌所有平台/音质都失败了，列表把它画灰
    const failedId = playerState.playMusicInfo.musicInfo?.id
    markUnplayable(failedId)
    // 这首歌的换源记录也一并作废：记录指向的平台刚刚已经被证明放不出来，
    // 留着它下次播放会优先命中同一个死源（见 utils/data/platformMatchCache）。
    forgetPlatformMatch(failedId)
    // 换音源记录同理：这次连它也没救活，下次不该再优先切过去白等一轮初始化
    forgetAudioSourceMatch(failedId)
    notePlayFailure()
    if (shouldStopAutoSkip()) {
      guardLog(`连续播放失败达到上限，停止自动跳歌（${reason}）`)
      void setStop()
      return
    }
    if (!settingState.setting['player.autoSkipOnError']) return
    clearDelayNextTimeout()
    // 1.2s 而不是 5s：失败时用户要的是「赶紧下一首」，不是盯着错误提示
    delayNextTimeout = BackgroundTimer.setTimeout(() => {
      delayNextTimeout = null
      if (global.lx.isPlayedStop) {
        setStatusText('')
        return
      }
      guardLog('兜底跳下一首')
      // 新一轮：预算清空（单曲循环时下一首还是同一 id，不清会直接跳到终态）
      stepCounts.clear()
      stepExtended = false
      const genAtPush = resourceGeneration
      // 定时器回调抛错 = 未捕获异常（Release 闪退），切歌本身出问题只记录
      try {
        void Promise.resolve(playNext(true)).catch((err: any) => {
          guardLog(`兜底跳下一首异常：${err?.message ?? err}`)
        })
      } catch (err: any) {
        guardLog(`兜底跳下一首异常：${err?.message ?? err}`)
      }
      // ── 二次补推（用户 2026-11-19：「最后一步切歌必须真的切，不能一直卡在这里」）──
      // 切歌动作本身也可能被别的东西挡住：setMusicUrl 的闸门压着同一首歌、
      // 音源切换在等脚本初始化、playNext 内部异常被 Promise 吃掉……
      // 4s 后如果**根本没有开始装新资源**（代数没变），就无条件再推一次。
      // 有 started 就绝不再推，避免一次失败连跳两首。
      if (nextRetryTimeout) BackgroundTimer.clearTimeout(nextRetryTimeout)
      nextRetryTimeout = BackgroundTimer.setTimeout(() => {
        nextRetryTimeout = null
        if (global.lx.isPlayedStop) return
        if (resourceGeneration !== genAtPush) return
        guardLog('兜底跳歌 4s 内没有开始装新资源，强制再推一次')
        // 强制路径要放开闸门：闸门正压着这首失败曲目时，下一次 setMusicUrl 会被挡掉
        global.lx.gettingUrlId = ''
        resetRecoveryState()
        try {
          void Promise.resolve(playNext(true)).catch((err: any) => {
            guardLog(`二次兜底跳歌异常：${err?.message ?? err}`)
          })
        } catch (err: any) {
          guardLog(`二次兜底跳歌异常：${err?.message ?? err}`)
        }
      }, 4000)
    }, 1200)
  }

  /**
   * 推进失败链；链已走完、或链自身抛错，都进入终态兜底（画灰 + 下一首）。
   *
   * 所有入口（引擎 error / 取链失败 / 看门狗到期）都必须经过这里。原因很直接：
   * 这些入口都跑在「定时器回调」「引擎事件回调」这类**没有 Promise 接住异常**的
   * 位置，一旦失败链内部（排序表、i18n 文案、取链同步段）抛错，Release 下就会
   * 升级成 fatal JS error —— 连续几次后进程被 RCTFatal 杀掉。用户描述的现象正是
   * 「缓冲中自动切平台时闪退，而且没走到画灰 / 下一首」。这里保证：
   * 无论是「链走完」还是「链出错」，都一定能走到终态兜底。
   */
  const advanceFailover = (reason: string) => {
    try {
      if (runFailoverStep()) {
        guardPhase = 'start'
        armGuard()
        return
      }
    } catch (err: any) {
      guardLog(`失败链执行异常（按恢复失败处理）：${err?.message ?? err}`)
    }
    stopAwaitingSound()
    try {
      failoverToNext(reason)
    } catch (err: any) {
      guardLog(`终态兜底异常：${err?.message ?? err}`)
    }
  }

  const resetRecoveryState = () => {
    stepCounts.clear()
    resetSourceSwitchState()
    pendingAudioSource = null
    recoveryTrackId = playerState.playMusicInfo.musicInfo?.id ?? ''
    stepExtended = false
    stepWaitMs = null
    clearDelayNextTimeout()
    clearSettleTimeout()
    stopAwaitingSound()
    endHandledTrackId = ''
  }

  /**
   * 「播到结尾，但引擎只发了 stopped / idle」的兜底：按播完处理，正常接下一首。
   *
   * 用户实测（2026-11-11）：锁屏播放时，某些歌**还剩两秒**就停了，也不自动下一首。
   * 原因是音源返回的音频流时长比歌单里的 interval 略短（尾部被裁 / 转码误差），
   * 引擎到达流尾时发的是 `stopped` / `idle` 而不是 `ended` —— 而
   * `paused / stopped / idle` 分支只做「暂停」处理，没有人接下一首。
   *
   * 判定条件全部满足才动作：
   *   ① 不是用户主动暂停（isUserPaused）；
   *   ② 不是定时退出（isPlayedStop）；
   *   ③ 引擎位置已经落在时长末尾 3 秒内；
   *   ④ 同一首歌只处理一次（避免 stopped + idle 连发时跳两首）。
   */
  const END_TOLERANCE_SEC = 3
  const handlePossibleTrackEnd = (trackId: string | null | undefined) => {
    if (!trackId || endHandledTrackId === trackId) return
    if (global.lx.isPlayedStop) return
    if (isUserPaused()) return
    const duration = playerState.progress.maxPlayTime
    if (!(duration > END_TOLERANCE_SEC)) return
    void getPositionStamped().then((stamped) => {
      const position = stamped.position
      if (!(position > 0)) return
      if (duration - position > END_TOLERANCE_SEC) return
      if (playerState.musicInfo.id !== trackId) return
      endHandledTrackId = trackId
      guardLog(`引擎在结尾停止（${position.toFixed(2)}/${duration}），按播完处理 → 下一首`)
      // 别让起播看门狗把「正常播完」当成卡死再去换源
      stopAwaitingSound()
      global.app_event.playerPause()
      global.app_event.pause()
      global.app_event.playerEnded()
      global.app_event.playerEmptied()
    }).catch(() => {})
  }

  const handleControllerError = () => {
    if (!playerState.musicInfo.id) return
    if (global.lx.isPlayedStop) return
    if (!isEmpty()) void setStop()
    clearSettleTimeout()

    // 引擎直接报错 → 立刻推进失败链（不必等看门狗到期）。
    // 链的顺序由「设置 → 播放设置 → 播放失败时处理策略」决定，
    // 默认为 降音质 → 刷新 URL → 换源 → 换平台 → 下一首（与上游阶梯一致）。
    advanceFailover('strategy-exhausted')
  }

  /**
   * 取链失败（core/player/player.ts 的 setMusicUrl catch 回调）。
   *
   * 以前 player 层拿到 catch 就直接 `addDelayNextTimeout()` 跳下一首 ——
   * 等于「取链失败 → 立刻跳歌」，用户在设置里排的「刷新播放地址 / 换平台」
   * 永远不会被执行。现在统一走这条链。
   */
  ;(global.lx as any).onPlayerLoadFailed = (musicId: string) => {
    const info = playerState.playMusicInfo.musicInfo
    if (!info || info.id !== musicId) return
    if (global.lx.isPlayedStop) return
    if (isUserPaused()) return
    if (!playerState.musicInfo.id) return
    if (!isEmpty()) void setStop()
    clearSettleTimeout()
    ensureRecoveryScope(info.id)
    guardLog('取链失败，交给失败链')
    advanceFailover('fetch-failed')
  }
  onUnifiedPlayerEvent(async(event) => {
    // 换源闸门：换源期间丢弃旧引擎事件（避免把上一首的收尾事件当成新歌的），但闸门
    // **必须有上界** —— 以前这里直接看 global.lx.gettingUrlId 是否非空，而该值可能永久
    // 残留（详见 isGettingUrlIdGateActive 注释），会把引擎事件永久掐断：不发布
    // nowPlaying（卡片冻结 / 按钮方向反 / 进度条停走）、不派发 trackChanged / ended
    // （自动下一首停摆），而音频照播、App 内进度照走（不经此闸门）—— 正是用户反复
    // 反馈的「有声音但卡片失效、重启才恢复」，也是「失效时在 App 内暂停→播放也无效」
    // 的原因（那两次按键产生的 state 事件同样被闸门丢掉）。
    if (
      event.driver == 'trackPlayer' &&
      (
        isGettingUrlIdGateActive() ||
        (isEmpty(global.lx.playerTrackId) && /\/\/default\/\/restorePlay$/.test(global.lx.playerTrackId))
      )
    ) return
    switch (event.type) {
      case 'state':
        switch (event.state) {
          case 'loading':
            // 重新进入加载态：上一轮的「出声确认」作废（说明那次 playing 是假的）
            clearSettleTimeout()
            // 只『确保表在跑』，不重开计时（重开 = 永远不到期）
            if (!global.lx.isPlayedStop && playerState.musicInfo.id) ensureAwaitingSound('start')
            global.app_event.playerLoadstart()
            setStatusText(global.i18n.t('player__loading'))
            break
          case 'buffering':
            clearSettleTimeout()
            if (!global.lx.isPlayedStop && playerState.musicInfo.id) ensureAwaitingSound('start')
            global.app_event.pause()
            global.app_event.playerWaiting()
            setStatusText(global.i18n.t('player__buffering'))
            break
          case 'playing':
            // 真的出声了：关掉失败兜底看门狗
            stopAwaitingSound()
            // 出声 ≠ 稳定播放：引擎可能 buffering → playing（极短）→ buffering 反复。
            // 只有连续 SETTLE_CONFIRM_MS 没有再进 loading/buffering 才清空失败链预算，
            // 否则一次瞬时 playing 就把预算清零，链路永远从第一步重来（用户实测的
            // 「一直缓冲、一步都没走到下一首」根因之一）。
            clearSettleTimeout()
            settleTimeout = BackgroundTimer.setTimeout(() => {
              settleTimeout = null
              if (awaitingSound) return
              stepCounts.clear()
              stepExtended = false
              guardLog('出声已稳定，重置失败链预算')
            }, SETTLE_CONFIRM_MS)
            // 真的出声了：把这首歌的「无法播放」标记清掉（之前失败过，这次换源/降级成功了），
            // 否则列表会一直把它画成灰色。
            clearUnplayable(playerState.musicInfo.id)
            // 这一首是靠「换音源」救回来的话，把「歌曲 → 音源」记下来
            // （用户 2026-11-18 要求：换音源匹配到歌曲时也要保存）。
            // 只在真的出声之后写 —— 见 pendingAudioSource 的注释。
            if (pendingAudioSource && pendingAudioSource.musicId === playerState.musicInfo.id) {
              rememberAudioSourceMatch(
                pendingAudioSource.musicId,
                pendingAudioSource.apiId,
                pendingAudioSource.apiName,
                playerState.quality,
              )
              guardLog(`换音源成功：${pendingAudioSource.apiName}（已记住这首歌的换音源结果）`)
              pendingAudioSource = null
            } else {
              // 没有发生换源 = 这首歌是用当前生效音源（通常是主源）直接播起来的。
              // 用户 2026-11-19 要求「主源命中了也要记住」：多记一条几乎不占缓存
              // （每首歌最多一条），换来的是「这首歌确实能被哪个源取到链」这条信息，
              // 之后即使用户换了主源、或临时切到别的源，这首歌也会回到能播的那个源。
              rememberCurrentAudioSource(playerState.musicInfo.id, playerState.quality)
            }
            // 连续失败计数清零，恢复「失败就往下跳」的完整兜底预算
            resetPlayFailureGuard()
            setStatusText('')
            if (event.driver == 'nativeFlac') {
              global.lx.playerTrackId = getNativeFlacTrackId()
              // 每次 playing 都恢复音量；高码率音质的“seek 冻结静音”由进度模块的 catchUp
              // 轮询持续维持，不再依赖全局静音标志，避免标志泄漏到其它音质导致“没声音”。
              void setNativeFlacVolume(settingState.setting['player.volume'])
              void setNativeFlacRate(settingState.setting['player.playbackRate'])
              void getPositionStamped().then(async(stamped) => playNowPlaying({ elapsedTime: stamped.position, ...elapsedSnapshotFields(stamped), playbackRate: settingState.setting['player.playbackRate'] }).catch((error) => { reportNowPlayingBridgeFailure('playNowPlaying(nativeFlac)', error) }))
            } else if (Platform.OS == 'ios') {
              void TrackPlayer.setVolume(settingState.setting['player.volume'])
            }
            if (Platform.OS == 'ios' && playerState.musicInfo.id) {
              // Refresh duration/elapsed metadata after playback actually starts so the
              // iOS lockscreen can render an active progress bar.
              void updateMetaData(playerState.musicInfo, true, playerState.lastLyric, true)
            }
            global.app_event.playerPlaying()
            global.app_event.play()
            startPreload()
            break
          case 'paused':
          case 'stopped':
          case 'idle':
            // ⚠️ 这里**不能**关看门狗。引擎卡在缓冲时也会补发 paused/stopped/idle，
            // 旧实现每来一次就 clear 一次 → 看门狗被杀、之后再没人给它开表，
            // 表现就是『一直缓冲中、兜底一步都走不到』。真正的『用户暂停』由
            // isUserPaused() 判定（见 core/player/playIntent.ts）。
            if (event.driver == 'nativeFlac' && event.state != 'paused') global.lx.playerTrackId = ''
            global.app_event.playerPause()
            if (event.driver == 'nativeFlac') void getPositionStamped().then(async(stamped) => pauseNowPlaying({ elapsedTime: stamped.position, ...elapsedSnapshotFields(stamped) }).catch((error) => { reportNowPlayingBridgeFailure('pauseNowPlaying(nativeFlac)', error) }))
            global.app_event.pause()
            // 「到结尾了但引擎只报 stopped/idle」→ 当作播完，接下一首
            // （用户实测：锁屏时个别歌剩 2 秒就停住，见 handlePossibleTrackEnd 注释）
            if (event.state != 'paused') handlePossibleTrackEnd(playerState.musicInfo.id)
            break
        }
        if (global.lx.isPlayedStop) void handleExitApp('Timeout Exit')
        break
      case 'error':
        stopPreload()
        global.app_event.error()
        global.app_event.playerError()
        handleControllerError()
        break
      case 'trackChanged': {
        bumpResourceGeneration()
        global.lx.playerTrackId = event.trackId
        // ⚠️ 不能无条件 reset：每次「恢复动作」都会 setResource → 引擎发 trackChanged，
        // 无条件清预算会让失败链永远停在第一步（旧实现的游标就是这样被打回 0 的）。
        // 只有**歌真的换了**才开新一轮预算。
        const curId = playerState.playMusicInfo.musicInfo?.id
        if (curId && curId !== recoveryTrackId) {
          resetRecoveryState()
        }
        // 新歌进入引擎：重新开表。取链/资源设置那两个回调通常已经开过表，
        // 但 trackChanged 可能晚于它们到达，而 reset 刚刚把表关掉了 —— 不补这一下，
        // 新歌卡缓冲时又回到「没人管」的状态。
        if (!isUserPaused() && event.info?.track != null) ensureAwaitingSound('start')
        if (event.info?.track == null) return
        if (global.lx.isPlayedStop) return handleExitApp('Timeout Exit')
        if (Platform.OS == 'ios' && event.driver == 'trackPlayer') {
          void TrackPlayer.setVolume(settingState.setting['player.volume'])
        }
        if (Platform.OS != 'ios' && event.driver == 'trackPlayer' && isEmpty()) {
          stopPreload()
          await TrackPlayer.pause()
          global.app_event.playerPause()
          global.app_event.pause()
          global.app_event.playerEnded()
          global.app_event.playerEmptied()
          clearDelayNextTimeout()
        }
        break
      }
      case 'ended': {
        // 占位轨道（2 秒静音）播完**不是**「一首歌听完」。
        //
        // 启动恢复时引擎里只装着占位轨（见 core/player/player.ts 的 handleRestorePlay），
        // 它自己走完会发 `ended`。旧逻辑无条件 playNext(true)，于是「打开 App 就自己
        // 开始取链播下一首」——用户 2026-11-16 反馈的开关无效问题的直接触发点。
        // 这里再加一道闸：只要当前不是真实曲目，就不接下一首。
        //
        // ⚠️ 这道闸只对 TrackPlayer（AVPlayer）引擎成立。原生 FLAC 解码器是**另一个引擎**，
        // 起播前会把 TrackPlayer reset + clearTracks（见 engine/resourceLoader.ts），
        // 于是 TrackPlayer 的轨道表是空的、getCurrentTrackId() 返回 '' ——
        // 拿它来判断就会把「一首歌正常播完」当成「占位轨播完」直接丢掉：
        // 用户 2026-11-19 反馈的「开了 FLAC 解码，一首歌播完停在 0:00、不切下一首、
        // 控制中心进度条也不动」就是这么来的（占位轨只会走 TrackPlayer，nativeFlac
        // 激活本身就意味着当前确实是真实曲目）。
        if (event.driver != 'nativeFlac') {
          const endedTrackId = await getCurrentTrackId().catch(() => '')
          if (!endedTrackId || isTempTrack(endedTrackId)) {
            guardLog(`忽略占位轨道的播完事件（${endedTrackId || '无轨道'}），不接下一首`)
            break
          }
          // —— 过早结束守卫（2026-11-20）——
          // 无效 URL / 加载失败时，AVPlayer 可能短暂 loading→playing 一下就直接
          // `PlaybackQueueEnded`，而不是发 `error`。此时这首歌根本没真正播到结尾，
          // 却被当成「正常播完」接下一首 —— 而下一首往往是同平台、同样拿不到链，
          // 于是连续「缓冲中 → 播放完毕 → 切下一首」（用户实测：QQ 歌单冷启动整批中招，
          // kg 正常、稍后再播同一批歌就成功）。真正的『播完』必须满足：内部进度已经
          // 推进过歌曲的大半；进度连一半都没到就 ended 的，按「加载失败」走失败链
          // （换源 / 换平台 / 重试），而不是直接跳下一首。
          const maxTime = playerState.progress.maxPlayTime
          const nowTime = playerState.progress.nowPlayTime
          // 只有「总时长可信（>6s）且进度连一半都没播到」才判定为过早结束。
          // 总时长未知 / 极短文件（≤6s）不做判断，维持原「播完即切」，
          // 避免正常播完（进度 ≈ 时长）被比例误伤。
          if (maxTime > 6 && nowTime >= 0 && nowTime < maxTime * 0.5) {
            guardLog(`过早结束（${nowTime.toFixed(1)}/${maxTime.toFixed(1)}），按加载失败处理 → 失败链`)
            stopPreload()
            stopAwaitingSound()
            clearSettleTimeout()
            clearDelayNextTimeout()
            advanceFailover('ended-premature')
            break
          }
        }
        stopPreload()
        global.lx.playerTrackId = ''
        // 控制中心/锁屏卡片也要停在结尾，不能继续按「播放中」外推进度。
        // nativeFlac 的 ended 会把引擎上下文清掉（此后 getPositionStamped 拿不到
        // 这首歌的位置），所以直接用事件自带的位置，避免把卡片写回 0:00。
        if (Platform.OS == 'ios' && typeof event.position == 'number' && event.position > 0) {
          void pauseNowPlaying({ elapsedTime: Math.max(0, event.position) })
            .catch((error) => { reportNowPlayingBridgeFailure('pauseNowPlaying(ended)', error) })
        }
        global.app_event.playerPause()
        global.app_event.pause()
        global.app_event.playerEnded()
        global.app_event.playerEmptied()
        clearDelayNextTimeout()
        clearSettleTimeout()
        stopAwaitingSound()
        break
      }
    }
  })

  global.app_event.on('musicToggled', () => {
    resetRecoveryState()
    startPreload()
  })
  isInitialized = true
}
