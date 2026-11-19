import { LIST_IDS } from '@/config/constant'
import { markListsChanged } from '@/core/sync/webdavSync'
import { getPlayHistory, savePlayHistory } from '@/utils/data'

const MAX_HISTORY_SIZE = 5000
const MAX_HISTORY_TIME = 31 * 24 * 60 * 60 * 1000

interface AddPlayHistoryParams {
  musicInfo: LX.Music.MusicInfo
  playTime: number
  maxTime: number
  listId: string | null
}

let addPlayHistoryQueue = Promise.resolve()

/**
 * 播放历史变化 → 歌单同步，但**合并到 5 分钟一次**。
 *
 * 每次「听满一首歌」都会写一条历史。原来这里直接 `markListsChanged()`，语义是
 * 「歌单数据变了」→ 15 秒后上传整份 `playlists.json`（含最多 5000 条历史）。
 * 用户 2026-11-19 反馈「刚切歌时点不动」：那次上传要在主线程 `JSON.stringify`
 * 几 MB 的对象，正好撞在切歌后用户开始操作的窗口里；同时也是相册式流量消耗。
 *
 * 历史不是强实时数据：本机已经落盘，云端晚几分钟拿到没有影响。真正需要「立刻同步」
 * 的是听歌统计（走 `markPlayStatsChanged` 的独立通道，2 分钟节流、只传统计文件）。
 */
const HISTORY_SYNC_DELAY = 5 * 60 * 1000
let historySyncTimer: ReturnType<typeof setTimeout> | null = null
const markListsChangedByHistory = () => {
  if (historySyncTimer != null) return
  historySyncTimer = setTimeout(() => {
    historySyncTimer = null
    markListsChanged()
  }, HISTORY_SYNC_DELAY)
}

const getHistoryDay = (time: number) => {
  const date = new Date(time)
  const y = date.getFullYear()
  const m = `${date.getMonth() + 1}`.padStart(2, '0')
  const d = `${date.getDate()}`.padStart(2, '0')
  return `${y}-${m}-${d}`
}

export const resolvePlayHistorySource = (listId: string | null): LX.Player.PlayHistorySource => {
  if (!listId) return 'List'

  const sourceListId = listId
  if (sourceListId === 'search') return 'Search'
  if (sourceListId === LIST_IDS.DEFAULT) return 'Search'
  if (sourceListId.startsWith('dailyrec_') || sourceListId === 'heartbeat' || sourceListId === 'similar_songs_list') return 'Rec'
  if (sourceListId.startsWith('artist_detail_') || sourceListId.startsWith('album_')) return 'Detail'
  return 'List'
}

const addPlayHistoryInternal = async({
  musicInfo,
  playTime,
  maxTime,
  listId,
}: AddPlayHistoryParams) => {
  const playedAt = Date.now()
  const day = getHistoryDay(playedAt)
  const history = await getPlayHistory()
  const existedIndex = history.findIndex(
    item => item.musicInfo.id === musicInfo.id && getHistoryDay(item.playedAt) === day,
  )

  const source = resolvePlayHistorySource(listId)
  const item: LX.Player.PlayHistoryItem = {
    id: `${musicInfo.id}_${playedAt}`,
    musicInfo,
    playedAt,
    playTime,
    maxTime,
    listId,
    source,
  }

  if (existedIndex > -1) history.splice(existedIndex, 1)
  history.unshift(item)
  for (let index = history.length - 1; index > -1; index--) {
    if (history[index].playedAt < playedAt - MAX_HISTORY_TIME) history.splice(index, 1)
  }
  if (history.length > MAX_HISTORY_SIZE) history.splice(MAX_HISTORY_SIZE)

  await savePlayHistory(history)
  global.app_event.playHistoryUpdated()
  // 合并到 5 分钟一次（见 markListsChangedByHistory 的注释）
  markListsChangedByHistory()
}

export const addPlayHistory = async(params: AddPlayHistoryParams) => {
  const nextTask = addPlayHistoryQueue.catch(() => {}).then(async() => addPlayHistoryInternal(params))
  addPlayHistoryQueue = nextTask.then(() => undefined, () => undefined)
  return nextTask
}

export const getPlayHistoryByRange = async(startTime: number, endTime: number) => {
  const history = await getPlayHistory()
  return history.filter(item => item.playedAt >= startTime && item.playedAt <= endTime)
}

/**
 * 从播放历史移除条目。
 *
 * - entryIds：历史条目 id（`${musicInfo.id}_${playedAt}`），精确删一条；
 * - musicIds：歌曲 id，用于「按歌移除」——同一首歌在多天各有一条历史。
 *
 * 播放历史此前**没有删除接口**，列表菜单里的「移除」点了没有任何反应
 * （OnlineList 的 handleRemoveMusic 只处理平台歌单 id）。删完发
 * playHistoryUpdated，播放历史页据此自动刷新。
 */
export const removePlayHistoryItems = async({
  entryIds = [],
  musicIds = [],
}: {
  entryIds?: string[]
  musicIds?: string[]
}): Promise<number> => {
  if (!entryIds.length && !musicIds.length) return 0
  // 与 addPlayHistory 共用同一条串行队列（2026-11-19）。
  // 历史现在是「读内存 → 改 → 写内存」，两边并发就是经典的 read-modify-write 丢更新：
  // 一边删了一条、另一边用旧快照加了一首，删除结果被覆盖回去。
  const task = async() => {
    const history = await getPlayHistory()
    const entrySet = new Set(entryIds)
    const musicSet = new Set(musicIds)
    const next = history.filter(item => !entrySet.has(item.id) && !musicSet.has(item.musicInfo.id))
    const removed = history.length - next.length
    if (!removed) return 0
    await savePlayHistory(next)
    global.app_event.playHistoryUpdated()
    return removed
  }
  const nextTask = addPlayHistoryQueue.catch(() => {}).then(task)
  addPlayHistoryQueue = nextTask.then(() => undefined, () => undefined)
  return nextTask
}

/** 清空全部播放历史 */
export const clearPlayHistory = async() => {
  const history = await getPlayHistory()
  if (!history.length) return 0
  await savePlayHistory([])
  global.app_event.playHistoryUpdated()
  return history.length
}
