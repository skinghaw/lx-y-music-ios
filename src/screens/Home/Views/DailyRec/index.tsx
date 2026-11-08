import { memo, useRef, useState, useCallback, useEffect } from 'react'
import { TouchableOpacity, View, BackHandler, StyleSheet } from 'react-native'
import PagerView, { type PagerViewOnPageSelectedEvent } from 'react-native-pager-view'
import { designSpacing } from '@/theme/DesignTokens'
import { useI18n } from '@/lang'
import { useTheme } from '@/store/theme/hook'
import { createStyle } from '@/utils/tools'
import Text from '@/components/common/Text'
import { BorderWidths } from '@/theme'
import { type ListInfoItem } from '@/store/songlist/state'
import commonState from '@/store/common/state'
import { setNavActiveId } from '@/core/common'
import PageTopInset from '@/components/common/PageTopInset'
import PageBackButton from '@/components/common/PageBackButton'
import SegmentedTabs from '@/components/common/SegmentedTabs'
import SwipeBackArea from '@/components/common/SwipeBackArea'
import SonglistDetail from '../../../SonglistDetail'
import StylizedModal, { type StylizedSelection, loadStylizedSelection } from './StylizedModal'
import RecPlaylists from './RecPlaylists'
import RecSongs from './RecSongs'

const Tabs = ({
  activeTab,
  onTabChange,
  isStylized,
  setIsStylized,
  onOpenModal,
}: {
  activeTab: 'songs' | 'playlists'
  onTabChange: (tab: 'songs' | 'playlists') => void
  isStylized: boolean
  setIsStylized: (v: boolean) => void
  onOpenModal: () => void
}) => {
  const theme = useTheme()
  return (
    // 标题移到大标题下方独占一行（见 pageHeader 的 titleBlock），四个按钮并到同一行：
    // 推荐歌曲 / 推荐歌单 是主 tab（下划线选区，走通用 SegmentedTabs），
    // 默认推荐 / 风格化推荐 是「推荐歌曲」下的子模式（作为 children 并排渲染）。
    <SegmentedTabs
      style={styles.tabsRow}
      items={[
        { key: 'songs', label: '推荐歌曲' },
        { key: 'playlists', label: '推荐歌单' },
      ]}
      value={activeTab}
      onChange={onTabChange}
    >
      {activeTab === 'songs'
        ? (
          <>
            <TouchableOpacity
              onPress={() => { setIsStylized(false) }}
              style={[
                styles.subTab,
                !isStylized ? { borderColor: theme['c-primary-font'] } : { borderColor: 'transparent' },
              ]}
            >
              <Text color={!isStylized ? theme['c-primary-font'] : theme['c-font']} size={13}>默认推荐</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => {
                if (!isStylized) setIsStylized(true)
                else onOpenModal()
              }}
              style={[
                styles.subTab,
                isStylized ? { borderColor: theme['c-primary-font'] } : { borderColor: 'transparent' },
              ]}
            >
              <Text color={isStylized ? theme['c-primary-font'] : theme['c-font']} size={13}>
                {isStylized ? '风格化推荐 ▾' : '风格化推荐'}
              </Text>
            </TouchableOpacity>
          </>
          )
        : null}
    </SegmentedTabs>
  )
}

