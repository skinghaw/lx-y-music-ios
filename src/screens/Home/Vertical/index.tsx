import { useCallback, useEffect, useState } from 'react'
import { View } from 'react-native'

import Content from './Content'
import BottomTabBar from './BottomTabBar'
import Mine from '../Views/Mine'
import PlayerBar from '@/components/player/PlayerBar'
import commonState from '@/store/common/state'

export default ({ componentId }: { componentId: string }) => {
  const [mineVisible, setMineVisible] = useState(false)

  // 浮层打开期间如果导航发生切换（点底栏其它 tab、抽屉项等），自动收起浮层，
  // 否则用户会看到浮层压在目标页面之上、以为切换失败。
  useEffect(() => {
    const handleNavUpdate = () => setMineVisible(false)
    global.state_event.on('navActiveIdUpdated', handleNavUpdate)
    return () => {
      global.state_event.off('navActiveIdUpdated', handleNavUpdate)
    }
  }, [])

  const handleOpenMine = useCallback(() => setMineVisible(true), [])
  const handleCloseMine = useCallback(() => setMineVisible(false), [])

  return (
    <>
      {/* 「我的」只覆盖内容区，不遮挡播放条和底栏，保证任何时候都能切 tab */}
      <View style={{ flex: 1 }}>
        <Content />
        <Mine visible={mineVisible} onClose={handleCloseMine} />
      </View>
      {/* compact：底部紧接 Tab 栏，减小播放条下方留白 */}
      <PlayerBar componentId={commonState.componentIds[commonState.componentIds.length - 1]?.id!} isHome compact />
      <BottomTabBar mineVisible={mineVisible} onOpenMine={handleOpenMine} />
    </>
  )
}
