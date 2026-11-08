import playerState from '@/store/player/state'
import { isWidgetSupported, updateWidgetNowPlaying } from '@/utils/nativeModules/widget'

/**
 * 桌面小组件的播放状态推送。
 *
 * 只在「播放信息 / 播放状态」变化时推一次，避免每秒写 UserDefaults：
 * 小组件展示的是歌名、歌手和播放/暂停，不需要进度。
 */
const pushNowPlaying = () => {
  const current = playerState.playMusicInfo.musicInfo
  if (!current) {
    updateWidgetNowPlaying({ title: '', artist: '', isPlaying: false })
    return
  }
  const musicInfo = 'progress' in current ? current.metadata.musicInfo : current
  updateWidgetNowPlaying({
    title: musicInfo.name ?? '',
    artist: musicInfo.singer ?? '',
    isPlaying: playerState.isPlay,
  })
}

export default () => {
  if (!isWidgetSupported) return () => {}

  pushNowPlaying()

  let lastKey = ''
  const handleChange = () => {
    const current = playerState.playMusicInfo.musicInfo
    const musicInfo = current ? ('progress' in current ? current.metadata.musicInfo : current) : null
    const key = `${musicInfo?.id ?? ''}|${playerState.isPlay}`
    if (key === lastKey) return
    lastKey = key
    pushNowPlaying()
  }
  lastKey = (() => {
    const current = playerState.playMusicInfo.musicInfo
    const musicInfo = current ? ('progress' in current ? current.metadata.musicInfo : current) : null
    return `${musicInfo?.id ?? ''}|${playerState.isPlay}`
  })()

  global.state_event.on('playMusicInfoChanged', handleChange)
  global.state_event.on('playStateChanged', handleChange)

  return () => {
    global.state_event.off('playMusicInfoChanged', handleChange)
    global.state_event.off('playStateChanged', handleChange)
  }
}
