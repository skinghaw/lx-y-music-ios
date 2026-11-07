import { memo, useMemo } from 'react'

import { View, StyleSheet, Image as RNImage } from 'react-native'

import { defaultHeaders } from '@/components/common/Image'
import { usePlayerMusicInfo } from '@/store/player/hook'
import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'

/**
 * 播放页「柔雾氛围」背景（复刻 KMusic 的 播放页样式 = 柔雾氛围）。
 *
 * 实现：把当前封面放大后用 iOS 原生高斯模糊（RN Image 的 blurRadius）铺底，
 * 再叠加主题色遮罩压暗，保证前景封面/文字的可读性。
 *
 * 说明：
 * - 这里必须用 RN 内置 Image 而不是项目封装的 Image（后者基于 FastImage，不支持 blurRadius）。
 * - 本组件只做背景，绝对定位在最底层，且不含任何 transform，
 *   避免 iOS 上 clipsToBounds + transform 导致旋转封面白屏。
 */
const MistBackground = memo(() => {
  const musicInfo = usePlayerMusicInfo()
  const theme = useTheme()
  const style = useSettingValue('playDetail.nowPlayingStyle') as string

  const tint = useMemo(() => {
    return typeof theme['c-primary'] === 'string' ? theme['c-primary'] : '#2FA8A0'
  }, [theme])

  // mist = 纯柔雾背景；glass = 柔雾背景 + 毛玻璃卡片（卡片由 GlassCard 提供，
  // 这里的模糊层是卡片的「背后内容」，没有它卡片会显得浮在纯色上、失去毛玻璃感）。
  if (style !== 'mist' && style !== 'glass') return null

  // glass 模式下减弱压暗遮罩，让背景保留更多封面色，
  // 否则背景被洗成接近纯白，半透明卡片浮在上面看不出「玻璃」层次。
  const isGlass = style === 'glass'

  const pic = musicInfo.pic
  if (!pic) return null

  return (
    <View pointerEvents="none" style={styles.container}>
      <RNImage
        source={{ uri: pic, headers: defaultHeaders }}
        style={styles.blurImage}
        blurRadius={38}
        resizeMode="cover"
      />
      <View
        style={[
          styles.scrim,
          { backgroundColor: theme['c-content-background'], opacity: isGlass ? 0.34 : 0.6 },
        ]}
      />
      <View
        style={[
          styles.tint,
          { backgroundColor: tint, opacity: isGlass ? 0.16 : 0.12 },
        ]}
      />
    </View>
  )
})

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  blurImage: {
    position: 'absolute',
    top: -60,
    left: -60,
    right: -60,
    bottom: -60,
    opacity: 0.9,
  },
  scrim: {
    ...StyleSheet.absoluteFillObject,
    opacity: 0.6,
  },
  tint: {
    ...StyleSheet.absoluteFillObject,
    opacity: 0.12,
  },
})

export default MistBackground
