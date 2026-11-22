import { useCallback, useEffect, useRef } from 'react'
import { useHorizontalMode } from '@/utils/hooks'
import PageContent from '@/components/common/PageContent'
import { setComponentId, setNavActiveId } from '@/core/common'
import { COMPONENT_IDS } from '@/config/constant'
import Vertical from './Vertical'
import Horizontal from './Horizontal'
import { navigations } from '@/navigation'
import ArtistSelectorManager from '@/components/selector/ArtistSelectorManager'
import settingState from '@/store/setting/state'
import { useI18n } from '@/lang'
import { BackHandler } from 'react-native'
import { toast } from '@/utils/tools.ts'
import commonState from '@/store/common/state'
import { useBackHandler } from '@/utils/hooks/useBackHandler.ts'

import { setSearchText as setSearchState } from '@/core/search/search'
// 下载进度已改由全局 overlay 呈现（navigation/components/DownloadProgress）
interface Props {
  componentId: string
}

export default ({ componentId }: Props) => {
  const isHorizontalMode = useHorizontalMode()
  const t = useI18n()
  const lastBackPressed = useRef(0)
  useEffect(() => {
    setComponentId(COMPONENT_IDS.home, componentId)

    if (settingState.setting['player.startupPushPlayDetailScreen']) {
      navigations.pushPlayDetailScreen(componentId)
    }

    const handleGlobalSearch = (text: string) => {
      setSearchState(text)
      setNavActiveId('nav_search')
    }

    global.app_event.on('triggerSearch', handleGlobalSearch)

    return () => {
      global.app_event.off('triggerSearch', handleGlobalSearch)
    }
  }, [componentId])

  useBackHandler(
    useCallback(() => {
      if (commonState.componentIds.length > 1) {
        return false
      }

      if (commonState.navActiveId === 'nav_setting') {
        return false
      }

      if (commonState.navActiveId === 'nav_play_history') {
        setNavActiveId(commonState.lastNavActiveId)
        return true
      }

      const now = Date.now()
      if (lastBackPressed.current && now - lastBackPressed.current < 2000) {
        BackHandler.exitApp()
        return true
      }

      lastBackPressed.current = now
      toast(t('exit_app_tip_double_press'))
      return true
    }, [t]),
  )

  return (
    <>
      <PageContent>{isHorizontalMode ? <Horizontal componentId={componentId} /> : <Vertical componentId={componentId} />}</PageContent>
      <ArtistSelectorManager />
      {/* 网易/QQ/酷狗登录弹窗管理器已迁至 SettingDetail：RN Modal 仅在其宿主视图
          挂在窗口上时才会呈现（RCTModalHostView 的 shouldBePresented 检查 self.window），
          Home 被 push 的原生页面覆盖后视图树脱离窗口，挂在 Home 里的弹窗永远无法呈现，
          表现为设置详情页里的登录按钮点了没反应。 */}
      {/* <YouTubeLoginManager /> */}
      {/*
        下载进度反馈已迁到全局浮层（RNN overlay，见 navigation/components/DownloadProgress）。
        原因：DownloadBall 挂在 Home 里，而播放页/歌单页都是原生 push 页，会把 Home 盖住，
        用户在那些页面点下载时本组件根本不在窗口上 —— 这正是「下载提示几乎没有」的根因。
        新浮层在任何页面都可见，且信息更全（进度条 + 数量 + 百分比 + 速度），
        两者同时存在会重复显示，所以这里只保留新的。
        回滚方式：恢复 <DownloadBall /> 并移除 DOWNLOAD_PROGRESS 的注册。
      */}
      {/* <DownloadBall /> */}
    </>
  )
}
