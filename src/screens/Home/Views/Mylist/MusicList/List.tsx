import { useMemo, useRef, useState, useEffect, forwardRef, useImperativeHandle, useCallback, type ReactElement } from 'react'
import {
  FlatList,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type FlatListProps, Keyboard, View,
} from 'react-native'
import { playList } from '@/core/player/player'

import OnlineListItem from '@/components/OnlineList/ListItem'
import listState from '@/store/list/state'
import playerState from '@/store/player/state'
import { getListPosition, getListPrevSelectId, saveListPosition } from '@/utils/data'
// import { useMusicList } from '@/store/list/hook'
import { getListMusics } from '@/core/list'
import { createStyle, getRowInfo } from '@/utils/tools'
import { useHorizontalMode } from '@/utils/hooks'
import { usePlayInfo, usePlayMusicInfo } from '@/store/player/hook'
import { useActiveListId } from '@/store/list/hook'
import { useSettingValue } from '@/store/setting/hook'
import { useBottomOverlayInset } from '@/store/common/hook'
import { usePhantomScrollGuard } from '@/utils/hooks/usePhantomScrollGuard'
import Text from '@/components/common/Text'
import { useI18n } from '@/lang'
import { useTheme } from '@/store/theme/hook'
import type { SelectMode } from './MultipleModeBar'
import type { Position } from './ListMenu'
import { filterListMusic } from './listFilter'
import ListItem, { ITEM_HEIGHT } from './ListItem'
import { setCoverLoadPaused } from '@/core/music/coverUrl'

type FlatListType = FlatListProps<LX.Music.MusicInfo>

export interface ListProps {
  header?: ReactElement
  /** 指定初始载入的列表 id。传入时优先于持久化的「上次选中列表」。 */
  listId?: string
  /**
   * 就地搜索关键字（空 = 不过滤）。非空时只渲染匹配行，结果就是本列表本身——
   * 没有第二份结果列表/浮层（见 listFilter.ts 的文件头说明）。
   */
  filterKeyword?: string
  onShowMenu: (musicInfo: LX.Music.MusicInfo, index: number, position: Position) => void
  onMuiltSelectMode: () => void
  onSelectAll: (isAll: boolean) => void
  showCover: boolean
}
export interface ListType {
  setIsMultiSelectMode: (isMultiSelectMode: boolean) => void
  setSelectMode: (mode: SelectMode) => void
  selectAll: (isAll: boolean) => void
  getSelectedList: () => LX.List.ListMusics
  /** 这一屏**实际渲染**的列表 id（可能与全局 activeListId 不同，见 handlePlay 注释） */
  getListId: () => string
  scrollToTop: () => void
}

const usePlayIndex = () => {
  const activeListId = useActiveListId()
  const playMusicInfo = usePlayMusicInfo()
  const playInfo = usePlayInfo()

  const playIndex = useMemo(() => {
    return playMusicInfo.listId == activeListId ? playInfo.playIndex : -1
  }, [activeListId, playInfo.playIndex, playMusicInfo.listId])

  return playIndex
}

