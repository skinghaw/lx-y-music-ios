/**
 * QQ音乐歌单页面 - 显示用户自建歌单和收藏歌单
 */

import { memo, useEffect, useState, useCallback, useRef } from 'react'
import { View, FlatList, RefreshControl, BackHandler, StyleSheet, Keyboard } from 'react-native'
import txUserApi from '@/utils/musicSdk/tx/user'
import { useI18n } from '@/lang'
import { useTheme } from '@/store/theme/hook'
import Text from '@/components/common/Text'
import { toast, confirmDialog } from '@/utils/tools'
import commonState from '@/store/common/state'
import Menu, { type MenuType, type Position } from '@/components/common/Menu'
import ConfirmAlert, { type ConfirmAlertType } from '@/components/common/ConfirmAlert'
import Input from '@/components/common/Input'
import { useHorizontalMode } from '@/utils/hooks'
import { designSpacing } from '@/theme/DesignTokens'
import PageTopInset from '@/components/common/PageTopInset'
import PageBackButton from '@/components/common/PageBackButton'
import SwipeBackArea from '@/components/common/SwipeBackArea'
import SegmentedTabs from '@/components/common/SegmentedTabs'
import { useBottomOverlayInset } from '@/store/common/hook'
import { getPlaylistIndex } from '@/core/playlistIndex'
import { setNavActiveId } from '@/core/common'
import SonglistDetail from '../../../SonglistDetail'
import ListItem from './ListItem'

interface PlaylistInfo {
  id: string
  name: string
  cover: string
  songCount: number
  desc?: string
  isFavorites?: boolean
  isCollected?: boolean
  dirid?: number
  /** 收藏歌单的远程歌单 id：取歌曲详情要用它（与自建歌单的 tid 不一定相同） */
  disstid?: string
}

type TabType = 'created' | 'collected'

// 模块级稳定引用：FlatList 的 renderItem / keyExtractor 一旦每次渲染新建，
// VirtualizedList 就会认为 props 变了，多做一轮 props 比对与单元格处理。
const keyExtractor = (item: PlaylistInfo) => `${item.id}-${item.isCollected ? 'collected' : 'created'}`

