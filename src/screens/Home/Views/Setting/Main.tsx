import { forwardRef, useEffect, useImperativeHandle, useMemo, useState, type ComponentType, type ReactNode } from 'react'

import Basic from './settings/Basic'
import Player from './settings/Player'
import Search from './settings/Search'
import List from './settings/List'
import Download from './settings/Download'
import Sync from './settings/Sync'
import Backup from './settings/Backup'
import Other from './settings/Other'
import About from './settings/About'
import ThemeScreen from './settings/ThemeScreen'
import PlatformScreen from './settings/PlatformScreen'
import Stats from './settings/Stats'
import Device from './settings/Device'

export const SETTING_SCREENS = [
  'basic',
  'theme',
  'platform',
  'player',
  'search',
  'list',
  'download',
  'sync',
  'backup',
  'stats',
  'device',
  'other',
  'about',
] as const

export type SettingScreenIds = (typeof SETTING_SCREENS)[number]

export const SETTING_COMPONENTS: Record<SettingScreenIds, ComponentType> = {
  theme: ThemeScreen,
  platform: PlatformScreen,
  player: Player,
  search: Search,
  list: List,
  download: Download,
  sync: Sync,
  backup: Backup,
  stats: Stats,
  device: Device,
  other: Other,
  about: About,
  basic: Basic,
}

export interface MainType {
  setActiveId: (id: SettingScreenIds) => void
}

/**
 * 切换分类后延后挂载设置子页（iPad 横屏用，见 Setting/Horizontal）。
 *
 * 横屏是「左 NavList + 右内容」的分栏常驻布局：点左侧分类只是换右栏组件，
 * 不走原生 push（那是 iPhone 竖屏的 SettingDetail 路径）。于是整棵子页
 * （几十个分组/开关/滑块，每项还各自 useSettingValue 订阅）要在点击那一帧
 * 全部挂载完 —— 用户实测「iPad 横屏点设置里任意一项都卡一下」。
 *
 * 先渲染一个空占位（左栏高亮立刻生效），REVEAL_DELAY 后再挂载内容：
 * 点击反馈不再被这笔重活拖住。
 */
const REVEAL_DELAY = 160

const DeferredScreen = ({ screenKey, children }: { screenKey: string, children: ReactNode }) => {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    setReady(false)
    const timer = setTimeout(() => { setReady(true) }, REVEAL_DELAY)
    return () => { clearTimeout(timer) }
  }, [screenKey])
  return ready ? <>{children}</> : null
}

const Main = forwardRef<MainType, {}>((props, ref) => {
  const [id, setId] = useState(global.lx.settingActiveId)

  useImperativeHandle(ref, () => ({
    setActiveId(id) {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          setId(id)
        })
      })
    },
  }))

  const component = useMemo(() => {
    switch (id) {
      case 'theme':
        return <ThemeScreen />
      case 'platform':
        return <PlatformScreen />
      case 'player':
        return <Player />
      case 'search':
        return <Search />
      case 'list':
        return <List />
      case 'download':
        return <Download />
      case 'sync':
        return <Sync />
      case 'backup':
        return <Backup />
      case 'stats':
        // 之前漏了这个 case：点「听歌报告」会掉到 default 渲染「基础设置」，
        // 看上去就像「报告页没了 / 数据没了」。
        return <Stats />
      case 'device':
        return <Device />
      case 'other':
        return <Other />
      case 'about':
        return <About />
      case 'basic':
      default:
        return <Basic />
    }
  }, [id])

  return <DeferredScreen screenKey={id}>{component}</DeferredScreen>
})

export default Main
