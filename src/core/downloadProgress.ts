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

/**
 * 只跟踪「本次会话新开始」的任务。
 *
 * 磁盘里可能残留上次崩溃/被杀时 status 仍为 `downloading` 的僵尸任务 —— 它永远不会
 * 变成 completed，如果拿全量 tasks 判断「还有没有活跃任务」，浮层就永远关不掉。
 * 用 `createdAt` 做时间窗过滤，只把最近 10 秒内创建的活跃任务纳入统计。
 */
const NEW_TASK_WINDOW_MS = 10_000
const trackedIds = new Set<string>()

const syncTrackedFromState = () => {
  const now = Date.now()
  for (const task of downloadState.tasks) {
    if (!ACTIVE_STATUS.includes(task.status)) continue
    if (typeof task.createdAt === 'number' && now - task.createdAt > NEW_TASK_WINDOW_MS) continue
    trackedIds.add(task.id)
  }
}

const hasTrackedActive = () => {
  if (trackedIds.size === 0) return false
  return downloadState.tasks.some(task => trackedIds.has(task.id) && ACTIVE_STATUS.includes(task.status))
}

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
  // 关闭即结束本次追踪：否则下次开浮层时旧的 id 还在集合里，
  // 若那些任务已被删除，「是否还有活跃任务」的判断会一直为真。
  trackedIds.clear()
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
    if (hasTrackedActive()) return // 期间又有新任务进来，保持显示
    dismissDownloadProgress()
  }, delay)
}

const handleTaskStateChange = () => {
  if (!isShowing) return
  if (hasTrackedActive()) {
    // 新任务加入 / 任务恢复：撤销即将关闭的定时器
    cancelPendingHide()
    return
  }
  hideDownloadProgress()
}

const subscribeIfNeeded = () => {
  if (isSubscribed) return
  isSubscribed = true
  global.app_event.on('download_task_add', (task: LX.Download.DownloadTask) => {
    // 新任务一律纳入统计（不受 createdAt 时间窗限制：它一定是刚创建的）
    trackedIds.add(task.id)
    if (isShowing) cancelPendingHide()
  })
  global.app_event.on('download_status_update', handleTaskStateChange)
  global.app_event.on('download_list_changed', handleTaskStateChange)
}

/**
 * 确保进度浮层可见。已显示时只撤销待执行的关闭定时器。
 * 调用方：`core/download.ts` 的 `addTask()`。
 */
export const showDownloadProgress = (forceTaskId?: string) => {
  cancelPendingHide()
  subscribeIfNeeded()
  // 每次进入都同步一次：调用方（addTask）是「先写入 store 再调本函数」，
  // 所以此刻新任务已经在 tasks 里，必须收进 trackedIds，否则会在下面误判「没有活跃任务」。
  syncTrackedFromState()
  // 恢复暂停任务时 createdAt 是旧的，会被上面的时间窗过滤掉，这里显式纳入
  if (forceTaskId) trackedIds.add(forceTaskId)
  if (isShowing) return
  isShowing = true

  void Navigation.showOverlay({
    component: {
      name: DOWNLOAD_PROGRESS_SCREEN,
      // 把「要统计哪些任务」的决定权留在模块侧：浮层只按这份清单渲染，
      // 避免两边各自扫 tasks 导致口径不一致（僵尸任务、恢复的旧任务等）。
      passProps: { initialTaskIds: Array.from(trackedIds) },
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
    if (!hasTrackedActive()) hideDownloadProgress(600)
  }).catch(() => {
    resetShowing()
  })
}
