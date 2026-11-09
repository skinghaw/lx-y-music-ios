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

  let loadingTimeout: number | null = null
  let delayNextTimeout: number | null = null
  // 失败链游标：0 = 还没做过任何恢复动作。切歌/成功出声时归零。
  let chainIndex = 0
  // 本轮步骤是否已「因为取链还在跑」延长过一次（避免把正在换源的请求打断）
  let stepExtended = false
  // 取链看门狗（从「开始取地址」到「资源交给引擎」）
  let fetchTimeout: number | null = null


  const clearLoadingTimeout = () => {
    if (!loadingTimeout) return
    BackgroundTimer.clearTimeout(loadingTimeout)
    loadingTimeout = null
  }

  // 每一步恢复动作的等待时长（默认 12s）。取链本身另有 30s 硬上界
  // （core/player/player.ts 的 withPlayUrlDeadline），这里只管「动作下发后多久没出声
  // 就算这一步失败、进入下一步」。
  const STEP_TIMEOUT_DEFAULT_SEC = 12
  const getStepTimeoutMs = () => {
    const sec = Number(settingState.setting['player.failoverStepTimeout'])
    const safeSec = Number.isFinite(sec) && sec >= 5 ? sec : STEP_TIMEOUT_DEFAULT_SEC
    return safeSec * 1000
  }

  const getFailoverChain = () => normalizeFailoverChain(settingState.setting['player.failoverChain'])

  /**
   * 执行失败处理链的**下一步**（2026-11-09 用户需求：顺序要能自己调）。
   *
   * 返回 true  = 已下发一个恢复动作，调用方重新开始看门狗计时；
   * 返回 false = 链已走完（或遇到 playNext），调用方进入终态兜底（标记 + 下一首）。
   *
   * 注意：换源本身在取链层完成（core/player/player.ts 的 allowToggleSource），
   * 这里只负责「按用户排的顺序，决定下一个动作是什么」。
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
        case 'switchSource': {
          setStatusText(global.i18n.t('toggle_source_try'))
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

  const startLoadingTimeout = () => {
    // 【对齐上游】autoSkipOnError 关闭时不启动加载超时看门狗（URL 失效不自动刷新/
    // 跳歌），完全交由用户手动处理。
    if (!settingState.setting['player.autoSkipOnError']) {
      console.log('###LXPlayerGuard### 自动跳歌已关闭，不启动起播看门狗')
      return
    }
    // ⚠️ 已经在计时就**续命都不续**（直接返回）。
    // 这是 2026-11-09 用户实测「部分歌曲一直缓冲中、切换策略失效」的根因：
    // 引擎卡在缓冲时会反复发 buffering/loading，旧实现每来一次就 clear 后重设 25s，
    // 于是看门狗永远不会到期 —— 既没有 error 事件（策略机不启动），也没有刷新，
    // 状态条永远停在「缓冲中」。手动换源之所以正常，是因为它绕过了整条自动链。
    if (loadingTimeout) return
    const timeoutMs = getStepTimeoutMs()
    console.log(`###LXPlayerGuard### 起播看门狗启动（${timeoutMs}ms，链游标=${chainIndex}）`)
    loadingTimeout = BackgroundTimer.setTimeout(() => {
      loadingTimeout = null
      if (global.lx.isPlayedStop) return
      // 判定用 playMusicInfo（书签/歌单里那一首），不要用 playerState.musicInfo.id ——
      // 资源刚交给引擎时后者可能还没写入，旧写法会直接 return，看门狗等于没启动，
      // 而且之后没有第二次机会（buffering 只在状态变化时发一次）。
      const info = playerState.playMusicInfo.musicInfo
      if (!info) return
      // 换源 / 降音质刚刚下发、取链闸门仍在活跃（正在搜别的平台）时，给它跑完的机会：
      // 只延长一次，且只在链的前两步。否则 12s 一到就把一次「本来能成功的换源」打断，
      // 推到下一步甚至直接跳歌 —— 用户会感觉「换源根本没用」。
      if (!stepExtended && chainIndex <= 1 && isGettingUrlIdGateActive()) {
        stepExtended = true
        console.log('###LXPlayerGuard### 取链仍在进行，本步延长一轮')
        startLoadingTimeout()
        return
      }
      stepExtended = false
      console.log(`###LXPlayerGuard### ${timeoutMs}ms 未出声，推进失败链（游标=${chainIndex}）`)
      // 还有下一步可走 → 下发动作并重新计时；链走完 → 兜底跳下一首
      if (runFailoverStep()) {
        startLoadingTimeout()
        return
      }
      failoverToNext('stuck-buffering')
    }, timeoutMs)
  }

  /**
   * 资源已交给引擎（plugins/player/utils.ts 的 setResource 回调）。
   *
   * 这是「起播看门狗」的**主入口**：不再等引擎的 loading / buffering 事件。
   * 那两类事件在换源闸门活跃时会被本文件顶部的事件闸门整体丢弃，而「平台没资源、
   * URL 拿到了但放不出来」恰恰就发生在闸门刚关闭的窗口里 —— 旧实现于是完全不启动
   * 看门狗，界面永远停在缓冲中，失败链一步都走不到。
   */
  ;(global.lx as any).onPlayerResourceSet = () => {
    if (global.lx.isPlayedStop) return
    // 地址拿到了：取链看门狗使命结束，换成「起播看门狗」
    clearFetchTimeout()
    startLoadingTimeout()
  }

  /**
   * 开始取播放地址（core/player/player.ts 的 setMusicUrl 入口回调）。
   * 取链阶段单独计时 —— 平台没资源时这一段会一直挂着，不产生任何引擎事件。
   */
  ;(global.lx as any).onPlayerLoadStart = () => {
    if (global.lx.isPlayedStop) return
    startFetchTimeout()
  }

  const clearDelayNextTimeout = () => {
    if (!delayNextTimeout) return
    BackgroundTimer.clearTimeout(delayNextTimeout)
    delayNextTimeout = null
  }

  /**
   * 取链看门狗：从「开始取播放地址」到「地址交给引擎」这段。
   *
   * 为什么必须有这一条（2026-11-09 用户实测）：
   *   平台**没有这首歌的资源**时，取链会一直挂着不 settle。这个阶段既不产生
   *   `state: loading/buffering` 事件，也没有 error —— 于是「起播看门狗」永远没机会
   *   启动（它是从资源设置开始算的），后面整条失败链（换源 / 降音质 / 跳下一首 /
   *   画灰）一步都走不到。用户看到的就是「一直缓冲中、日志为零、设置全成摆设」。
   *
   * 时长 = 单曲取链上限（player.playUrlTimeout，默认 30s）+ 5s 余量：
   * 取链层自己有同值的硬上界，这里只是「连硬上界都没生效」时的最后保险。
   */
  const clearFetchTimeout = () => {
    if (!fetchTimeout) return
    BackgroundTimer.clearTimeout(fetchTimeout)
    fetchTimeout = null
  }

  const startFetchTimeout = () => {
    if (!settingState.setting['player.autoSkipOnError']) return
    clearFetchTimeout()
    const sec = Number(settingState.setting['player.playUrlTimeout'])
    const timeoutMs = (Number.isFinite(sec) && sec > 0 ? sec : 30) * 1000 + 5000
    console.log(`###LXPlayerGuard### 取链看门狗启动（${timeoutMs}ms）`)
    fetchTimeout = BackgroundTimer.setTimeout(() => {
      fetchTimeout = null
      if (global.lx.isPlayedStop) return
      console.log(`###LXPlayerGuard### 取链超时（${timeoutMs}ms 未拿到地址），推进失败链（游标=${chainIndex}）`)
      if (runFailoverStep()) {
        // 新一轮取链开始，看门狗由 onPlayerLoadStart 重新启动
        return
      }
      failoverToNext('fetch-timeout')
    }, timeoutMs)
  }

  /**
   * 终态兜底：标记这一首播不出来，然后跳到下一首。
   *
   * 用户要求（2026-11-09）：能播就播，播不了就下一首 —— 切下一首是**兜底**，
   * 不要让播放器停在「音频加载出错」上。只有两种情况例外：
   *   ① 用户关掉了「播放失败时自动跳下一首」（明确的个人选择，尊重它）；
   *   ② 连续失败达到设置上限（没网时避免把整张歌单跳空，见 autoSkipGuard）。
   */
  const failoverToNext = (reason: string = 'error') => {
    setStatusText(global.i18n.t('player__error'))
    // 在歌单里留下痕迹：这首歌所有平台/音质都失败了，列表把它画灰
    markUnplayable(playerState.playMusicInfo.musicInfo?.id)
    notePlayFailure()
    if (shouldStopAutoSkip()) {
      // 连续失败过多：停在这里并给出明确状态，等用户处理网络 / 换源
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
      void playNext(true)
    }, 1200)
  }

  const resetRecoveryState = () => {
    chainIndex = 0
    stepExtended = false
    clearDelayNextTimeout()
    clearLoadingTimeout()
    clearFetchTimeout()
  }

  const handleControllerError = () => {
    if (!playerState.musicInfo.id) return
    clearLoadingTimeout()
    if (global.lx.isPlayedStop) return
    if (!isEmpty()) void setStop()

    // 引擎直接报错 → 立刻推进失败链（不必等看门狗到期）。
    // 链的顺序由「设置 → 播放设置 → 播放失败时处理策略」决定，默认
    // 换源 → 降音质 → 下一首；用户可自行上移/下移/删掉某一步。
    if (runFailoverStep()) {
      startLoadingTimeout()
      return
    }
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
            if (!global.lx.isPlayedStop && playerState.musicInfo.id) startLoadingTimeout()
            global.app_event.playerLoadstart()
            setStatusText(global.i18n.t('player__loading'))
            break
          case 'buffering':
            if (!global.lx.isPlayedStop && playerState.musicInfo.id) startLoadingTimeout()
            global.app_event.pause()
            global.app_event.playerWaiting()
            setStatusText(global.i18n.t('player__buffering'))
            break
          case 'playing':
            clearLoadingTimeout()
            clearFetchTimeout()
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
            clearLoadingTimeout()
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
          clearLoadingTimeout()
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
        clearLoadingTimeout()
        break
    }
  })

  global.app_event.on('musicToggled', () => {
    resetRecoveryState()
    startPreload()
  })
  isInitialized = true
}