export default memo(() => {
  const [activeTab, setActiveTab] = useState<'songs' | 'playlists'>('songs')
  const [isStylized, setIsStylized] = useState(false)
  const [showStylizedModal, setShowStylizedModal] = useState(false)
  const [stylizedSelection, setStylizedSelection] = useState<StylizedSelection>(null)

  useEffect(() => {
    loadStylizedSelection().then(data => {
      if (data) setStylizedSelection(data)
    })
  }, [])

  const pagerViewRef = useRef<PagerView>(null)
  const [selectedPlaylist, setSelectedPlaylist] = useState<ListInfoItem | null>(null)
  const selectedPlaylistRef = useRef(selectedPlaylist)
  selectedPlaylistRef.current = selectedPlaylist
  const theme = useTheme()
  const t = useI18n()
  const handleTabChange = (newTab: 'songs' | 'playlists') => {
    if (activeTab === newTab) return
    setActiveTab(newTab)
    pagerViewRef.current?.setPage(newTab === 'songs' ? 0 : 1)
  }

  const onPageSelected = useCallback((event: PagerViewOnPageSelectedEvent) => {
    const newTab = event.nativeEvent.position === 0 ? 'songs' : 'playlists'
    if (newTab !== activeTab) {
      setActiveTab(newTab)
    }
  }, [activeTab])

  const handleOpenDetail = useCallback((playlistInfo: ListInfoItem) => {
    setSelectedPlaylist(playlistInfo)
  }, [])

  const handleCloseDetail = useCallback(() => {
    setSelectedPlaylist(null)
  }, [])

  const handleBackToDiscovery = useCallback(() => {
    setNavActiveId('nav_discovery')
  }, [])

  const pageHeader = (
    <>
      <PageTopInset withSafeAreaTop />
      {/* 标题在上、四个按钮在同一行在其下方（原来按钮挤在标题右侧、子模式还另起一行） */}
      <View style={styles.titleBlock}>
        {/* 与「推荐」页大标题同一条水平线：同字号/字重，标题行与推荐页 header 行等高、垂直居中 */}
        <View style={styles.titleRow}>
          <PageBackButton onPress={handleBackToDiscovery} />
          <Text style={styles.titleText} size={34} color={theme['c-font']}>
            {t('nav_daily_rec')}
          </Text>
        </View>
        <Tabs
          activeTab={activeTab}
          onTabChange={handleTabChange}
          isStylized={isStylized}
          setIsStylized={setIsStylized}
          onOpenModal={() => { setShowStylizedModal(true) }}
        />
      </View>
    </>
  )

  useEffect(() => {
    const onBackPress = () => {
      if (selectedPlaylistRef.current) {
        if (commonState.componentIds.length > 1) {
          return false
        }
        setSelectedPlaylist(null)
        return true
      }
      return false
    }

    const subscription = BackHandler.addEventListener('hardwareBackPress', onBackPress)
    return () => { subscription.remove() }
  }, [])

  return (
    <View style={{ flex: 1 }}>
      <View style={[{ flex: 1 }, selectedPlaylist ? { opacity: 0 } : null]} pointerEvents={selectedPlaylist ? 'none' : 'auto'}>
        {/* 固定页头：页头（标题 + tab）不再作为列表的 ListHeaderComponent 塞进内容里。
            否则首次进入本页时，首帧布局/原生安全区插图落定产生的偏移会把页头一起顶到
            刘海后面（返回再进又正常）。独立出来后页头位置与列表滚动彻底解耦。 */}
        {pageHeader}
        <PagerView
          ref={pagerViewRef}
          style={{ flex: 1 }}
          initialPage={activeTab === 'songs' ? 0 : 1}
          onPageSelected={onPageSelected}
          scrollEnabled
        >
          <View key="1">
            {(activeTab === 'songs') && (
              <RecSongs
                isStylized={isStylized}
                stylizedSelection={stylizedSelection}
              />
            )}
          </View>
          <View key="2">
            <RecPlaylists onOpenDetail={handleOpenDetail} />
          </View>
        </PagerView>
        <StylizedModal
          visible={showStylizedModal}
          onClose={() => { setShowStylizedModal(false) }}
          onConfirm={(selection) => {
            setStylizedSelection(selection)
            setShowStylizedModal(false)
            setIsStylized(true)
          }}
        />
      </View>
      {selectedPlaylist && (
        <View style={[StyleSheet.absoluteFill]}>
          <SonglistDetail info={selectedPlaylist} onBack={handleCloseDetail} initialScrollToInfo={null} />
        </View>
      )}
      <SwipeBackArea onBack={handleBackToDiscovery} enabled={!selectedPlaylist} />
    </View>
  )
})

const styles = createStyle({
  // 标题独占一行，四个按钮在它下方另起一行（左右内边距与标题对齐）
  titleBlock: {
    paddingHorizontal: designSpacing.lg,
  },
  // 标题行与「推荐」页 header 行等高（该页那行的高度由右上角 42pt 圆形按钮决定），
  // 标题垂直居中后，两页大标题才落在同一条水平线上
  titleRow: {
    minHeight: 42,
    flexDirection: 'row',
    alignItems: 'center',
  },
  titleText: {
    fontWeight: '800',
    marginLeft: designSpacing.sm,
    // 不写死 lineHeight：行高小于字高会把字形往上顶（更贴状态栏）、字号放大时还会裁掉笔画，
    // 与「推荐」页大标题一致，交给系统按字体度量计算
  },
  // 四个按钮同一行；窄屏 / 放大字号放不下时自动换行，避免最后一个按钮被裁掉
  // 只保留布局偏移：横向排布与下划线样式统一由 SegmentedTabs 负责
  tabsRow: {
    marginTop: 4,
  },
  // 子模式按钮（默认推荐 / 风格化推荐）：与主 tab 间隔 6，描边 chip 样式
  subTab: {
    marginLeft: 6,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 0,
    borderWidth: BorderWidths.normal,
  },
})
