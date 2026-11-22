/**
 * 全局下载进度浮层（RNN overlay）。
 *
 * 形态：屏幕最顶端一条 3pt 通栏进度条 + 其下方一个右上角小胶囊
 * （图标 / 「下载中 1/3」/ 百分比 / 速度）。全部任务结束后变为绿色「下载完成」，
 * 由 `core/downloadProgress.ts` 延迟关闭。
 *
 * ## 数据来源
 *
 * 直接读 `store/download/state`，并用一个 ref Set 记住「本次浮层生命周期内见过的
 * 任务 id」—— 下载列表是**全量历史**（可能上千条），不按会话过滤会把几个月前的
 * 已完成任务也算进总进度，表现为进度条一开始就是 87%。
 *
 * ## 主题
 *
 * overlay 由 `Navigation.showOverlay` 渲染，位于应用主题 Context 之外。
 * 与 Toast 同样的坑：用 `useTheme()` 拿到的是模块加载时的初始主题，用户切暗色后
 * 这里不更新（表现为浮层底色错位）。因此直接读模块级 `state.theme`。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native'

import { Icon } from '@/components/common/Icon'
import themeState from '@/store/theme/state'
import downloadState from '@/store/download/state'
import commonState from '@/store/common/state'
import { useSafeAreaTop } from '@/store/common/hook'
import { navigations } from '@/navigation'
import { clamp01 } from '@/utils/tools'
import { useI18n } from '@/lang'

import DownloadTask = LX.Download.DownloadTask

const FINISHED_STATUS: Array<DownloadTask['status']> = ['completed', 'error', 'paused']

interface Snapshot {
  total: number
  finished: number
  /** 已收敛到 [0,1] 的整体进度 */
  percent: number
  speed: string
  isAllDone: boolean
}

const EMPTY: Snapshot = { total: 0, finished: 0, percent: 0, speed: '', isAllDone: false }

interface Props {
  componentId: string
  /**
   * 由 `core/downloadProgress.ts` 决定要统计哪些任务（含时间窗过滤与「恢复暂停任务」的
   * 显式纳入）。浮层不再自己扫 `downloadState.tasks` —— 两边各扫一次必然口径不一致。
   */
  initialTaskIds?: string[]
}

// 完成态用 iOS 系统绿。
// 注意：主题里**没有** `c-success` 这个 key（DownloadBall 里 `theme['c-success']`
// 靠 Record 强转骗过了 TS，运行时拿到 undefined，所以它的「完成变绿」其实一直无效）。
// 这里不重复那个坑，直接用固定值。
const SUCCESS_COLOR = '#34C759'

