/**
 * 播放页「换源 / 音质」面板的打开信号。
 *
 * 为什么不用 props 传回调：两个入口（音质徽标、平台徽标）在组件树里被复用了两次 ——
 * 竖屏在 `Vertical/components/SongInfo.tsx`，横屏在 `Horizontal/components/Header.tsx`，
 * 而面板必须挂在**屏幕根节点**（`AnimatedSlideUpPanel` 用的是 `absoluteFill`，
 * 挂在头部里只会铺满头部那一小块）。从根节点往下传回调要穿过 4 层组件，
 * 且这两处徽标是纯展示组件，不该知道面板的存在。
 *
 * 所以走一个极小的模块级订阅：徽标点击 → emit，屏幕根节点 → 弹面板。
 * 只有 source / quality 两种信号，不值得引入全局 event 体系。
 */
type PanelKind = 'source' | 'quality'
type Listener = () => void

const listeners: Record<PanelKind, Set<Listener>> = {
  source: new Set(),
  quality: new Set(),
}

const emit = (kind: PanelKind) => {
  for (const listener of listeners[kind]) {
    try {
      listener()
    } catch (err) {
      // 单个订阅方报错不能拖垮其它订阅方（面板打不开比崩溃好排查）
      console.log(`[playPanels] ${kind} 面板打开回调异常`, err)
    }
  }
}

export const openPlaySourcePanel = () => { emit('source') }
export const openPlayQualityPanel = () => { emit('quality') }

/** 返回解除订阅函数（组件卸载时必须调用，否则面板持有已卸载组件的 ref） */
export const onOpenPlayPanel = (kind: PanelKind, listener: Listener): (() => void) => {
  listeners[kind].add(listener)
  return () => { listeners[kind].delete(listener) }
}
