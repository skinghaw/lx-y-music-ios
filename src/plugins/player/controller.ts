import TrackPlayer from 'react-native-track-player'
import { Platform } from 'react-native'
import BackgroundTimer from 'react-native-background-timer'
import { exitApp } from '@/core/common'
import { isGettingUrlIdGateActive, playNext, setMusicUrl } from '@/core/player/player'
import { getNextTryQuality, getLastTryQuality, removeMusicUrl } from '@/core/music/utils'
import { setStatusText } from '@/core/player/playStatus'
import playerState from '@/store/player/state'
import settingState from '@/store/setting/state'
import { pauseNowPlaying, playNowPlaying, reportNowPlayingBridgeFailure } from '@/utils/nativeModules/nowPlaying'
import { startPreload, stopPreload } from '@/core/player/preload'
import { savePlayInfo } from '@/utils/data'
import { notePlayFailure, resetPlayFailureGuard, shouldStopAutoSkip } from '@/core/player/autoSkipGuard'
import { getTargetPlayQuality } from '@/core/player/qualityOverride'
import { markUnplayable, clearUnplayable } from '@/core/player/unplayable'
import { isUserPaused } from '@/core/player/playIntent'
import { setToggleOrderMode } from '@/core/music/toggleOrder'
import { normalizeFailoverChain } from '@/config/playStrategy'
import { getPositionStamped, elapsedSnapshotFields, isEmpty, setStop } from './utils'
import { getNativeFlacTrackId, setNativeFlacRate, setNativeFlacVolume } from './nativeFlac'
import { initUnifiedPlayerEngine, onUnifiedPlayerEvent } from './engine'
import { updateMetaData } from './playList'

let isInitialized = false