export default ({ componentId: _componentId, initialTaskIds }: Props) => {
  const theme = themeState.theme
  const t = useI18n()
  const safeAreaTop = useSafeAreaTop()
  // 本次浮层关注的任务 id（只统计「这次开始下载的」）
  const trackedRef = useRef<Set<string>>(new Set())
  const [snapshot, setSnapshot] = useState<Snapshot>(EMPTY)

  useEffect(() => {
    // 初始清单来自模块（它已经做过僵尸任务过滤）。这里只是接管并按事件增量维护。
    for (const id of initialTaskIds ?? []) trackedRef.current.add(id)

    const recompute = () => {
      const tracked = trackedRef.current
      if (tracked.size === 0) {
        setSnapshot(EMPTY)
        return
      }

      let finished = 0
      let progressSum = 0
      let total = 0
      let speed = ''

      for (const task of downloadState.tasks) {
        if (!tracked.has(task.id)) continue
        total++
        if (FINISHED_STATUS.includes(task.status)) {
          finished++
          progressSum += 1
        } else {
          // 原生回调的 percent 是 0~100，也可能越界（参考 DownloadBall 的 clamp01 处理）
          const raw = Number(task.progress?.percent)
          const ratio = clamp01((Number.isFinite(raw) ? raw : 0) / 100)
          progressSum += ratio
          if (!speed && task.status === 'downloading' && task.progress?.speed) {
            speed = task.progress.speed
          }
        }
      }

      if (total === 0) {
        setSnapshot(EMPTY)
        return
      }

      const isAllDone = finished === total
      setSnapshot({
        total,
        finished,
        // 全部结束时直接画满：失败任务的 percent 可能停在 30%~40%，
        // 若继续取真实平均值会出现「已完成、条却只走了一半」的矛盾状态
        percent: isAllDone ? 1 : clamp01(progressSum / total),
        speed,
        isAllDone,
      })
    }

    const handleTaskAdd = (task: DownloadTask) => {
      trackedRef.current.add(task.id)
      recompute()
    }
    const handleListChanged = () => { recompute() }

    recompute()
    global.app_event.on('download_task_add', handleTaskAdd)
    global.app_event.on('download_progress_update', recompute)
    global.app_event.on('download_status_update', recompute)
    global.app_event.on('download_list_changed', handleListChanged)

    return () => {
      global.app_event.off('download_task_add', handleTaskAdd)
      global.app_event.off('download_progress_update', recompute)
      global.app_event.off('download_status_update', recompute)
      global.app_event.off('download_list_changed', handleListChanged)
    }
  // initialTaskIds 是 overlay 创建时一次性传入的，之后由 download_task_add 增量补充，
  // 不需要也不应该重新订阅（重跑 effect 会把已完成的跟踪集合清掉）。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const fillColor = snapshot.isAllDone ? SUCCESS_COLOR : theme['c-primary']

  const label = useMemo(() => {
    if (snapshot.isAllDone) return t('download_progress_completed')
    if (snapshot.total > 1) {
      return t('download_progress_downloading_multi', {
        done: String(snapshot.finished),
        total: String(snapshot.total),
      })
    }
    return t('download_progress_downloading')
  }, [snapshot.isAllDone, snapshot.total, snapshot.finished, t])

  const percentText = `${Math.round(snapshot.percent * 100)}%`

  if (snapshot.total === 0) return null

  return (
    <View style={styles.root} pointerEvents="box-none">
      {/* 顶部通栏细进度条：纯展示，不接收触摸 */}
      <View style={styles.barTrack} pointerEvents="none">
        <View style={[styles.barFill, { width: `${snapshot.percent * 100}%`, backgroundColor: fillColor }]} />
      </View>

      {/* 右上角胶囊：可点击进入下载管理 */}
      <TouchableOpacity
        activeOpacity={0.8}
        onPress={() => {
          navigations.pushDownloadManagerScreen(commonState.componentIds[commonState.componentIds.length - 1]?.id)
        }}
        style={[styles.pill, { top: safeAreaTop + 6 }]}
      >
        <View style={[styles.pillInner, { backgroundColor: fillColor }]}>
          <Icon
            name={snapshot.isAllDone ? 'checkbox-marked' : 'download-2'}
            size={13}
            color="#fff"
          />
          <Text style={styles.pillText} numberOfLines={1}>
            {label}
          </Text>
          {!snapshot.isAllDone && (
            <Text style={styles.pillPercent}>
              {percentText}
              {snapshot.speed ? ` · ${snapshot.speed}` : ''}
            </Text>
          )}
        </View>
      </TouchableOpacity>
    </View>
  )
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  barTrack: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 3,
    backgroundColor: 'rgba(0,0,0,0.12)',
  },
  barFill: {
    height: 3,
    borderTopRightRadius: 2,
    borderBottomRightRadius: 2,
  },
  pill: {
    position: 'absolute',
    right: 10,
    // top 由安全区动态给出（避开刘海/状态栏）
    maxWidth: '80%',
  },
  pillInner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    // 一点点投影，避免在浅色封面 / 白色页面上「糊」在一起
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: 3,
  },
  pillText: {
    color: '#fff',
    fontSize: 12,
    marginLeft: 5,
    maxWidth: 150,
  },
  pillPercent: {
    color: 'rgba(255,255,255,0.9)',
    fontSize: 11,
    marginLeft: 6,
  },
})
