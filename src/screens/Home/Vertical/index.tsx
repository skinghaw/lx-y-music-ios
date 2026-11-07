import Content from './Content'
import BottomTabBar from './BottomTabBar'
import PlayerBar from '@/components/player/PlayerBar'
import commonState from '@/store/common/state'

export default ({ componentId }: { componentId: string }) => {
  return (
    <>
      <Content />
      {/* compact：底部紧接 Tab 栏，减小播放条下方留白 */}
      <PlayerBar componentId={commonState.componentIds[commonState.componentIds.length - 1]?.id!} isHome compact />
      <BottomTabBar />
    </>
  )
}
