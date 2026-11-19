import playerState from '@/store/player/state'
import listState from '@/store/list/state'
import { getListMusicSync } from '@/utils/listManage'
import { playTempList } from '@/core/list'
import { playListById } from '@/core/player/player'
import { getPlayHistory } from '@/utils/data'
import { toast } from '@/utils/tools'
import { log } from '@/utils/log'
import {
  addCarPlaySelectListener,
  isCarPlayConnected,
  isCarPlaySupported,
  updateCarPlaySnapshot,
  type CarPlaySelectInfo,
} from '@/utils/nativeModules/carPlay'

const MAX_ITEMS_PER_SECTION = 60
const MAX_USER_LISTS = 6
const SYNC_INTERVAL_MS = 15000

interface CarPlayItem {
  id: string
  listId: string
  title: string
  subtitle: string
}

interface CarPlaySection {
  id: string
  title: string
  items: CarPlayItem[]
}

const toItem = (listId: string, musicInfo: LX.Music.MusicInfo): CarPlayItem => ({
  id: musicInfo.id,
  listId,
  title: musicInfo.name,
  subtitle: musicInfo.singer ?? '',
})

/**
 * 构建车机界面快照。
 *
 * 只放「点得动」的数据：每一项都带 listId，选中后能直接 playListById；
 * 「最近播放」没有对应列表，走 listId 为空 + 临时列表播放的分支。
 */
const buildSnapshot = async() => {
  const sections: CarPlaySection[] = []
  const playMusicInfo = playerState.playMusicInfo

  const current = playMusicInfo.musicInfo
  if (current) {
    const musicInfo = 'progress' in current ? current.metadata.musicInfo : current
    sections.push({
      id: 'now',
      title: playerState.isPlay ? '正在播放' : '已暂停',
      items: [{
        id: musicInfo.id,
        listId: playMusicInfo.listId ?? '',
        title: musicInfo.name,
        subtitle: musicInfo.singer ?? '',
      }],
    })
  }

  const queueListId = playMusicInfo.listId
  if (queueListId) {
    const queue = getListMusicSync(queueListId)
    if (queue.length) {
      sections.push({
        id: 'queue',
        title: '播放队列',
        items: queue.slice(0, MAX_ITEMS_PER_SECTION).map(item => toItem(queueListId, item)),
      })
    }
  }

  const loveList = getListMusicSync(listState.loveList.id)
  if (loveList.length) {
    sections.push({
      id: 'love',
      title: '我喜欢',
      items: loveList.slice(0, MAX_ITEMS_PER_SECTION).map(item => toItem(listState.loveList.id, item)),
    })
  }

  for (const list of listState.userList.slice(0, MAX_USER_LISTS)) {
    const musics = getListMusicSync(list.id)
    if (!musics.length) continue
    sections.push({
      id: list.id,
      title: list.name,
      items: musics.slice(0, MAX_ITEMS_PER_SECTION).map(item => toItem(list.id, item)),
    })
  }

  const history = await getPlayHistory()
  if (history.length) {
    sections.push({
      id: 'recent',
      title: '最近播放',
      items: history.slice(0, MAX_ITEMS_PER_SECTION).map(item => ({
        id: item.musicInfo.id,
        listId: '',
        title: item.musicInfo.name,
        subtitle: item.musicInfo.singer ?? '',
      })),
    })
  }

  return { title: 'LX Music', sections }
}

const handleSelect = async(info: CarPlaySelectInfo) => {
  const musicId = info.id
  if (!musicId) return

  if (info.listId) {
    await playListById(info.listId, musicId)
    return
  }

  // 最近播放：没有持久列表，用临时列表播（不影响用户自己的歌单）
  try {
    const history = await getPlayHistory()
    const index = history.findIndex(item => item.musicInfo.id === musicId)
    if (index < 0) {
      toast('这首歌已不在最近播放里')
      return
    }
    playTempList(
      'carplay_recent',
      history.map(item => item.musicInfo) as LX.Music.MusicInfoOnline[],
      index,
    )
  } catch (err: any) {
    log.error(`[CarPlay] 播放失败: ${err?.message ?? err}`)
  }
}

