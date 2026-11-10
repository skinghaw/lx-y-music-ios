import { memo, useEffect, useRef, useState } from 'react'
import { View, AppState, Dimensions, Platform, PixelRatio } from 'react-native'
import { screenkeepAwake, screenUnkeepAwake, getCutoutLeftPx } from '@/utils/nativeModules/utils'
import StatusBar from '@/components/common/StatusBar'
import MoreBtn from './MoreBtn'
import Header from './components/Header'
import PageContent from '@/components/common/PageContent'
import PlayerPlaylist, { type PlayerPlaylistType } from '@/components/player/PlayerPlaylist.tsx'
import commonState, { type InitState as CommonState } from '@/store/common/state'

import Pic from './Pic'
// import ControlBtn from './ControlBtn'
import Lyric from './Lyric'
import Player from './Player'
import PlayQualityPanel from '../components/PlayQualityPanel'
import PlaySourcePanel from '../components/PlaySourcePanel'
import { createStyle } from '@/utils/tools'
import { marginLeftRaw } from './constant'
import { useStatusbarHeight } from '@/store/common/hook'
import { useSettingValue } from '@/store/setting/hook'
import { useLandscapeLayout } from '@/utils/landscapeLayout'

const useCutoutLeft = () => {
  const [cutoutLeftDp, setCutoutLeftDp] = useState(() => {
    if (Platform.OS === 'ios') return 0
    const screen = Dimensions.get('screen')
    const win = Dimensions.get('window')
    return Math.max(0, screen.width - win.width)
  })

  useEffect(() => {
    if (Platform.OS === 'ios') return
    const update = () => {
      void getCutoutLeftPx().then((px: number) => {
        setCutoutLeftDp(px > 0 ? Math.round(px / PixelRatio.get()) : 0)
      })
    }
    update()
    const sub = Dimensions.addEventListener('change', update)
    return () => { sub?.remove() }
  }, [])

  return cutoutLeftDp
}

export default memo(({ componentId }: { componentId: string }) => {
  const statusBarHeight = useStatusbarHeight()
  const isLandscapeStretch = useSettingValue('theme.isLandscapeStretch')
  const layout = useLandscapeLayout()
  const rawCutoutLeft = useCutoutLeft()
  const cutoutLeft = isLandscapeStretch ? 0 : rawCutoutLeft
  // 播放队列面板：与竖屏同一个组件，横屏由「下一首」右侧的菜单键唤起
  const playlistRef = useRef<PlayerPlaylistType>(null)

  useEffect(() => {
    screenkeepAwake()
    let appstateListener = AppState.addEventListener('change', (state) => {
      switch (state) {
        case 'active':
          if (!(commonState.componentIds as any).comment) screenkeepAwake()
          break
        case 'background':
          screenUnkeepAwake()
          break
      }
    })

    const handleComponentIdsChange = (ids: CommonState['componentIds']) => {
      if ((ids as any).comment) screenUnkeepAwake()
      else if (AppState.currentState == 'active') screenkeepAwake()
    }

    global.state_event.on('componentIdsUpdated', handleComponentIdsChange)

    // 必须用具名函数注册/移除：off 传新箭头函数无法匹配已注册监听，组件多次挂载后
    // 点 ☰ 会弹出多个队列面板（竖屏同款坑）
    const handleShowPlaylist = () => { playlistRef.current?.show() }
    global.app_event.on('showPlaylist', handleShowPlaylist)

    return () => {
      global.state_event.off('componentIdsUpdated', handleComponentIdsChange)
      global.app_event.off('showPlaylist', handleShowPlaylist)
      appstateListener.remove()
      screenUnkeepAwake()
    }
  }, [componentId])

  return (
    <PageContent>
      <StatusBar />
      <View style={{ ...styles.container, paddingTop: statusBarHeight }}>
        <View style={{ ...styles.left, width: `${layout.leftRatio * 100}%`, marginLeft: cutoutLeft }}>
          <Header componentId={componentId} />
          <View style={styles.leftContent}>
            <MoreBtn />
            <Pic componentId={componentId} />
          </View>
          <Player />
          {/* <View style={styles.controlBtn} nativeID="pageIndicator">
            <MoreBtn />
            <ControlBtn />
          </View> */}
        </View>
        <View style={{ ...styles.right, width: `${layout.rightRatio * 100}%`, maxWidth: Number.isFinite(layout.lyricMaxWidth) ? layout.lyricMaxWidth : undefined }}>
          <Lyric />
        </View>
      </View>
      {/* 音质 / 换源面板：挂在本页根节点，铺满全屏（徽标点击 → 这里弹出） */}
      <PlayQualityPanel />
      <PlaySourcePanel />
      <PlayerPlaylist ref={playlistRef} />
    </PageContent>
  )
})

const styles = createStyle({
  container: {
    flex: 1,
    flexDirection: 'row',
  },
  left: {
    flex: 1,
    width: '45%',
    paddingBottom: 10,
    // backgroundColor: 'rgba(0,0,0,0.1)',
  },
  leftContent: {
    flex: 1,
    marginLeft: marginLeftRaw,
    justifyContent: 'center',
    position: 'relative',
  },
  miniLyricContainer: {
    position: 'absolute',
    bottom: 20,
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  right: {
    width: '55%',
    flexGrow: 0,
    flexShrink: 0,
  },
  controlBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    // backgroundColor: '#eee',
  },
})
