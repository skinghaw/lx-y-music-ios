import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { FlatList, ScrollView, TouchableOpacity, View } from 'react-native'

import AnimatedSlideUpPanel, { type AnimatedSlideUpPanelType } from '@/components/common/AnimatedSlideUpPanel'
import Text from '@/components/common/Text'
import { Icon } from '@/components/common/Icon'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
import { createStyle } from '@/utils/tools'
import { designRadius, designSpacing } from '@/theme/DesignTokens'
import { getBoardsList } from '@/core/leaderboard'
import leaderboardState, { type BoardItem } from '@/store/leaderboard/state'

export interface BoardsPanelType {
  setVisible: (visible: boolean) => void
}

interface Props {
  /** 当前榜单所属平台 */
  source: LX.OnlineSource
  /** 当前榜单 id（用于高亮） */
  boardId: string
  onSelect: (source: LX.OnlineSource, board: BoardItem) => void
  onHide?: () => void
}

/**
 * 排行榜页内的「切换榜单」底部面板。
 *
 * 之前切换榜单只有一条路：退回「推荐」页 → 在排行榜区块里找卡片点击。听歌过程中
 * 想换个榜（比如从热歌榜换到新歌榜）要先退两层，很反直觉。这里把入口放回页头
 * 的榜单名上（点名字/箭头弹出本面板），面板内可以横向切平台、纵向点榜单，选中
 * 立即切歌单，不离开当前页。
 *
 * 榜单数据全部走 `getBoardsList()`（内部有 1 小时 TTL 缓存 + 内存缓存），
 * 面板打开时只是读缓存/补一次网络，不会因为反复开关而刷接口。
 */
const BoardsPanel = forwardRef<BoardsPanelType, Props>(({ source, boardId, onSelect, onHide }, ref) => {
  const panelRef = useRef<AnimatedSlideUpPanelType>(null)
  const t = useI18n()
  const theme = useTheme()
  // 面板是否已经打开过：打开后才需要拉榜单，避免页面一挂载就去请求各平台榜单
  const [opened, setOpened] = useState(false)
  const [activeSource, setActiveSource] = useState<LX.OnlineSource>(source)
  const [boards, setBoards] = useState<BoardItem[]>([])
  const [loading, setLoading] = useState(false)

  useImperativeHandle(ref, () => ({
    setVisible(visible: boolean) {
      if (visible) {
        // 每次打开都从「当前榜单所属平台」重新开始，避免上次浏览到的平台残留
        setActiveSource(source)
        setOpened(true)
      }
      panelRef.current?.setVisible(visible)
    },
  }), [source])

  useEffect(() => {
    if (!opened) return
    let alive = true
    setLoading(true)
    void getBoardsList(activeSource)
      .then((list) => { if (alive) setBoards(list ?? []) })
      .catch(() => { if (alive) setBoards([]) })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [opened, activeSource])

  const handleSelect = useCallback((item: BoardItem) => {
    panelRef.current?.setVisible(false)
    onSelect(activeSource, item)
  }, [activeSource, onSelect])

  const handleSwitchSource = useCallback((nextSource: LX.OnlineSource) => {
    if (nextSource === activeSource) return
    setActiveSource(nextSource)
  }, [activeSource])

  const renderItem = useCallback(({ item }: { item: BoardItem }) => {
    const isActive = activeSource === source && item.id === boardId
    return (
      <TouchableOpacity
        style={[styles.boardItem, { backgroundColor: isActive ? theme['c-primary-background'] : 'transparent' }]}
        onPress={() => { handleSelect(item) }}
      >
        <Text
          size={15}
          numberOfLines={1}
          style={styles.boardName}
          color={isActive ? theme['c-primary'] : theme['c-font']}
        >
          {item.name}
        </Text>
        {isActive
          ? <Icon name="checkbox-marked" size={16} color={theme['c-primary']} />
          : null}
      </TouchableOpacity>
    )
  }, [activeSource, boardId, handleSelect, source, theme])

  return (
    <AnimatedSlideUpPanel ref={panelRef} onHide={onHide}>
      <View style={{ ...styles.panel, backgroundColor: theme['c-content-background'] }}>
        <View style={styles.header}>
          <Text size={16} style={styles.headerTitle} color={theme['c-font']}>
            {t('leaderboard_switch_board')}
          </Text>
          <TouchableOpacity
            onPress={() => { panelRef.current?.setVisible(false) }}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            style={styles.closeBtn}
          >
            <Icon name="close" size={18} color={theme['c-font-label']} />
          </TouchableOpacity>
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.sourceRow}
          keyboardShouldPersistTaps="always"
        >
          {leaderboardState.sources.map((id) => {
            const isActive = id === activeSource
            return (
              <TouchableOpacity
                key={id}
                onPress={() => { handleSwitchSource(id) }}
                style={[
                  styles.sourceChip,
                  { backgroundColor: isActive ? theme['c-primary'] : theme['c-primary-background'] },
                ]}
              >
                <Text
                  size={13}
                  color={isActive ? theme['c-primary-font'] : theme['c-font-label']}
                  style={styles.sourceChipText}
                >
                  {t(`source_alias_${id}` as any)}
                </Text>
              </TouchableOpacity>
            )
          })}
        </ScrollView>

        <FlatList
          style={styles.list}
          data={boards}
          renderItem={renderItem}
          keyExtractor={(item) => item.id}
          keyboardShouldPersistTaps="always"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            <Text size={13} style={styles.empty} color={theme['c-font-label']}>
              {loading ? t('leaderboard_loading') : t('leaderboard_empty')}
            </Text>
          }
        />
      </View>
    </AnimatedSlideUpPanel>
  )
})

BoardsPanel.displayName = 'BoardsPanel'

const styles = createStyle({
  panel: {
    flex: 1,
    borderTopLeftRadius: designRadius.lg,
    borderTopRightRadius: designRadius.lg,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: designSpacing.md,
    paddingTop: designSpacing.md,
    paddingBottom: designSpacing.sm,
  },
  headerTitle: {
    fontWeight: '700',
  },
  closeBtn: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sourceRow: {
    paddingHorizontal: designSpacing.md,
    paddingBottom: designSpacing.sm,
  },
  sourceChip: {
    paddingHorizontal: designSpacing.sm,
    paddingVertical: 6,
    borderRadius: designRadius.pill,
    marginRight: designSpacing.xs,
  },
  sourceChipText: {
    fontWeight: '600',
  },
  list: {
    flex: 1,
  },
  listContent: {
    paddingHorizontal: designSpacing.xs,
    paddingBottom: designSpacing.lg,
  },
  boardItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: designSpacing.sm,
    paddingVertical: designSpacing.sm,
    borderRadius: designRadius.sm,
    marginHorizontal: designSpacing.xs,
  },
  boardName: {
    flexShrink: 1,
  },
  empty: {
    textAlign: 'center',
    paddingVertical: designSpacing.lg,
  },
})

export default BoardsPanel
