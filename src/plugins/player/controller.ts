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

  let retryNum = 0
  let loadingTimeout: number | null = null
  let delayNextTimeout: number | null = null
  // 加载看门狗走到的阶段：0=第一次（重取地址）1=第二次（跳歌）
  let loadingStage = 0


  const clearLoadingTimeout = () => {
    if (!loadingTimeout) return
    BackgroundTimer.clearTimeout(loadingTimeout)
    loadingTimeout = null
  }

  // 单轮看门狗时长。取链本身有 30s 硬上界（core/player/player.ts 的
  // withPlayUrlDeadline），这里只管「地址拿到了但一直没出声」的缓冲卡死。
  const LOADING_WATCHDOG_MS = 18000

  const startLoadingTimeout = () => {
    // 【对齐上游】autoSkipOnError 关闭时不启动加载超时看门狗（URL 失效不自动刷新/
    // 跳歌），完全交由用户手动处理。
    if (!settingState.setting['player.autoSkipOnError']) return
    // ⚠️ 已经在计时就**续命都不续**（直接返回）。
    // 这是 2026-11-09 用户实测「部分歌曲一直缓冲中、切换策略失效」的根因：
    // 引擎卡在缓冲时会反复发 buffering/loading，旧实现每来一次就 clear 后重设 25s，
    // 于是看门狗永远不会到期 —— 既没有 error 事件（策略机不启动），也没有刷新，
    // 状态条永远停在「缓冲中」。手动换源之所以正常，是因为它绕过了整条自动链。
    if (loadingTimeout) return
    loadingTimeout = BackgroundTimer.setTimeout(() => {
      loadingTimeout = null
      if (global.lx.isPlayedStop) return
      const info = playerState.playMusicInfo.musicInfo
      if (!info || !playerState.musicInfo.id) return
      if (loadingStage === 0) {
        loadingStage = 1
        setStatusText(global.i18n.t('player__refresh_url'))
        // force：闸门可能正压着这首歌（请求没 settle 时旧实现会把重取挡掉）
        setMusicUrl(info, true, undefined, true)
        startLoadingTimeout()
        return
      }
      // 第二轮仍无声音：不再等待，交给兜底跳歌（不是停止播放）
      loadingStage = 0
      failoverToNext('stuck-buffering')
    }, LOADING_WATCHDOG_MS)
  }

  const clearDelayNextTimeout = () => {
    if (!delayNextTimeout) return
    BackgroundTimer.clearTimeout(delayNextTimeout)
    delayNextTimeout = null
  }

  /**
   * 终态兜底：跳到下一首。
   *
   * 用户要求（2026-11-09）：能播就播，播不了就下一首 —— 切下一首是**兜底**，
   * 不要让播放器停在「音频加载出错」上。所以这里默认就往下走，只有两种情况例外：
   *   ① 用户关掉了「播放失败时自动跳下一首」（明确的个人选择，尊重它）；
   *   ② 连续失败达到设置上限（没网时避免把整张歌单跳空，见 autoSkipGuard）。
   */
  const failoverToNext = (reason: string = 'error') => {
    setStatusText(global.i18n.t('player__error'))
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
    retryNum = 0
    loadingStage = 0
    clearDelayNextTimeout()
    clearLoadingTimeout()
  }

  const handleControllerError = () => {
    if (!playerState.musicInfo.id) return
    clearLoadingTimeout()
    loadingStage = 0
    if (global.lx.isPlayedStop) return
    if (!isEmpty()) void setStop()

    // 【失败策略】由设置 → 播放设置里的「播放失败策略」决定（默认自动切换音源）：
    //   playNext       → 直接进入终态（交给下面的兜底跳歌）
    //   lowerQuality   → 只降音质重试，不刷新 URL、不换源
    //   toggleSource   → 降音质 → 刷新一次 URL（换源已在取链层按「参与音源」顺序做过）
    //   togglePlatform → 同上，但候选按「平台优先级」排序
    //
    // 注意执行顺序：**换源在取链层**（getMusicPlayUrl 的 allowToggleSource），
    // 所以这里的「刷新一次 URL」实际是「把降音质后的地址重新取一次，顺带再换一次源」，
    // 只做一次就够 —— 旧实现刷 2 次同一个失效地址，白等 30s 才跳歌。
    const strategy = settingState.setting['player.playStrategy'] as string
    if (strategy !== 'playNext' && playerState.playMusicInfo.musicInfo) {
      const currentMusicInfo = playerState.playMusicInfo.musicInfo
      // ① 高音质 URL 可能返回无法解码的加密内容，逐级降低音质重试（在线、非本地）
      if ('source' in currentMusicInfo && currentMusicInfo.source != 'local') {
        const onlineInfo = currentMusicInfo
        const urlSourceInfo = (onlineInfo.meta.toggleMusicInfo ?? onlineInfo)
        const lastQuality = getLastTryQuality(urlSourceInfo.id) ?? getLastTryQuality(currentMusicInfo.id)
        const nextQuality = getNextTryQuality(getTargetPlayQuality(currentMusicInfo.id), urlSourceInfo, lastQuality)
        if (nextQuality) {
          if (lastQuality) {
            void removeMusicUrl(urlSourceInfo, lastQuality).catch(() => {})
            if (urlSourceInfo !== currentMusicInfo) void removeMusicUrl(currentMusicInfo as LX.Music.MusicInfo, lastQuality).catch(() => {})
          }
          setMusicUrl(currentMusicInfo, true, nextQuality)
          setStatusText(global.i18n.t('player__refresh_url'))
          return
        }
      }
      // ② 再整体重取一次地址（换源 / 刷新都在取链层完成；lowerQuality 策略跳过这步，
      //    用户要的就是「只降音质，不反复刷同一个失效地址」）
      if (strategy !== 'lowerQuality' && retryNum < 1) {
        retryNum++
        setMusicUrl(currentMusicInfo, true, undefined, true)
        setStatusText(global.i18n.t('player__refresh_url'))
        return
      }
    }

    // ③ 全部失败：兜底跳下一首（不停止播放）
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
            loadingStage = 0
            // 真的出声了：连续失败计数清零，恢复「失败就往下跳」的完整兜底预算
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
