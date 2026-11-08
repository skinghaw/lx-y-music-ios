import playerState from '@/store/player/state'
import { isWidgetSupported, updateWidgetNowPlaying } from '@/utils/nativeModules/widget'

/**
 * 桌面小组件的播放状态推送。
 *
 * 推送时机：
 *   1. 换歌 / 播放 / 暂停 —— 立即推，带上当前进度；
 *   2. 播放中每 20 秒补一次进度 —— 用户拖进度条后能纠偏。
 * 小组件本身会按「进度 + 时间戳」外推，所以不必每秒写 UserDefaults。
 *
 * 注意：iOS 在后台播放音频时 JS 仍会运行（UIBackgroundModes audio），
 * 所以后台切歌、暂停同样能推上去；App 被系统彻底挂起后才靠 widget 自己的
 * 时间外推继续走进度条。
 */
const PUSH_INTERVAL_MS = 20_000

const resolveMusicInfo = () => {
  const current = playerState.playMusicInfo.musicInfo
  if (!current) return null
  return 'progress' in current ? current.metadata.musicInfo : current
}

const pushNowPlaying = () => {
  const musicInfo = resolveMusicInfo()
  if (!musicInfo) {
    updateWidgetNowPlaying({ title: '', artist: '', isPlaying: false })
    return
  }
  updateWidgetNowPlaying({
    title: musicInfo.name ?? '',
    artist: musicInfo.singer ?? '',
    isPlaying: playerState.isPlay,
    songId: musicInfo.id,
    coverUrl: (musicInfo.meta as any)?.picUrl ?? undefined,
    position: playerState.progress.nowPlayTime,
    duration: playerState.progress.maxPlayTime,
  })
}

export default () => {
  if (!isWidgetSupported) return () => {}

  pushNowPlaying()

  let lastKey = ''
  const buildKey = () => {
    const musicInfo = resolveMusicInfo()
    return `${musicInfo?.id ?? ''}|${playerState.isPlay}`
  }
  lastKey = buildKey()

  const handleChange = () => {
    const key = buildKey()
    if (key === lastKey) return
    lastKey = key
    pushNowPlaying()
  }

  global.state_event.on('playMusicInfoChanged', handleChange)
  global.state_event.on('playStateChanged', handleChange)

  // 播放中定期补进度（暂停时不写，避免无意义唤醒 widget 刷新）
  const timer = setInterval(() => {
    if (!playerState.isPlay) return
    pushNowPlaying()
  }, PUSH_INTERVAL_MS)

  return () => {
    clearInterval(timer)
    global.state_event.off('playMusicInfoChanged', handleChange)
    global.state_event.off('playStateChanged', handleChange)
  }
}
