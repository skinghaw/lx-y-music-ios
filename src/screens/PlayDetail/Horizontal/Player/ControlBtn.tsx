import { StyleSheet, TouchableOpacity, View, useWindowDimensions } from 'react-native'
import { Icon } from '@/components/common/Icon'
import { useTheme } from '@/store/theme/hook'
// import { useIsPlay } from '@/store/player/hook'
import { playNext, playPrev, togglePlay } from '@/core/player/player'
// import { scaleSizeW } from '@/utils/pixelRatio'
import { useIsPlay } from '@/store/player/hook'
import { useLayout } from '@/utils/hooks'
import { marginLeft } from '../constant'
import { BTN_WIDTH } from '../MoreBtn/Btn'
import SourceQualityBadge from '../../components/SourceQualityBadge'

// const WIDTH = scaleSizeW(48)

const PrevBtn = ({ size }: { size: number }) => {
  const theme = useTheme()
  const handlePlayPrev = () => {
    void playPrev()
  }
  return (
    <TouchableOpacity
      style={{ ...styles.cotrolBtn, width: size, height: size }}
      activeOpacity={0.5}
      onPress={handlePlayPrev}
    >
      <Icon name="prevMusic" color={theme['c-button-font']} rawSize={size * 0.75} />
    </TouchableOpacity>
  )
}
const NextBtn = ({ size }: { size: number }) => {
  const theme = useTheme()
  const handlePlayNext = () => {
    void playNext()
  }
  return (
    <TouchableOpacity
      style={{ ...styles.cotrolBtn, width: size, height: size }}
      activeOpacity={0.5}
      onPress={handlePlayNext}
    >
      <Icon name="nextMusic" color={theme['c-button-font']} rawSize={size * 0.75} />
    </TouchableOpacity>
  )
}

const TogglePlayBtn = ({ size }: { size: number }) => {
  const theme = useTheme()
  const isPlay = useIsPlay()
  return (
    <TouchableOpacity
      style={{ ...styles.cotrolBtn, width: size, height: size }}
      activeOpacity={0.5}
      onPress={togglePlay}
    >
      <Icon name={isPlay ? 'pause' : 'play'} color={theme['c-button-font']} rawSize={size * 0.75} />
    </TouchableOpacity>
  )
}

const MIN_SIZE = BTN_WIDTH * 1.5
// 徽标列与「上一首」按钮左边缘之间的水平间隔（pt）
const BADGE_GAP = 16

export default () => {
  const { onLayout, height, width } = useLayout()
  const { width: winWidth, height: winHeight } = useWindowDimensions()
  // 「大屏」判定用宽 + 高两个维度：iPhone 横屏（如 932×430）虽然宽度够，
  // 但竖向空间不足以在按钮左侧再塞一列徽标，仍留在标题行。
  const isWideScreen = winWidth >= 700 && winHeight >= 600
  // 适当缩小按钮：高度占容器的 80%，宽度限制收紧到 38%
  const size = Math.max(
    Math.min(height * 0.8, (width - marginLeft) * 0.52 * 0.38) * global.lx.fontSize,
    MIN_SIZE,
  )
  const gap = size * 0.5
  const groupWidth = size * 3 + gap * 2
  // iPad 横屏：平台/音质徽标放到三个按钮左侧、竖向排列，且**不参与布局** ——
  // 用绝对定位贴在按钮组左边，这样 onLayout 量到的 width/height 与之前完全一致，
  // 按钮的位置、大小一点都不会变（用户明确要求不能动原按钮）。
  // 右边缘对齐 = 徽标列右边界与按钮组左边界保持 BADGE_GAP，视觉上竖排一列。
  const badgeRight = width > 0 ? Math.round((width - groupWidth) / 2 - BADGE_GAP) : 0
  const showVerticalBadge = isWideScreen && badgeRight > 0

  return (
    <View style={{ ...styles.content, gap }} onLayout={onLayout}>
      {showVerticalBadge
        ? (
          <View style={[styles.badgeCol, { right: badgeRight }]}>
            <SourceQualityBadge vertical />
          </View>
          )
        : null}
      <PrevBtn size={size} />
      <TogglePlayBtn size={size} />
      <NextBtn size={size} />
    </View>
  )
}

const styles = StyleSheet.create({
  content: {
    flexGrow: 1,
    flexShrink: 1,
    flexDirection: 'row',
    paddingVertical: 10,
    gap: 22,
    // backgroundColor: 'rgba(0,0,0,0.1)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cotrolBtn: {
    justifyContent: 'center',
    alignItems: 'center',

    // backgroundColor: '#ccc',
    // marginLeft: 10,
  },
  // 绝对定位：不影响 content 的 onLayout 结果，按钮组的位置/尺寸保持原样
  badgeCol: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    justifyContent: 'center',
    alignItems: 'flex-end',
  },
})
