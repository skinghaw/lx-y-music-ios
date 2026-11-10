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

/**
 * 播放列表（队列）按钮 —— 与竖屏 ControlBtnNew 的第五个按钮一致，放在「下一首」右侧。
 * 竖屏有这个入口、横屏没有，用户在横屏下点不到队列，只能退出横屏或回列表页。
 */
const PlaylistBtn = ({ size }: { size: number }) => {
  const theme = useTheme()
  const handleShowPlaylist = () => {
    global.app_event.emit('showPlaylist')
  }
  return (
    <TouchableOpacity
      style={{ ...styles.cotrolBtn, width: size, height: size }}
      activeOpacity={0.5}
      onPress={handleShowPlaylist}
      accessibilityRole="button"
      accessibilityLabel={global.i18n.t('list_name_play')}
    >
      <Icon name="menu" color={theme['c-button-font']} rawSize={size * 0.75} />
    </TouchableOpacity>
  )
}

const MIN_SIZE = BTN_WIDTH * 1.5
// 徽标列与「上一首」按钮左边缘之间的水平间隔（pt）
const BADGE_GAP = 20

export default () => {
  const { onLayout, height, width } = useLayout()
  const { width: winWidth, height: winHeight } = useWindowDimensions()
  // 「大屏」判定用宽 + 高两个维度：iPhone 横屏（如 932×430）虽然宽度够，
  // 但竖向空间不足以在按钮左侧再塞一列徽标，仍留在标题行。
  const isWideScreen = winWidth >= 700 && winHeight >= 600
  // 适当缩小按钮：高度占容器的 80%，宽度限制收紧到 34%
  // （0.38 是按「上一首/播放/下一首」三个按钮算的；加上队列键后按钮组宽度从 4size
  //   涨到约 5.2size，系数不收会让四键在 iPhone 横屏下挤出容器、把徽标顶到组内）
  const size = Math.max(
    Math.min(height * 0.8, (width - marginLeft) * 0.52 * 0.34) * global.lx.fontSize,
    MIN_SIZE,
  )
  const gap = size * 0.5
  // 队列按钮按竖屏比例（sideBtn = mainBtn * 0.6）略小一号，避免四个等大按钮把
  // 「上一首/播放/下一首」挤瘦；groupWidth 必须按 4 个元素重算，
  // 否则 iPad 横屏的徽标绝对定位会落进按钮组、压住队列键。
  const menuSize = Math.round(size * 0.72)
  const groupWidth = size * 3 + menuSize + gap * 3
  // iPad 横屏：平台 / 音质徽标放到三个按钮**左侧**、竖向并列居中，且不参与布局
  // （绝对定位，onLayout 量到的 width/height 不变 → 按钮位置和大小一点不动）。
  //
  // 定位算法（右边缘对齐一条竖线）：按钮组在 content 里是居中的，
  //   按钮组左边缘 groupLeft = (width - groupWidth) / 2
  //   徽标列右边缘应为 groupLeft - BADGE_GAP
  // 绝对定位的 `right` 是「元素右边缘到容器右边缘的距离」，所以
  //   right = width - (groupLeft - BADGE_GAP) = (width + groupWidth) / 2 + BADGE_GAP
  // ⚠️ 旧实现写成 (width - groupWidth)/2 - BADGE_GAP，符号反了：算出来的是
  // 「贴到容器右半边」，徽标实际落在按钮组**右侧**（用户看到的就是「没在左边」）。
  const groupLeft = width > 0 ? Math.round((width - groupWidth) / 2) : 0
  // 徽标列与按钮组之间的间距：按「按钮组左边还剩多少空间」自适应（8~20pt）。
  // 不写死 20：iPad 分栏/分屏时 ControlBtn 可能只有 300pt 出头，写死会把徽标顶出容器。
  const gapToButtons = Math.max(8, Math.min(BADGE_GAP, groupLeft - 40))
  const badgeRight = Math.round(groupLeft + groupWidth + gapToButtons)
  // 左边至少要留得下一列徽标（约 36pt）；实在挤不下就退回标题行显示（Header 里那套）。
  const showVerticalBadge = isWideScreen && width > 0 && groupLeft >= 30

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
      <PlaylistBtn size={menuSize} />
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