const handleExitApp = async(reason: string) => {
  global.lx.isPlayedStop = false
  // 对齐上游 usePlaybackPersistence 的 beforeunload 兜底：退出前把当前进度落盘。
  // time 按开关取值（关闭「记住播放进度」存 0，下次从头播），与常规保存一致
  if (playerState.playMusicInfo.musicInfo && playerState.playMusicInfo.listId) {
    void savePlayInfo({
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
  // 失败链游标：0 = 还没做过任何恢复动作。切歌/成功出声时归零。
  let chainIndex = 0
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


  // 每一步恢复动作的等待时长（默认 10s）。取链本身另有 playUrlTimeout 硬上界
  // （core/player/player.ts 的 withPlayUrlDeadline），这里只管「动作下发后多久没出声
  // 就算这一步失败、进入下一步」。
  const STEP_TIMEOUT_DEFAULT_SEC = 8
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
    if (!settingState.setting['player.autoSkipOnError']) return
    const sec = Number(settingState.setting['player.playUrlTimeout'])
    const fetchMs = (Number.isFinite(sec) && sec > 0 ? sec : 20) * 1000 + 5000
    const waitMs = guardPhase === 'fetch' ? fetchMs : getStepTimeoutMs()
    console.log(`###LXPlayerGuard### 看门狗启动（${guardPhase}，${waitMs}ms，链游标=${chainIndex}）`)
    guardTimeout = BackgroundTimer.setTimeout(() => {
      guardTimeout = null
      handleGuardTick(waitMs)
    }, waitMs)
  }

  /**
   * 开始等这首歌出声。
   * @param phase fetch = 还在取播放地址；start = 地址已交给引擎，等它真的出声
   */
  const beginAwaitingSound = (phase: 'fetch' | 'start') => {
    if (!settingState.setting['player.autoSkipOnError']) {
      console.log('###LXPlayerGuard### 自动跳歌已关闭，不启动失败兜底看门狗')
      return
    }
    if (isUserPaused()) {
      console.log('###LXPlayerGuard### 用户主动暂停，不启动失败兜底看门狗')
      return
    }
    const info = playerState.playMusicInfo.musicInfo
    if (!info) return
    awaitingSound = true
    awaitingTrackId = info.id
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

  const handleGuardTick = (waitMs: number) => {
    if (!awaitingSound) return
    if (global.lx.isPlayedStop) {
      stopAwaitingSound()
      return
    }
    // 用户主动暂停：绝不动播放（这条是「缓冲卡住」与「用户按了暂停」的分界线，
    // 见 core/player/playIntent.ts 的说明）
    if (isUserPaused()) {
      console.log('###LXPlayerGuard### 用户已暂停，停止兜底')
      stopAwaitingSound()
      return
    }
    const info = playerState.playMusicInfo.musicInfo
    if (!info) {
      stopAwaitingSound()
      return
    }
    if (info.id !== awaitingTrackId) {
      console.log('###LXPlayerGuard### 歌曲已切换，作废本轮兜底')
      stopAwaitingSound()
      return
    }
    // 换源 / 降音质刚刚下发、正在搜别的平台时给它跑完的机会：只延长一次，
    // 否则 10s 一到就把一次本来能成功的换源掐断，用户会感觉「换源根本没用」。
    if (!stepExtended && isGettingUrlIdGateActive()) {
      stepExtended = true
      console.log('###LXPlayerGuard### 取链仍在进行，本步延长一轮')
      armGuard()
      return
    }
    stepExtended = false
    console.log(`###LXPlayerGuard### ${waitMs}ms 未出声，推进失败链（游标=${chainIndex}）`)
    guardPhase = 'start'
    if (runFailoverStep()) {
      armGuard()
      return
    }
    stopAwaitingSound()
    failoverToNext('stuck')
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
  const runFailoverStep = (): boolean => {
    const info = playerState.playMusicInfo.musicInfo
    if (!info) return false
    // 每进入新的一步，重新获得一次「因取链进行中而延长」的机会
    stepExtended = false
    const chain = getFailoverChain()

    while (chainIndex < chain.length) {
      const step = chain[chainIndex++]
      switch (step) {
        case 'playNext':
          // 用户把「下一首」排在了某个位置：到这里就结束恢复尝试
          return false
        case 'switchSource':
        case 'switchPlatform': {
          const isPlatform = step === 'switchPlatform'
          // 候选平台按哪张顺序表排，由「走到的是哪一步」决定
          setToggleOrderMode(isPlatform ? 'platform' : 'source')
          console.log(`###LXPlayerGuard### 失败链步骤 ${step}（游标=${chainIndex}）`)
          setStatusText(global.i18n.t(isPlatform ? 'toggle_platform_try' : 'toggle_source_try'))
          // force：闸门可能正压着这首歌（之前那次取链没 settle），不 force 会被挡掉
          setMusicUrl(info, true, undefined, true)
          return true
        }
        case 'lowerQuality': {
          // 本地文件没有「音质档位」概念，跳过这一步继续看后面
          if (!('source' in info) || info.source == 'local') break
          const onlineInfo = info
          const urlSourceInfo = (onlineInfo.meta.toggleMusicInfo ?? onlineInfo)
          const lastQuality = getLastTryQuality(urlSourceInfo.id) ?? getLastTryQuality(onlineInfo.id)
          const nextQuality = getNextTryQuality(
            getTargetPlayQuality(onlineInfo.id),
            urlSourceInfo,
            lastQuality,
          )
          if (!nextQuality) break
          console.log(`###LXPlayerGuard### 失败链步骤 lowerQuality → ${nextQuality}（游标=${chainIndex}）`)
          if (lastQuality) {
            void removeMusicUrl(urlSourceInfo, lastQuality).catch(() => {})
            if (urlSourceInfo !== onlineInfo) {
              void removeMusicUrl(onlineInfo as LX.Music.MusicInfo, lastQuality).catch(() => {})
            }
          }
          setMusicUrl(onlineInfo, true, nextQuality)
          setStatusText(global.i18n.t('player__refresh_url'))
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
    if (global.lx.isPlayedStop) return
    if (isUserPaused()) return
    const info = playerState.playMusicInfo.musicInfo
    if (!info) return
    // 地址到手：从「取链阶段」切到「起播阶段」，重新计时（取链那一段的余量不再需要）
    awaitingSound = true
    awaitingTrackId = info.id
    guardPhase = 'start'
    clearGuard()
    if (!settingState.setting['player.autoSkipOnError']) return
    armGuard()
  }

  /**
   * 开始取播放地址（core/player/player.ts 的 setMusicUrl 入口回调）。
   * 取链阶段单独计时 —— 平台没资源时这一段会一直挂着，不产生任何引擎事件。
   */
  ;(global.lx as any).onPlayerLoadStart = () => {
    if (global.lx.isPlayedStop) return
    const info = playerState.playMusicInfo.musicInfo
    if (!info) return
    // 新的一次取链：链游标归零（换歌 / 重试都要重新走完整条链）
    if (awaitingTrackId !== info.id) {
      chainIndex = 0
      stepExtended = false
    }
    beginAwaitingSound('fetch')
  }

  const clearDelayNextTimeout = () => {
    if (!delayNextTimeout) return
    BackgroundTimer.clearTimeout(delayNextTimeout)
    delayNextTimeout = null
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
    setStatusText(global.i18n.t('player__error'))
    // 在歌单里留下痕迹：这首歌所有平台/音质都失败了，列表把它画灰
    markUnplayable(playerState.playMusicInfo.musicInfo?.id)
    notePlayFailure()
    if (shouldStopAutoSkip()) {
      console.log(`###LXPlayerGuard### 连续播放失败达到上限，停止自动跳歌（${reason}）`)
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
      console.log('###LXPlayerGuard### 兜底跳下一首')
      void playNext(true)
    }, 1200)
  }

  const resetRecoveryState = () => {
    chainIndex = 0
    stepExtended = false
    clearDelayNextTimeout()
    stopAwaitingSound()
  }

  const handleControllerError = () => {
    if (!playerState.musicInfo.id) return
    if (global.lx.isPlayedStop) return
    if (!isEmpty()) void setStop()

    // 引擎直接报错 → 立刻推进失败链（不必等看门狗到期）。
    // 链的顺序由「设置 → 播放设置 → 播放失败时处理策略」决定，默认为
    // 换源 → 换平台 → 降音质 → 下一首；用户可自行上移/下移/删掉某一步。
    if (runFailoverStep()) {
      guardPhase = 'start'
      armGuard()
      return
    }
    stopAwaitingSound()
    failoverToNext('strategy-exhausted')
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
            // 只『确保表在跑』，不重开计时（重开 = 永远不到期）
            if (!global.lx.isPlayedStop && playerState.musicInfo.id) ensureAwaitingSound('start')
            global.app_event.playerLoadstart()
            setStatusText(global.i18n.t('player__loading'))
            break
          case 'buffering':
            if (!global.lx.isPlayedStop && playerState.musicInfo.id) ensureAwaitingSound('start')
            global.app_event.pause()
            global.app_event.playerWaiting()
            setStatusText(global.i18n.t('player__buffering'))
            break
          case 'playing':
            // 真的出声了：关掉失败兜底看门狗，并把链游标归零
            stopAwaitingSound()
            chainIndex = 0
            stepExtended = false
            // 真的出声了：把这首歌的「无法播放」标记清掉（之前失败过，这次换源/降级成功了），
            // 否则列表会一直把它画成灰色。
            clearUnplayable(playerState.musicInfo.id)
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
      case 'trackChanged':
        global.lx.playerTrackId = event.trackId
        // 切歌（含兜底跳歌）重新开始一轮看门狗预算
        resetRecoveryState()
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
      case 'ended':
        stopPreload()
        global.lx.playerTrackId = ''
        global.app_event.playerPause()
        global.app_event.pause()
        global.app_event.playerEnded()
        global.app_event.playerEmptied()
        clearDelayNextTimeout()
        stopAwaitingSound()
        break
    }
  })

  global.app_event.on('musicToggled', () => {
    resetRecoveryState()
    startPreload()
  })
  isInitialized = true
}
