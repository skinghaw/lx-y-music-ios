import { memo, useMemo } from 'react'
import { StyleSheet, View } from 'react-native'

import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import { scaleSizeW } from '@/utils/pixelRatio'

/**
 * 播放页「毛玻璃卡片」底板（复刻 KMusic 播放页的半透明卡片观感）。
 *
 * 这是一个**纯视觉层**：
 * - 绝对定位在最底层内容之上、封面/信息区之下；
 * - pointerEvents="none"，不拦截任何手势；
 * - 不含 transform、不改动任何子元素的位置与尺寸；
 * - 自身没有 overflow: 'hidden'，且不包裹旋转封面（避免 iOS 上
 *   clipsToBounds + transform 把旋转封面剔除出渲染树导致白屏）。
 *
 * 项目未引入原生 blur 库，真正的「模糊」由 MistBackground 用
 * RN Image 的 blurRadius 提供；本组件只负责半透明卡底 + 圆角 + 细边框。
 */
const GlassCard = memo(() => {
  const theme = useTheme()
  const style = useSettingValue('playDetail.nowPlayingStyle') as string

  const palette = useMemo(() => {
    // 深色主题用极淡的白，浅色主题用较明显的白，保证卡片能被感知到又不压字。
    return theme.isDark
      ? { bg: 'rgba(255, 255, 255, 0.07)', border: 'rgba(255, 255, 255, 0.14)' }
      : { bg: 'rgba(255, 255, 255, 0.46)', border: 'rgba(255, 255, 255, 0.75)' }
  }, [theme])

  if (style !== 'glass') return null

  return (
    <View
      pointerEvents="none"
      style={[styles.card, { backgroundColor: palette.bg, borderColor: palette.border }]}
    />
  )
})

export default GlassCard

const styles = StyleSheet.create({
  card: {
    position: 'absolute',
    // 四周留边形成卡片轮廓；不改变内部布局，只做背景。
    top: scaleSizeW(8),
    left: scaleSizeW(10),
    right: scaleSizeW(10),
    bottom: scaleSizeW(2),
    borderRadius: 26,
    borderWidth: StyleSheet.hairlineWidth,
    // 轻阴影增强卡片层次（仅 iOS；安卓走 elevation）
    shadowColor: '#000',
    shadowOpacity: 0.07,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 2,
  },
})
