/**
 * 全局下载进度浮层的生命周期管理。
 *
 * ## 为什么要 overlay，而不是 Home 里的悬浮球
 *
 * 原来的进度反馈是 `components/DownloadBall`（右下角圆环），它挂在 `screens/Home` 里。
 * 但本 App 用 react-native-navigation 原生栈：播放页 / 歌单详情 / 设置详情都是
 * **push 上来的独立原生页面**，会把 Home 整个视图树盖住（RNN 里被覆盖的页面不在
 * 窗口上）。于是用户在播放页点下载时，DownloadBall 实际上是不可见的 ——
 * 这就是「下载提示几乎没有，只有完成时一个小勾」的根因（那个勾是 toast）。
 *
 * 解法与 Toast 一致：用 `Navigation.showOverlay` 挂一个浮层，它在原生栈之上，
 * 任何页面都能看到。overlay 必须 `componentBackgroundColor: 'transparent'` +
 * `interceptTouchOutside: false`，否则会挡住整页触摸。
 *
 * ## 谁负责显示/隐藏
 *
 * - 显示：`core/download.ts` 的 `addTask()` 里调用（所有下载入口最终都汇到这里）
 * - 隐藏：本模块自己订阅 `download_status_update` / `download_list_changed`，
 *   发现没有任何 waiting/downloading 任务后延迟关闭（留时间让用户看到「完成」）
 *
 * 幂等：重复调用 show 不会叠加多个 overlay。
 */

import { Navigation } from 'react-native-navigation'
import { DOWNLOAD_PROGRESS_SCREEN } from '@/navigation/screenNames'
import downloadState from '@/store/download/state'

/** 全部任务结束到关闭浮层之间的停留时间（让「下载完成」能被看见） */
const HIDE_DELAY_MS = 1800

/** 视为「仍在进行」的状态 */
const ACTIVE_STATUS: Array<LX.Download.DownloadTask['status']> = ['waiting', 'downloading']

let overlayId: string | null = null
let isShowing = false
let hideTimer: ReturnType<typeof setTimeout> | null = null
let isSubscribed = false

const hasActiveTask = () => downloadState.tasks.some(task => ACTIVE_STATUS.includes(task.status))

const cancelPendingHide = () => {
  if (hideTimer) {
    clearTimeout(hideTimer)
    hideTimer = null
  }
}

const resetShowing = () => {
  isShowing = false
  overlayId = null
}

export const dismissDownloadProgress = () => {
  cancelPendingHide()
  const id = overlayId
  if (!id) {
    resetShowing()
    return
  }
  resetShowing()
  // RNN 对已失效 id 的 dismissOverlay 可能既不 resolve 也不 reject，统一 catch 掉，
  // 绝不能让它的回调参与「是否显示下一个浮层」的判断（Toast 曾因此永久不再出现）。
  void Navigation.dismissOverlay(id).catch(() => {})
}

export const hideDownloadProgress = (delay = HIDE_DELAY_MS) => {
  cancelPendingHide()
  if (!isShowing) return
  if (delay <= 0) {
    dismissDownloadProgress()
    return
  }
  hideTimer = setTimeout(() => {
    hideTimer = null
    if (hasActiveTask()) return // 期间又有新任务进来，保持显示
    dismissDownloadProgress()
  }, delay)
}

const handleTaskStateChange = () => {
  if (!isShowing) return
  if (hasActiveTask()) {
    // 新任务加入 / 任务恢复：撤销即将关闭的定时器
    cancelPendingHide()
    return
  }
  hideDownloadProgress()
}

const subscribeIfNeeded = () => {
  if (isSubscribed) return
  isSubscribed = true
  global.app_event.on('download_status_update', handleTaskStateChange)
  global.app_event.on('download_list_changed', handleTaskStateChange)
}

/**
 * 确保进度浮层可见。已显示时只撤销待执行的关闭定时器。
 * 调用方：`core/download.ts` 的 `addTask()`。
 */
export const showDownloadProgress = () => {
  cancelPendingHide()
  subscribeIfNeeded()
  if (isShowing) return
  isShowing = true

  void Navigation.showOverlay({
    component: {
      name: DOWNLOAD_PROGRESS_SCREEN,
      options: {
        layout: {
          // 必须透明：overlay 是全屏容器，不透明会盖住整个 App
          componentBackgroundColor: 'transparent',
        },
        overlay: {
          // 只有浮层自身的小控件接收触摸，其余区域交给下层页面
          interceptTouchOutside: false,
        },
      },
    },
  }).then((componentId: string) => {
    overlayId = componentId
    // 极端时序：浮层创建期间任务已经全部结束 —— 立即安排关闭，否则会一直挂在屏幕上
    if (!hasActiveTask()) hideDownloadProgress(600)
  }).catch(() => {
    resetShowing()
  })
}
