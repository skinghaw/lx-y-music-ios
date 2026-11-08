import { useCallback, useEffect, useRef, useState } from 'react'
import { View } from 'react-native'
import { createStyle } from '@/utils/tools'

import { getLeaderboardSetting, saveLeaderboardSetting } from '@/utils/data'
import { getBoardsList } from '@/core/leaderboard'
import { setNavActiveId } from '@/core/common'
import PageTopInset from '@/components/common/PageTopInset'
import SwipeBackArea from '@/components/common/SwipeBackArea'
import { type BoardItem } from '@/store/leaderboard/state'
import BoardsPanel, { type BoardsPanelType } from '../BoardsPanel'
import MusicList, { type MusicListType } from '../MusicList'
import HeaderBar, { type HeaderBarType } from './HeaderBar'

// 排行榜页：平台切换与榜单选择由页头「当前榜单名」弹出的面板承担
// （点榜单名 → 底部面板里选平台/榜单），页面主体是当前榜单的歌曲列表。
export default () => {
  const musicListRef = useRef<MusicListType>(null)
  const headerBarRef = useRef<HeaderBarType>(null)
  const boardsPanelRef = useRef<BoardsPanelType>(null)
  // 本次挂载期间是否已通过 showBoardDetail 事件处理过一次跳榜请求。
  // 用于抑制「事件 + 挂载兜底」双路径重复 loadList（详见下方 effect 注释）。
  const handledByEventRef = useRef(false)
  // 当前绑定的榜单：切换面板需要知道「当前属于哪个平台、哪个榜」才能正确高亮
  const [bound, setBound] = useState<{ source: LX.OnlineSource, boardId: string } | null>(null)
  // 面板打开时关掉左缘滑动返回，避免横滑把整页退掉而面板还留着
  const [panelVisible, setPanelVisible] = useState(false)
  const handleBackToDiscovery = useCallback(() => {
    setNavActiveId('nav_discovery')
  }, [])

  const openBoardsPanel = useCallback(() => {
    setPanelVisible(true)
    boardsPanelRef.current?.setVisible(true)
  }, [])

  const applyBound = useCallback((source: LX.OnlineSource, boardId: string, name: string) => {
    setBound({ source, boardId })
    headerBarRef.current?.setBound(source, boardId, name)
    musicListRef.current?.loadList(source, boardId)
  }, [])

  // 面板里选了新榜单：立即切换并持久化，下次进来还是这个榜
  const handleSelectBoard = useCallback((source: LX.OnlineSource, board: BoardItem) => {
    applyBound(source, board.id, board.name)
    void saveLeaderboardSetting({ source, boardId: board.id })
  }, [applyBound])

  useEffect(() => {
    // 推荐页排行榜区块点卡片进入：页面已挂载时（切页不卸载）由事件实时切到目标榜单；
    // 未挂载时错过事件，由下方 getLeaderboardSetting 读取的持久化设置兜底。
    const handleShowBoard = ({ source, boardId }: { source: LX.OnlineSource, boardId: string }) => {
      // 标记已由事件路径处理，抑制下方挂载兜底重复加载
      handledByEventRef.current = true
      void getBoardsList(source).then((list) => {
        const target = list.find((l) => l.id == boardId)
        applyBound(source, boardId, target?.name ?? 'Unknown')
      })
      void saveLeaderboardSetting({ source, boardId })
    }
    global.app_event.on('showBoardDetail', handleShowBoard)

    // 挂载兜底：只有「切页前本页尚未挂载、错过了 showBoardDetail 事件」时才需要。
    // 用 ref 记录本页本次挂载期间是否已收到过事件请求，避免首次进入时
    // 「兜底 getLeaderboardSetting + 事件」同时触发导致 loadList 被调用两次
    // （第二次会把刚加载的列表清空重载，表现为进入后列表闪一下甚至加载不出）。
    void getLeaderboardSetting().then(({ source, boardId }) => {
      if (handledByEventRef.current) return
      void getBoardsList(source).then((list) => {
        const target = list.find((l) => l.id == boardId)
        applyBound(source, boardId, target?.name ?? 'Unknown')
      })
    })

    return () => {
      global.app_event.off('showBoardDetail', handleShowBoard)
    }
  }, [applyBound])

  return (
    <View style={styles.container}>
      <MusicList
        ref={musicListRef}
        header={
          <>
            <PageTopInset />
            <HeaderBar
              ref={headerBarRef}
              onBack={handleBackToDiscovery}
              onSwitchBoard={bound ? openBoardsPanel : undefined}
            />
          </>
        }
      />
      {bound
        ? (
          <BoardsPanel
            ref={boardsPanelRef}
            source={bound.source}
            boardId={bound.boardId}
            onSelect={handleSelectBoard}
            onHide={() => { setPanelVisible(false) }}
          />
          )
        : null}
      <SwipeBackArea onBack={handleBackToDiscovery} enabled={!panelVisible} />
    </View>
  )
}

const styles = createStyle({
  container: {
    width: '100%',
    flex: 1,
    flexDirection: 'column',
  },
})
