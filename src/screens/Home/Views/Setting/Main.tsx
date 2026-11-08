import { forwardRef, useImperativeHandle, useMemo, useState, type ComponentType } from 'react'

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

  return component
})

export default Main