const List = forwardRef<ListType, ListProps>(
  ({ header, listId, filterKeyword, onShowMenu, onMuiltSelectMode, onSelectAll, showCover }, ref) => {
    const t = useI18n()
    const theme = useTheme()
    const flatListRef = useRef<FlatList>(null)
    // 首次进入的幽灵偏移修正（详见 usePhantomScrollGuard 注释）：
    // 试听列表 / 我的收藏的页头（PageTopInset + ActiveList）在列表内容里，
    // 页首次上屏时原生安全区插图的一次性变化会把 contentOffset 抬到 0 以上，
    // 整页上移、标题被顶到刘海后面（返回再进就正常）。
    const phantomGuard = usePhantomScrollGuard(flatListRef as any)
    // ---- 定位校正：头部高度 / 视口高度 -------------------------------------
    // `scrollToIndex` 用的是 getItemLayout 给的 offset，而那个 offset **不含
    // ListHeaderComponent 的高度**（本列表的头是 PageTopInset + 歌单信息卡片）。
    // 头部越高，定位偏得越明显：竖屏头部较矮还看得出来，iPad 横屏右栏的头部更高，
    // 于是同一段代码「竖屏准、横屏不准」（用户实测）。
    // 这里自己量两个数，用 scrollToOffset 精确算：offset = 头高 + 行号*行高 - 视口*0.32。
    const headerHeightRef = useRef(0)
    const viewportHeightRef = useRef(0)
    const pendingJumpToPlayingRef = useRef(false)
    const [currentList, setList] = useState<LX.List.ListMusics>([])
    // 当前列表数据的镜像引用 + 版本号：handleChange / musicInfoUpdate 时原地更新行对象，
    // 保持 data 数组引用不变 → FlatList(VirtualizedList) 不重算渲染窗口，
    // 避免播放中列表被重置回 initialNumToRender 而「加载不全 / 空白」。
    const listDataRef = useRef<LX.List.ListMusics>([])
    const [listVersion, setListVersion] = useState(0)
    // ---- 就地搜索（我的收藏 / 自建列表） ----------------------------------
    // 关键字非空时，把同一份 currentList 过滤出的「可见列表」交给 FlatList，
    // 不另开结果浮层/结果列表（旧实现被用户评价「太割裂」的根源）。
    // 两张 id→下标 映射负责把「可见行」与「原列表行」对齐：
    //   originalById —— 行号显示、播放、播放态高亮都用原列表下标，搜索中
    //                   点击某行播的还是整表里的同一首，序号也不跳动；
    //   visibleById  —— 多选「区间」按用户实际看到的行序算。
    // 未过滤时 filterState 为 null（filterListMusic 原样返回 currentList），
    // data 引用不变，不会触发 VirtualizedList 重算渲染窗口。
    const filterText = (filterKeyword ?? '').trim()
    const filterState = useMemo(() => {
      // listVersion 本身不参与过滤，只用来在「原地换行对象」（数组引用不变）后
      // 强制重算一次命中集合，与 rowInfo 的 `void isHorizontal` 同一套写法。
      void listVersion
      const visible = filterListMusic(currentList, filterText)
      if (visible === currentList) return null
      const originalById = new Map<string, number>()
      const visibleById = new Map<string, number>()
      currentList.forEach((info, index) => { originalById.set(info.id, index) })
      visible.forEach((info, index) => { visibleById.set(info.id, index) })
      return { visible, originalById, visibleById }
      // listVersion：handleChange 会**原地**换掉行对象（数组引用不变），过滤结果也得跟着重算
    }, [currentList, filterText, listVersion])
    const visibleList = filterState?.visible ?? currentList
    const isFiltering = filterState != null
    // renderItem / 点击回调都经 ref 读最新过滤状态（renderItem 引用必须恒定）
    const filterStateRef = useRef(filterState)
    filterStateRef.current = filterState
    const listFirstScrollRef = useRef(false)
    const isMultiSelectModeRef = useRef(false)
    const selectModeRef = useRef<SelectMode>('single')
    const prevSelectIndexRef = useRef(-1)
    const [selectedList, setSelectedList] = useState<LX.List.ListMusics>([])
    const selectedListRef = useRef<LX.List.ListMusics>([])
    const currentListIdRef = useRef('')
    // 外部（父级 listId 属性）要求切换列表时用的载入入口。
    // 横屏右栏是常驻挂载的：用户点左栏另一张表、而全局 activeListId 恰好没变时，
    // setActiveList 会直接 return（不广播 mylistToggled），右栏就永远停在上一次的表。
    const loadListRef = useRef<((id: string) => void) | null>(null)
    const waitJumpListPositionRef = useRef(false)
    // 「滚到正在播放那首」的待办标记见上方 pendingJumpToPlayingRef（与头高测量一起声明）
    // 列信息必须响应式：iPad 旋转/分屏跨过宽高比阈值时重新计算，
    // 否则 useRef 固化挂载时刻的值，numColumns 永不更新。
    // numColumns 变更时 FlatList 必须重挂载（见下方 key），否则 RN 会报错。
    const isHorizontal = useHorizontalMode()
    const rowInfo = useMemo(() => {
      void isHorizontal
      return getRowInfo()
    }, [isHorizontal])
    const numColumns = rowInfo.rowNum ?? 1
    // [] 依赖的 effect（首次载入定位到当前播放歌曲）内需要读到最新列数，用 ref 镜像
    const rowInfoRef = useRef(rowInfo)
    rowInfoRef.current = rowInfo

    /**
     * 滚到第 rowIndex 行（行 = 屏幕上的一整行，双列时两首算一行）。
     *
     * 优先用 scrollToOffset 自己算偏移（含头高），这样竖屏/横屏、单列/双列都精确；
     * 头部还没量到高度时退回 scrollToIndex（此时误差只来自头高）。
     */
    const scrollToRowIndex = useCallback((rowIndex: number, animated = false) => {
      if (rowIndex < 0) return false
      const headerHeight = headerHeightRef.current
      const viewport = viewportHeightRef.current
      if (headerHeight > 0 && viewport > 0) {
        // 让目标行落在视口上方约 1/3 处：上面留一点上下文，又不会贴着头底
        const offset = Math.max(0, headerHeight + rowIndex * ITEM_HEIGHT - viewport * 0.32)
        flatListRef.current?.scrollToOffset({ offset, animated })
        return true
      }
      try {
        flatListRef.current?.scrollToIndex({ index: rowIndex, viewPosition: 0.32, animated })
        return true
      } catch {
        return false
      }
    }, [])
    const isShowAlbumName = useSettingValue('list.isShowAlbumName')
    const isShowInterval = useSettingValue('list.isShowInterval')
    const isShowSource = useSettingValue('list.isShowSource')
    // console.log('render music list')

    useImperativeHandle(ref, () => ({
      setIsMultiSelectMode(isMultiSelectMode) {
        isMultiSelectModeRef.current = isMultiSelectMode
        if (!isMultiSelectMode) {
          prevSelectIndexRef.current = -1
          handleUpdateSelectedList([])
        }
      },
      setSelectMode(mode) {
        selectModeRef.current = mode
      },
      selectAll(isAll) {
        let list: LX.List.ListMusics
        if (isAll) {
          // 只全选用户当前看到的行（搜索过滤时就是命中的那些）
          list = [...visibleList]
        } else {
          list = []
        }
        selectedListRef.current = list
        setSelectedList(list)
      },
      getSelectedList() {
        return selectedListRef.current
      },
      getListId() {
        return currentListIdRef.current || listId || listState.activeListId
      },
      scrollToTop() {
        flatListRef.current?.scrollToOffset({
          offset: 0,
          animated: true,
        })
      },
    }))

    useEffect(() => {
      // 卸载护栏：本 effect 里的加载链是「异步取数据 → rAF → 再 rAF」，而用户完全
      // 可能在这条链跑完之前就按「返回」离开歌曲列表（反复进出「我的收藏」时尤其
      // 常见）。没有护栏的话，链尾会在已卸载的组件上 setState，并对已经销毁的
      // FlatList 调 scrollToIndex / scrollToOffset —— 每次进出都留一串迟到回调，
      // 是本页「反复进出后只剩列表能滑、其余点击全失效」的可疑来源之一。
      let cancelled = false
      const rafIds: number[] = []
      // 进页首屏的滚动事件（幽灵偏移纠正 / 程序化恢复位置）都不是用户滚动，
      // 不能写回「上次滚动位置」——否则一次幽灵偏移就把用户存的滚动位置冲成 0。
      // （原来只在恢复位置那一帧才置位，幽灵偏移更早到达时仍会误存。）
      listFirstScrollRef.current = true
      const scheduleRaf = (fn: () => void) => {
        rafIds.push(requestAnimationFrame(() => {
          if (cancelled) return
          fn()
        }))
      }
      /**
       * 定位到「正在播放的那首」。
       * 歌单里没有正在播放的歌时返回 false（不高亮也不跳转）。
       */
      const jumpToPlaying = (id: string): boolean => {
        if (playerState.playMusicInfo.listId != id) return false
        const playIndex = playerState.playInfo.playIndex
        if (playIndex == null || playIndex < 0) return false
        // 数据还没进列表时不能定位（scrollToIndex 会抛「out of range」被吞掉，
        // 用户看到的就是「点了没反应」）——留待数据到齐后再试。
        if (!listDataRef.current.length) return false
        try {
          // 程序化定位到当前播放：先停用幽灵守卫，避免定位结果被拉回顶部
          phantomGuard.stop()
          return scrollToRowIndex(Math.floor(playIndex / (rowInfoRef.current.rowNum ?? 1)))
        } catch {
          return false
        }
      }

      /**
       * 消费一次「滚到正在播放那首」的待办请求。
       * 立即返回 false 表示这次条件还不满足（列表没载入 / 不是正在播放的那张表），
       * 稍后由数据载入完成的分支再消费一次。
       */
      const tryPendingJump = (id: string): boolean => {
        if (!pendingJumpToPlayingRef.current) return false
        if (jumpToPlaying(id)) {
          pendingJumpToPlayingRef.current = false
          return true
        }
        // 这张表里没有正在播放的歌：清掉待办，不要留在那里等下次莫名跳动
        if (playerState.playMusicInfo.listId != id) pendingJumpToPlayingRef.current = false
        return false
      }

      const handleJumpToPlayingRequest = (id: string) => {
        pendingJumpToPlayingRef.current = true
        scheduleRaf(() => { tryPendingJump(id) })
      }

      const updateList = (id: string) => {
        if (cancelled) return
        if (currentListIdRef.current == id) {
          // 歌单已经载入过（组件没卸载、再次点开同一张歌单）：不再重载数据，
          // 但仍要定位到正在播放的那首 —— 否则「点开正在播放的歌单」永远停在顶部。
          scheduleRaf(() => { jumpToPlaying(id) })
          return
        }
        setList([])
        listDataRef.current = []
        currentListIdRef.current = id
        void Promise.all([getListMusics(id), getListPosition(id)])
          .then(([list, position]) => {
            if (cancelled) return
            scheduleRaf(() => {
              if (currentListIdRef.current != id) return
              selectedListRef.current = []
              setSelectedList([])
              listDataRef.current = list
              setList(list)
              setListVersion((v) => v + 1)
              scheduleRaf(() => {
                listFirstScrollRef.current = true
                // 用户刚点过这张歌单 → 优先滚到正在播放那首（不管之前存过什么滚动位置）
                if (tryPendingJump(id)) return
                if (waitJumpListPositionRef.current) {
                  waitJumpListPositionRef.current = false
                  if (playerState.playMusicInfo.listId == id && playerState.playInfo.playIndex > -1) {
                    try {
                      // 程序化定位到当前播放：先停用幽灵守卫，避免定位结果被拉回顶部
                      phantomGuard.stop()
                      scrollToRowIndex(Math.floor(
                        playerState.playInfo.playIndex / (rowInfoRef.current.rowNum ?? 1),
                      ))
                      return
                    } catch {}
                  }
                }
                // 有「上次滚动位置」要恢复时同样先停用守卫（0 不必停：此时守卫正好负责归零）
                if (position > 0) phantomGuard.stop()
                flatListRef.current?.scrollToOffset({ offset: position, animated: false })
              })
            })
          })
          .catch(() => {
            // getListMusics / getListPosition 任一 reject 时，绝不能把列表永久停在 []，
            // 否则「重新打开歌单直接空白」。
          })
      }
      const handleChange = (ids: string[]) => {
        // iPad 横屏是常驻 master-detail 右栏，挂载时按持久化的「上次选中列表」载入，
        // 而全局 activeListId 可能指向另一张表（或已被清成 default）。旧写法下
        // 「从歌单里移除歌曲」删的是 activeListId 那张表、这一屏却不刷新 ——
        // 用户看到的就是「竖屏能删、横屏删了没反应」。
        const id = currentListIdRef.current || listState.activeListId
        if (cancelled || !id || !ids.includes(id)) return
        void getListMusics(id).then((list) => {
          if (cancelled || currentListIdRef.current != id) return
          selectedListRef.current = []
          setSelectedList([])
          // 原地同步行对象，保持 data 引用不变，避免整表替换触发渲染窗口重置。
          const current = listDataRef.current
          if (current.length === list.length) {
            for (let i = 0; i < list.length; i++) current[i] = list[i]
            setListVersion((v) => v + 1)
          } else {
            listDataRef.current = list
            setList(list)
            setListVersion((v) => v + 1)
          }
        })
      }

      // 初始载入哪条列表：
      // 1) 优先用父级显式传入的 listId（用户刚点的那一条）——「点开我的收藏 →
      //    返回 → 立刻再点开」时，持久化的「上次选中列表」可能还是返回时写入的
      //    default，只按持久化值载入会进错列表，观感就是「点了但没进去」。
      // 2) 没传时退回持久化值。
      const initialListId = listId
      if (initialListId) {
        waitJumpListPositionRef.current = playerState.playMusicInfo.listId === initialListId
        updateList(initialListId)
      } else void getListPrevSelectId().then(updateList)

      global.state_event.on('mylistToggled', updateList)
      global.state_event.on('mylistJumpToPlaying', handleJumpToPlayingRequest)
      global.app_event.on('myListMusicUpdate', handleChange)
      loadListRef.current = updateList

      return () => {
        cancelled = true
        loadListRef.current = null
        for (const id of rafIds) cancelAnimationFrame(id)
        rafIds.length = 0
        global.state_event.off('mylistToggled', updateList)
        global.state_event.off('mylistJumpToPlaying', handleJumpToPlayingRequest)
        global.app_event.off('myListMusicUpdate', handleChange)
      }
      // listId 刻意不进依赖：只在挂载时读一次即可（覆盖层每次打开都是全新挂载），
      // 进了依赖反而会在同一实例内因父级重渲染而重复跑整条加载链。
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // 父级显式换了一张表（iPad 横屏点左栏另一张列表）：右栏是常驻挂载的，
    // 不能只在挂载时读一次 listId。`setActiveList` 在「id 没变」时直接 return、
    // 不广播 mylistToggled，只靠事件会漏掉这些切换。
    const prevListIdPropRef = useRef(listId)
    useEffect(() => {
      if (prevListIdPropRef.current === listId) return
      prevListIdPropRef.current = listId
      if (!listId) return
      loadListRef.current?.(listId)
    }, [listId])

    // 关键字一变（进入/退出搜索、边打字边过滤）就回到顶部：
    // 过滤后可见行数可能远小于原滚动位置，不回顶会看到「列表中部一片空白」；
    // 这次程序化滚动同样不能写回整表的持久位置（listFirstScrollRef）。
    const prevFilterRef = useRef('')
    useEffect(() => {
      if (prevFilterRef.current === filterText) return
      prevFilterRef.current = filterText
      listFirstScrollRef.current = true
      flatListRef.current?.scrollToOffset({ offset: 0, animated: false })
    }, [filterText])

    const activeIndex = usePlayIndex()

    // 播放态变化时把当前歌曲滚进视野。
    //
    // 旧行为：只有在**挂载**那一刻（waitJumpListPositionRef）才会 scrollToIndex，
    // 于是「在右栏歌单里点一首歌 → 播放了，但列表纹丝不动、当前行还在屏幕外」，
    // 用户以为没生效（尤其 iPad 分栏下右栏是常驻的，永远不会重新挂载）。
    // 这里补上「由点击/切歌引起的 index 变化」这一路的跟随滚动：
    // 仅在 index 真的变了、且列表已有数据时滚，避免与「恢复上次滚动位置」互相打断。
    const prevActiveIndexRef = useRef(-1)
    useEffect(() => {
      const prev = prevActiveIndexRef.current
      prevActiveIndexRef.current = activeIndex
      if (activeIndex < 0) return
      if (activeIndex === prev) return
      if (!listDataRef.current.length) return
      // 过滤状态下可见行数可能小于原表，下标映射到「可见行」
      const visibleIndex = filterStateRef.current
        ? visibleList.findIndex((info) => info.id === listDataRef.current[activeIndex]?.id)
        : activeIndex
      if (visibleIndex < 0) return
      const columns = rowInfoRef.current.rowNum ?? 1
      // 等一帧：切歌与新行数据到齐后再定位，否则可能滚到旧布局上
      requestAnimationFrame(() => {
        scrollToRowIndex(Math.floor(visibleIndex / columns), true)
      })
    }, [activeIndex, visibleList, scrollToRowIndex])

    const handlePlay = (index: number) => {
      // ⚠️ 必须用「这一屏实际显示的歌单 id」，不能用全局 activeListId。
      //
      // 用户实测（2026-11-11）：分栏/覆盖层下直接点歌单里的歌没反应，得先点一下
      // 那张歌单（把它变成激活列表）再点歌才行。原因就是这里读的是全局
      // listState.activeListId —— 当前显示的是 A，全局激活的却是 B，于是
      // `playList(B, index)` 会去 B 里取同下标的另一首，或者下标越界直接什么都不做。
      // currentListIdRef 是 updateList() 真正加载的那张表，最贴近用户看到的这一屏。
      const targetListId = currentListIdRef.current || listId || listState.activeListId
      void playList(targetListId, index)
    }

    const handleUpdateSelectedList = (newList: LX.List.ListMusics) => {
      if (selectedListRef.current.length && newList.length == visibleList.length) onSelectAll(true)
      else if (selectedListRef.current.length == visibleList.length) onSelectAll(false)
      selectedListRef.current = newList
      setSelectedList(newList)
    }
    const handleSelect = (item: LX.Music.MusicInfo, pressIndex: number) => {
      let newList: LX.List.ListMusics
      if (selectModeRef.current == 'single') {
        prevSelectIndexRef.current = pressIndex
        const index = selectedListRef.current.indexOf(item)
        if (index < 0) {
          newList = [...selectedListRef.current, item]
        } else {
          newList = [...selectedListRef.current]
          newList.splice(index, 1)
        }
      } else {
        if (selectedListRef.current.length) {
          const prevIndex = prevSelectIndexRef.current
          const currentIndex = pressIndex
          if (prevIndex == currentIndex) {
            newList = []
          } else if (currentIndex > prevIndex) {
            newList = visibleList.slice(prevIndex, currentIndex + 1)
          } else {
            newList = visibleList.slice(currentIndex, prevIndex + 1)
            newList.reverse()
          }
        } else {
          newList = [item]
          prevSelectIndexRef.current = pressIndex
        }
      }

      handleUpdateSelectedList(newList)
    }

    // 行组件（ListItem / OnlineListItem）收到的 index 是**原列表下标**——
    // 行号显示、播放、播放态高亮都依赖它，所以就地过滤时序号也不会跳动。
    // 只有多选「区间」要按用户实际看到的行序算，这里换算一次（未过滤时两者相同）。
    const toVisibleIndex = (item: LX.Music.MusicInfo, originalIndex: number) => {
      return filterStateRef.current?.visibleById.get(item.id) ?? originalIndex
    }

    const handlePress = (item: LX.Music.MusicInfo, index: number) => {
      // 同 OnlineList/List.tsx：去掉 rAF 延迟与 homePagerIdle 守卫（PagerView 已
      // scrollEnabled={false}，守卫已无意义，且历史上会把点击静默吞掉）。
      // 点击直接同步进入播放链路，避免 JS 帧驱动停摆时「列表能滑、点了没反应」。
      if (isMultiSelectModeRef.current) {
        handleSelect(item, toVisibleIndex(item, index))
      } else {
        handlePlay(index)
      }
    }

    const handleLongPress = (item: LX.Music.MusicInfo, index: number) => {
      if (isMultiSelectModeRef.current) return
      prevSelectIndexRef.current = toVisibleIndex(item, index)
      handleUpdateSelectedList([item])
      onMuiltSelectMode()
    }

    // 滚动位置落盘的节流时刻。
    // 旧实现每个滚动事件（≈16ms 一次）都调一次 saveListPosition —— 内部虽然有 1s
    // 的写盘节流，但每次都要跑一遍 async initPosition + 改对象 + 起定时器，
    // 长列表快速滑动时这些微任务会挤占 JS 线程（用户反馈的「滑动掉帧」）。
    const scrollSaveAtRef = useRef(0)
    const handleScroll = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (listFirstScrollRef.current) {
        listFirstScrollRef.current = false
        return
      }
      // 过滤中列表是「临时视图」：滚动位置属于整表的持久状态，不能在这里写回，
      // 否则搜完退出，整表会被带到搜索结果所在的位置。
      if (filterStateRef.current) return
      const now = Date.now()
      if (now - scrollSaveAtRef.current < 500) return
      scrollSaveAtRef.current = now
      // 同上：滚动位置要存到「这一屏实际显示的列表」上，不能存到全局 activeListId
      // （横屏右栏常驻时两者可能不同，会把位置写到别的歌单上）。
      void saveListPosition(currentListIdRef.current || listState.activeListId, nativeEvent.contentOffset.y)
    }

    /**
     * 滚动期间暂停封面加载（见 core/music/coverUrl.ts）。
     *
     * 每行进入视野都会申请封面，旧实现只限制「同时 4 个」，队列本身没有上限：
     * 快速滑动一次能堆几十上百个任务，手指停下后它们还在陆续发请求、陆续 setState
     * 让该行重渲染 —— 表现就是「列表停下还在抖」，省电模式（CPU 降频）下更明显。
     * 这里在滚动时暂停入队，停止 120ms 后恢复，恢复时所有挂载中的行会重新取封面。
     */
    const coverResumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    // 每帧都 clearTimeout + setTimeout 会持续制造定时器对象；滚动事件 16ms 一次，
    // 这里限到 150ms 一次，效果相同（停止滚动 120ms 后照样恢复）。
    const coverPauseAtRef = useRef(0)
    const pauseCoverLoadWhileScrolling = useCallback(() => {
      const now = Date.now()
      if (now - coverPauseAtRef.current < 150) return
      coverPauseAtRef.current = now
      setCoverLoadPaused(true)
      if (coverResumeTimerRef.current) clearTimeout(coverResumeTimerRef.current)
      coverResumeTimerRef.current = setTimeout(() => {
        coverResumeTimerRef.current = null
        setCoverLoadPaused(false)
      }, 120)
    }, [])
    useEffect(() => () => {
      if (coverResumeTimerRef.current) clearTimeout(coverResumeTimerRef.current)
      // 离开页面时必须解除全局暂停，否则其它列表的封面再也不会加载
      setCoverLoadPaused(false)
    }, [])

    // renderItem 引用必须永远不变：每次 List 重新渲染时若 renderItem 是新函数，
    // VirtualizedList 会重置渲染窗口回 initialNumToRender，表现为播放中列表
    // 「只显示前面部分、下方空白/加载不全」。通过 ref 镜像所有依赖，useCallback([])
    // 固定引用；行级刷新由 extraData={listVersion|activeIndex} 驱动。
    const renderDepsRef = useRef({
      activeIndex,
      selectedList,
      handlePress,
      handleLongPress,
      onShowMenu,
      rowInfo,
      isShowAlbumName,
      isShowInterval,
      isShowSource,
      showCover,
      // 过滤时：可见行下标 → 原列表下标（行号 / 播放 / 高亮用）
      filterOriginalById: filterState?.originalById ?? null,
      playingId: playerState.playMusicInfo.musicInfo?.id ?? '',
    })
    renderDepsRef.current = {
      activeIndex,
      selectedList,
      handlePress,
      handleLongPress,
      onShowMenu,
      rowInfo,
      isShowAlbumName,
      isShowInterval,
      isShowSource,
      showCover,
      filterOriginalById: filterState?.originalById ?? null,
      playingId: playerState.playMusicInfo.musicInfo?.id ?? '',
    }
    // 底部悬浮层（迷你播放器 + 底部 Tab + 安全区）统一避让高度
    const bottomInset = useBottomOverlayInset()
    const renderItem = useCallback<NonNullable<FlatListType['renderItem']>>(({ item, index }) => {
      const d = renderDepsRef.current
      // 就地过滤时 FlatList 给的是「可见行」下标；行号、播放、播放态高亮都要用
      // 原列表下标，这里换算（未过滤时映射表为 null，等价于原样透传）。
      const itemIndex = d.filterOriginalById?.get(item.id) ?? index
      if (item.source === 'wy') {
        return (
          <OnlineListItem
            item={item as LX.Music.MusicInfoOnline}
            index={itemIndex}
            onPress={d.handlePress}
            onLongPress={d.handleLongPress}
            onShowMenu={d.onShowMenu}
            selectedList={d.selectedList as LX.Music.MusicInfoOnline[]}
            playingId={d.playingId}
            rowInfo={d.rowInfo}
            isShowAlbumName={d.isShowAlbumName}
            isShowInterval={d.isShowInterval}
            listId='dailyrec_wy'
            showSource={d.isShowSource}
            showCover={d.showCover}
          />
        )
      } else {
        return (
          <ListItem
            item={item}
            index={itemIndex}
            activeIndex={d.activeIndex}
            onScrollBeginDrag={Keyboard.dismiss}
            onPress={d.handlePress}
            onLongPress={d.handleLongPress}
            onShowMenu={d.onShowMenu}
            selectedList={d.selectedList}
            rowInfo={d.rowInfo}
            isShowAlbumName={d.isShowAlbumName}
            isShowInterval={d.isShowInterval}
            showCover={d.showCover}
          />
        )
      }
    }, [])
    const getkey: FlatListType['keyExtractor'] = (item) => item.id
    // 头高 / 视口高：定位用 scrollToOffset 自己算偏移，必须知道这两个数
    const handleHeaderLayout = (e: { nativeEvent: { layout: { height: number } } }) => {
      const height = e.nativeEvent.layout.height
      if (Math.abs(height - headerHeightRef.current) < 1) return
      headerHeightRef.current = height
      // 头高变化（首帧测得、或页头内容变高变矮）时，把还没消费掉的定位请求补做一次
      if (pendingJumpToPlayingRef.current) {
        const id = listState.activeListId
        requestAnimationFrame(() => {
          if (!pendingJumpToPlayingRef.current) return
          if (playerState.playMusicInfo.listId != id) return
          const playIndex = playerState.playInfo.playIndex
          if (playIndex == null || playIndex < 0) return
          if (!listDataRef.current.length) return
          phantomGuard.stop()
          scrollToRowIndex(Math.floor(playIndex / (rowInfoRef.current.rowNum ?? 1)))
          pendingJumpToPlayingRef.current = false
        })
      }
    }
    const handleListLayout = (e: { nativeEvent: { layout: { height: number } } }) => {
      viewportHeightRef.current = e.nativeEvent.layout.height
    }
    // ⚠️ 这里的 `index` 已经是**行号**，不要再除以 numColumns。
    // FlatList 在 numColumns > 1 时会把 data 折成「行」，同时把 getItemCount 改成
    // ceil(len / numColumns)，再原样把 getItemLayout 交给 VirtualizedList ——
    // 也就是说 VirtualizedList 用它自己的行下标来调用这个函数。
    // 旧实现又除了一次 numColumns（offset 只有正确值的一半），于是：
    //   竖屏（1 列）÷1 无事，横屏（2 列）每次定位都落在目标的一半位置
    //   —— 用户实测「竖屏定位准、横屏定位不准」。
    const getItemLayout: FlatListType['getItemLayout'] = (data, index) => {
      return { length: ITEM_HEIGHT, offset: ITEM_HEIGHT * index, index }
    }

    return (
      <FlatList
        ref={flatListRef}
        {...phantomGuard.props}
        onScroll={(e) => { phantomGuard.props.onScroll(e); handleScroll(e); pauseCoverLoadWhileScrolling() }}
        style={styles.list}
        onLayout={handleListLayout}
        contentContainerStyle={{ paddingBottom: bottomInset }}
        // 就地过滤：命中的行仍由**这一个** FlatList 渲染，不另开结果列表
        data={visibleList}
        // 包一层只为了量头高（定位要按「头高 + 行号×行高」算偏移）。
        // 不加样式、不加额外内边距，视觉与直接传 header 完全一致。
        ListHeaderComponent={header ? (
          <View onLayout={handleHeaderLayout}>{header}</View>
        ) : null}
        ListEmptyComponent={isFiltering ? (
          <View style={styles.empty}>
            <Text color={theme['c-font-label']}>{t('list_search_empty')}</Text>
          </View>
        ) : null}
        // 搜索时键盘是弹起的：必须让行上的点击穿透（否则第一次点是「收键盘」），
        // 拖动列表则顺手收键盘。
        keyboardShouldPersistTaps='handled'
        keyboardDismissMode='on-drag'
        // 首屏只挂 12 行（旧值 30）：每行都有封面 Image + 文本 + 图标，一次性挂 30 行
        // 相当于进歌单瞬间解码 30 张封面，这正是「点进歌单先卡一下」的主因。
        // 有 getItemLayout，滚动时补渲染不会闪。
        initialNumToRender={12}
        maxToRenderPerBatch={10}
        updateCellsBatchingPeriod={60}
        // key：numColumns 变更（旋转/分屏）时强制重挂载 FlatList——
        // RN 不支持运行中变更 numColumns，直接改值会崩溃；重挂载时数据保存在本组件 state 中不丢失
        key={`cols-${numColumns}`}
        numColumns={numColumns}
        horizontal={false}
        // windowSize=8（旧值 10）= 前后各留 4 屏。iOS 的 removeClippedSubviews 关闭时
        // 窗口越大常驻的行越多，滑动时布局/内存开销越高；8 屏对「快速甩动」仍足够。
        windowSize={8}
        removeClippedSubviews={false}
        // iOS 上必须显式设置 scrollEventThrottle，否则滚动事件只在手势结束时
        // 触发一次，VirtualizedList 渲染窗口无法跟随滚动，列表下方一片空白。
        scrollEventThrottle={16}
        renderItem={renderItem}
        keyExtractor={getkey}
        // listVersion 驱动「原地更新行对象」后的行级刷新；activeIndex 驱动播放态高亮行刷新。
        extraData={`${listVersion}|${activeIndex}`}
        getItemLayout={getItemLayout}
      />
    )
  },
)

const styles = createStyle({
  container: {
    flex: 1,
  },
  list: {
    flexGrow: 1,
    flexShrink: 1,
  },
  empty: {
    paddingTop: 36,
    paddingBottom: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
})

export default List