export default memo(() => {
  const t = useI18n()
  const theme = useTheme()
  // 底部悬浮层（迷你播放器 + 底部 Tab + 安全区）统一避让高度
  const bottomInset = useBottomOverlayInset()
  const [activeTab, setActiveTab] = useState<TabType>('created')
  const [createdPlaylists, setCreatedPlaylists] = useState<PlaylistInfo[]>([])
  const [collectedPlaylists, setCollectedPlaylists] = useState<PlaylistInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [selectedPlaylist, setSelectedPlaylist] = useState<any>(null)
  const selectedPlaylistRef = useRef(selectedPlaylist)
  selectedPlaylistRef.current = selectedPlaylist

  const [menuVisible, setMenuVisible] = useState(false)
  const menuRef = useRef<MenuType>(null)
  const selectedItemRef = useRef<PlaylistInfo | null>(null)

  const [createModalVisible, setCreateModalVisible] = useState(false)
  const createModalRef = useRef<ConfirmAlertType>(null)
  const [newPlaylistName, setNewPlaylistName] = useState('')

  // 列数响应式（对齐 OnlineList）：iPad 横屏/分屏时双列，避免歌单卡片在超宽屏上
  // 被拉成一行很长、左右留白；竖屏保持单列零回归。
  // numColumns 变更时 FlatList 必须重挂载（RN 不支持运行中改列数），故加 key。
  const isHorizontal = useHorizontalMode()
  const numColumns = isHorizontal ? 2 : 1

  const playlists = activeTab === 'created' ? createdPlaylists : collectedPlaylists

  const fetchPlaylists = useCallback(async(isRefresh = false) => {
    try {
      if (isRefresh) {
        setRefreshing(true)
      } else {
        setLoading(true)
      }
      // 缓存优先：有本地缓存直接回填（不必每次进页面都联网拉列表）；
      // isRefresh（下拉刷新 / 新建、删除歌单后）强制重拉并覆盖缓存
      const result = await getPlaylistIndex('tx', { force: isRefresh })
      // 名字兜底：接口偶尔会返回条目但所有名字字段都为空（用户实测「两个空白卡片」）。
      // 至少给一个可读的名字，卡片不再是一块空白、也便于点进去排查。
      const withName = (arr: any[], prefix: string) => (arr ?? []).map((p, i) => ({
        ...p,
        name: (p?.name as string) || `${prefix} ${i + 1}`,
      }))
      setCreatedPlaylists(withName(result.lists.created, t('list_my_created_playlist')) as PlaylistInfo[])
      setCollectedPlaylists(withName(result.lists.collected, t('list_my_collected_playlist')) as PlaylistInfo[])
    } catch (err: any) {
      console.error('获取歌单失败:', err)
      if (!isRefresh) toast(`获取歌单失败: ${err.message}`)
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [t])

  useEffect(() => {
    void fetchPlaylists()
  }, [fetchPlaylists])

  const handleItemPress = useCallback((info: PlaylistInfo) => {
    const playlistInfo = {
      // 收藏歌单必须用远程歌单 id（disstid）去取详情；用本地目录 id 取不到任何歌曲，
      // 表现就是详情页一直「加载中」。
      id: info.disstid || info.id,
      name: info.name,
      author: '',
      img: info.cover,
      play_count: 0,
      desc: info.desc,
      source: 'tx',
      userId: '',
      total: info.songCount,
    }
    setSelectedPlaylist(playlistInfo)
  }, [])

  const onRefresh = useCallback(() => {
    void fetchPlaylists(true)
  }, [fetchPlaylists])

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

  const handleBack = useCallback(() => {
    setSelectedPlaylist(null)
  }, [])

  // 平台页从「我的」里的入口进来，返回固定回「我的」；底部已没有原生导航栈。
  const handleBackToMy = useCallback(() => {
    setNavActiveId('nav_love')
  }, [])

  const handleMenuPress = useCallback((item: PlaylistInfo, position: Position) => {
    selectedItemRef.current = item
    setMenuVisible(true)
    requestAnimationFrame(() => {
      menuRef.current?.show(position)
    })
  }, [])

  const handleMenuAction = useCallback(({ action }: { action: string }) => {
    setMenuVisible(false)
    const item = selectedItemRef.current
    if (!item) return

    switch (action) {
      case 'create':
        setNewPlaylistName('')
        setCreateModalVisible(true)
        requestAnimationFrame(() => {
          createModalRef.current?.setVisible(true)
        })
        break
      case 'delete':
        void confirmDialog({
          message: `确定要删除歌单"${item.name}"吗？`,
          confirmButtonText: '删除',
        }).then(async(confirmed) => {
          if (!confirmed) return
          if (!item.dirid) {
            toast('无法获取歌单信息')
            return
          }
          try {
            await txUserApi.deletePlaylist(item.dirid)
            toast('删除成功')
            await fetchPlaylists(true)
          } catch (err: any) {
            toast(`删除失败: ${err.message}`)
          }
        })
        break
    }
  }, [fetchPlaylists])

  const handleCreatePlaylist = useCallback(async() => {
    const name = newPlaylistName.trim()
    if (!name) {
      toast('歌单名不能为空')
      return
    }

    try {
      await txUserApi.createPlaylist(name)
      toast('创建成功')
      setNewPlaylistName('')
      createModalRef.current?.setVisible(false)
      await fetchPlaylists(true)
    } catch (err: any) {
      toast(`创建失败: ${err.message}`)
    }
  }, [newPlaylistName, fetchPlaylists])

  // 稳定 renderItem：依赖项均为稳定引用或低频变化值（numColumns 仅在横竖屏切换时变）。
  const renderItem = useCallback(({ item }: { item: PlaylistInfo }) => (
    <View style={numColumns > 1 ? styles.itemWrapper : undefined}>
      <ListItem item={item} onPress={handleItemPress} onMenuPress={handleMenuPress} />
    </View>
  ), [numColumns, handleItemPress, handleMenuPress])

  return (
    <View style={{ flex: 1 }}>
      {/* 屏幕左缘右划：没打开具体歌单时返回「我的」；
          打开歌单详情时禁用以免一次滑动退两层（详情页自己处理） */}
      <SwipeBackArea onBack={handleBackToMy} enabled={!selectedPlaylist} />
      {/* 屏幕左缘右划：没打开具体歌单时返回「我的」；
          打开了歌单详情时由 SonglistDetail 自己的手势处理（这里要禁用，避免一次滑动退两层） */}
      <View
        style={[{ flex: 1, overflow: 'hidden' }, selectedPlaylist ? { opacity: 0 } : null]}
        pointerEvents={selectedPlaylist ? 'none' : 'auto'}
      >
        <FlatList
          key={`cols-${numColumns}`}
          onScrollBeginDrag={Keyboard.dismiss}
          data={playlists}
          ListHeaderComponent={
            <>
              <PageTopInset />
              <View style={styles.titleRow}>
                <PageBackButton onPress={handleBackToMy} />
                <Text style={styles.titleText} size={30} color={theme['c-font']}>
                  {t('nav_tx_playlist')}
                </Text>
              </View>
              <SegmentedTabs
                fill
                style={styles.tabBarRow}
                value={activeTab}
                onChange={setActiveTab}
                items={[
                  { key: 'created', label: `自建歌单 (${createdPlaylists.length})` },
                  { key: 'collected', label: `收藏歌单 (${collectedPlaylists.length})` },
                ]}
              />
            </>
          }
          contentContainerStyle={{ paddingBottom: bottomInset, paddingRight: 0 }}
          numColumns={numColumns}
          renderItem={renderItem}
          keyExtractor={keyExtractor}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              colors={[theme['c-primary']]}
              refreshing={refreshing}
              onRefresh={onRefresh}
            />
          }
          ListEmptyComponent={
            loading ? null : (
              <View style={styles.emptyContainer}>
                <Text style={styles.emptyText}>
                  {playlists.length === 0 ? t('list_empty') : ''}
                </Text>
              </View>
            )
          }
        />
      </View>
      {selectedPlaylist && (
        <View style={[StyleSheet.absoluteFill]}>
          <SonglistDetail info={selectedPlaylist} onBack={handleBack} initialScrollToInfo={null} />
        </View>
      )}
      {menuVisible && (
        <Menu
          ref={menuRef}
          menus={[{ action: 'create', label: '新建歌单' }, { action: 'delete', label: '删除歌单' }]}
          onPress={handleMenuAction}
          onHide={() => { setMenuVisible(false) }}
        />
      )}
      {createModalVisible && (
        <ConfirmAlert
          ref={createModalRef}
          onConfirm={handleCreatePlaylist}
          onHide={() => { setCreateModalVisible(false) }}
          title="新建歌单"
        >
          <Input
            value={newPlaylistName}
            onChangeText={setNewPlaylistName}
            placeholder="请输入歌单名称"
            style={{ backgroundColor: theme['c-primary-input-background'] }}
          />
        </ConfirmAlert>
      )}
    </View>
  )
})

const styles = StyleSheet.create({
  itemWrapper: {
    flex: 1,
    maxWidth: '50%',
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    // 与歌单卡片的 marginHorizontal(md=16) 对齐，标题与列表左右缩进一致
    paddingHorizontal: designSpacing.md,
    // 稍微下移：大标题贴着安全区边缘时，即使不裁切也显得压顶
    paddingTop: 4,
    marginBottom: designSpacing.xs,
  },
  titleText: {
    fontWeight: '800',
    // 不写死 lineHeight：字号走 setSpText 会按屏宽放大（iPhone 15 Pro Max 上 30 号字
    // 实际接近 34pt，自然行高约 41pt），写死 36 会把字形上缘裁掉——「QQ 歌单」的 Q
    // 圆弧被削平就是这个原因。交给系统按字体度量算行高。
    marginLeft: designSpacing.sm,
  },
  tabBarRow: {
    flexDirection: 'row',
    paddingHorizontal: designSpacing.md,
    marginBottom: designSpacing.sm,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingTop: 100,
  },
  emptyText: {
    fontSize: 14,
    opacity: 0.7,
  },
})
