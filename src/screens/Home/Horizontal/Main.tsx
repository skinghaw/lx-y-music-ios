import { useEffect, useMemo, useState, type ReactNode } from 'react'
import Search from '../Views/Search'
import SongList from '../Views/SongList'
import Mylist from '../Views/Mylist'
import Leaderboard from '../Views/Leaderboard'
import Setting from '../Views/Setting'
import Discovery from '../Views/Discovery'
import commonState, { type InitState as CommonState } from '@/store/common/state'
import DailyRec from '../Views/DailyRec'
import TXDailyRec from '../Views/DailyRec/TXDailyRec'
import MyPlaylist from '../Views/MyPlaylist'
import SubscribedAlbums from '@/screens/Home/Views/SubscribedAlbums'
import FollowedArtists from '@/screens/Home/Views/FollowedArtists'
import PlayHistory from '../Views/PlayHistory'
import WebDAV from '../Views/WebDAV'

import LocalDownload from '../Views/LocalDownload'
import TXPlaylist from '../Views/TxPlaylist'
import KgPlaylist from '../Views/KgPlaylist'
import KgDailyRec from '../Views/KgDailyRec'
import LandscapeCentered from '@/components/layout/LandscapeCentered'

// 以下子页面在 iPad 横屏右栏内保持原样（铺满右栏）：
//  - 已做精细横屏（Leaderboard/Setting）或自带 useHorizontalMode 处理（SubscribedAlbums/FollowedArtists）
//  - 网格型每日推荐（DailyRec/TXDailyRec/KgDailyRec），铺满右栏可自然多列，观感更佳
// 其余纯竖屏子页面统一限宽居中，避免列表行被拉得过长。竖屏不受影响（Main 仅横屏挂载）。
const FULLWIDTH_LANDSCAPE_IDS = new Set([
  'nav_top',
  'nav_setting',
  'nav_subscribed_albums',
  'nav_followed_artists',
  'nav_daily_rec',
  'nav_tx_daily_rec',
  'nav_kg_daily_rec',
  // 已用 LandscapeDetailLayout 做真正横屏分栏，需铺满右栏才能体现分栏效果
  'nav_local_download',
  // 「我的列表」新 UI 在横屏下做 master-detail 分栏（左列表名 + 右歌曲），需铺满右栏
  'nav_love',
  // 「歌单列表」横屏下标签常驻左栏 + 歌单列表右栏（master-detail），需铺满右栏
  'nav_songlist',
  // 「我的歌单 / QQ 音乐歌单 / 酷狗音乐歌单」点击后内嵌 SonglistDetail（ LandscapeDetailLayout 分栏），需铺满右栏
  'nav_my_playlist',
  'nav_tx_playlist',
  'nav_kg_playlist',
  // 「搜索」结果页点击歌单后内嵌 SonglistDetail 分栏，需铺满右栏
  'nav_search',
])

/**
 * 切页后延后挂载右栏内容（iPad 横屏专用，2026-11-19 用户反馈「点设置或推荐都卡」）。
 *
 * 横屏不是 PagerView：切 tab / 切分类只是把右栏组件换一棵子树，旧组件卸载、
 * 新组件在同一帧整棵挂载（推荐页有多个横向书架、设置页有几十个开关滑块），
 * 与点击后的首帧渲染抢主线程 → 掉帧。先渲染空占位让左栏/底栏的选中态立刻生效，
 * REVEAL_DELAY 后再挂载内容。
 */
const REVEAL_DELAY = 120

const DeferredPage = ({ pageKey, children }: { pageKey: string, children: ReactNode }) => {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    setReady(false)
    const timer = setTimeout(() => { setReady(true) }, REVEAL_DELAY)
    return () => { clearTimeout(timer) }
  }, [pageKey])
  return ready ? <>{children}</> : null
}

const Main = () => {
  const [id, setId] = useState(commonState.navActiveId)

  useEffect(() => {
    const handleUpdate = (id: CommonState['navActiveId']) => {
      requestAnimationFrame(() => {
        setId(id)
      })
    }
    global.state_event.on('navActiveIdUpdated', handleUpdate)
    return () => {
      global.state_event.off('navActiveIdUpdated', handleUpdate)
    }
  }, [])

  const component = useMemo(() => {
    switch (id) {
      // 推荐（App 默认 tab）：此前漏了 case —— 竖屏停在推荐页转横屏时，
      // navActiveId('nav_discovery') 落进 default 分支被渲染成搜索页。
      // 横屏 index.tsx 的 PAGE_OWNED_HEADER_IDS 早已包含 nav_discovery
      // （推荐页自带大标题、接管页头），此处补齐即恢复「转横屏保持推荐页」。
      case 'nav_discovery':
        return <Discovery />
      case 'nav_play_history':
        return <PlayHistory />
      case 'nav_daily_rec':
        return <DailyRec />
      case 'nav_tx_daily_rec':
        return <TXDailyRec />
      case 'nav_my_playlist':
        return <MyPlaylist />
      case 'nav_songlist':
        return <SongList />
      case 'nav_top':
        return <Leaderboard />
      case 'nav_followed_artists':
        return <FollowedArtists />
      case 'nav_subscribed_albums':
        return <SubscribedAlbums />
      case 'nav_webdav':
        return <WebDAV />
      case 'nav_local_download':
        return <LocalDownload />
      case 'nav_tx_playlist':
        return <TXPlaylist />
      case 'nav_kg_playlist':
        return <KgPlaylist />
      case 'nav_kg_daily_rec':
        return <KgDailyRec />
      case 'nav_love':
        return <Mylist />
      case 'nav_setting':
        return <Setting />
      case 'nav_search':
      default:
        return <Search />
    }
  }, [id])

  return (
    <DeferredPage pageKey={id}>
      {FULLWIDTH_LANDSCAPE_IDS.has(id) ? component : <LandscapeCentered>{component}</LandscapeCentered>}
    </DeferredPage>
  )
}

export default Main