/**
 * CarPlay 初始化：推送快照 + 处理车机点歌。
 * 只在原生模块存在（iOS 且编译进工程）时生效。
 *
 * ## 2026-11-19 重写：车机没连就别干活
 *
 * 用户反馈「刚切歌缓冲时、从后台回前台时，横屏点击要等 1~2 秒」，真凶就在这里：
 *
 *   1. 旧实现只判断「原生模块编译进来了」（`isCarPlaySupported`），**不判断车机是否
 *      真的连着** —— 于是每一台 iPad/iPhone 都在跑车机逻辑；
 *   2. 切歌会同时发 `playMusicInfoChanged` + `playStateChanged`，旧实现每个事件都
 *      立刻建一次快照 → **同一秒建两遍**；`mylistUpdated` / `playPlayedListChanged`
 *      还会再加；
 *   3. 每次建快照都要 `await getPlayHistory()` 读盘 + parse 几千条历史，再把最多
 *      500 项对象跨桥推给原生，原生 `dispatch_async(main_queue)` 在主线程建模板
 *      （`LXCarPlayModule.m`）—— 主线程正忙，点击的 hit-test 只能排队。
 *
 * 现在：未连接时只做一次很轻的 `isConnected` 探测（原生同步取个指针，不建任何界面），
 * 事件合并到 600ms 一次、并发合并成一次；连接后才按原来的 15s 周期刷新。
 */
const SYNC_DEBOUNCE_MS = 600

export default () => {
  if (!isCarPlaySupported) return () => {}

  let connected = false
  let syncing = false
  let pending = false
  let disposed = false
  let debounceTimer: ReturnType<typeof setTimeout> | null = null

  const push = async() => {
    if (disposed || !connected) return
    if (syncing) {
      // 正在建就只记一个「还要再来一次」：切歌时两个事件不会再各建一遍
      pending = true
      return
    }
    syncing = true
    try {
      const snapshot = await buildSnapshot()
      if (!disposed && connected) updateCarPlaySnapshot(snapshot)
    } catch (err: any) {
      log.warn(`[CarPlay] 构建快照失败: ${err?.message ?? err}`)
    } finally {
      syncing = false
      if (pending) {
        pending = false
        void push()
      }
    }
  }

  const syncSoon = () => {
    if (debounceTimer != null) return
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      void push()
    }, SYNC_DEBOUNCE_MS)
  }

  /** 探测连接状态；刚连上时立刻推一次（原生 attach 不会通知 JS） */
  const probe = async() => {
    if (disposed) return
    let next = false
    try {
      next = await isCarPlayConnected()
    } catch {
      next = false
    }
    if (disposed) return
    if (next !== connected) {
      connected = next
      if (connected) void push()
      return
    }
    // 已连接：周期刷新（队列/歌单可能在手机上改过）
    if (connected) void push()
  }

  void probe()
  const timer = setInterval(() => { void probe() }, SYNC_INTERVAL_MS)

  const offSelect = addCarPlaySelectListener((info) => {
    void handleSelect(info)
  })

  // 未连接时这些事件连 debounce 都不需要起（省一次 setTimeout）
  const handlePlayInfoChanged = () => {
    if (connected) syncSoon()
  }
  global.state_event.on('playMusicInfoChanged', handlePlayInfoChanged)
  global.state_event.on('playStateChanged', handlePlayInfoChanged)
  global.state_event.on('mylistUpdated', handlePlayInfoChanged)
  global.state_event.on('playPlayedListChanged', handlePlayInfoChanged)

  return () => {
    disposed = true
    clearInterval(timer)
    if (debounceTimer != null) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    offSelect()
    global.state_event.off('playMusicInfoChanged', handlePlayInfoChanged)
    global.state_event.off('playStateChanged', handlePlayInfoChanged)
    global.state_event.off('mylistUpdated', handlePlayInfoChanged)
    global.state_event.off('playPlayedListChanged', handlePlayInfoChanged)
  }
}
