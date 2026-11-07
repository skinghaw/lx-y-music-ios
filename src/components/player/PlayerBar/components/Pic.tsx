import { StyleSheet, TouchableOpacity } from 'react-native'
import { navigations } from '@/navigation'
import { usePlayerMusicInfo } from '@/store/player/hook'
import { scaleSizeH } from '@/utils/pixelRatio'
import commonState from '@/store/common/state'
import playerState from '@/store/player/state'
import { LIST_IDS } from '@/config/constant'
import Image from '@/components/common/Image'
import { useCallback, useMemo, useRef } from 'react'
import { useSettingValue } from '@/store/setting/hook'
import { setLoadErrorPicUrl, setMusicInfo } from '@/core/player/playInfo'

const PIC_HEIGHT = scaleSizeH(46)

const styles = StyleSheet.create({
  image: {
    width: PIC_HEIGHT,
    height: PIC_HEIGHT,
    borderRadius: 2,
  },
})

export default ({ isHome }: { isHome: boolean }) => {
  const musicInfo = usePlayerMusicInfo()
  const longPressedRef = useRef(false)
  // 悬浮播放器形状（设置 → 主题 → 播放界面）：圆角保留原有观感，圆形取半边长。
  const floatingShape = useSettingValue('playDetail.floatingPlayerShape') as string
  const imageStyle = useMemo(
    () => [styles.image, { borderRadius: floatingShape === 'circle' ? PIC_HEIGHT / 2 : 2 }],
    [floatingShape]
  )

  const handlePress = () => {
    if (longPressedRef.current) {
      longPressedRef.current = false
      return
    }
    if (!musicInfo.id) return
    navigations.pushPlayDetailScreen(commonState.componentIds[commonState.componentIds.length - 1]?.id!)
  }

  const handleLongPress = () => {
    longPressedRef.current = true
    if (!isHome) return
    const listId = playerState.playMusicInfo.listId
    if (!listId || listId == LIST_IDS.DOWNLOAD) return
    global.app_event.jumpListPosition()
  }

  const handleError = useCallback((url: string | number) => {
    setLoadErrorPicUrl(url as string)
    setMusicInfo({
      pic: null,
    })
  }, [])

  return (
    <TouchableOpacity onLongPress={handleLongPress} onPress={handlePress} activeOpacity={0.7}>
      <Image
        url={musicInfo.pic}
        style={imageStyle}
        onError={handleError}
      />
    </TouchableOpacity>
  )
}

// const styles = StyleSheet.create({
//   playInfoImg: {

//   },
// })
