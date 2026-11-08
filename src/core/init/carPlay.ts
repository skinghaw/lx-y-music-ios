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
 */
export default () => {
  if (!isCarPlaySupported) return () => {}

  const sync = () => {
    void buildSnapshot()
      .then(snapshot => { updateCarPlaySnapshot(snapshot) })
      .catch((err: any) => { log.warn(`[CarPlay] 构建快照失败: ${err?.message ?? err}`) })
  }

  sync()
  const timer = setInterval(sync, SYNC_INTERVAL_MS)

  const offSelect = addCarPlaySelectListener((info) => {
    void handleSelect(info)
  })

  const handlePlayInfoChanged = () => { sync() }
  global.state_event.on('playMusicInfoChanged', handlePlayInfoChanged)
  global.state_event.on('playStateChanged', handlePlayInfoChanged)
  global.state_event.on('mylistUpdated', handlePlayInfoChanged)
  global.state_event.on('playPlayedListChanged', handlePlayInfoChanged)

  return () => {
    clearInterval(timer)
    offSelect()
    global.state_event.off('playMusicInfoChanged', handlePlayInfoChanged)
    global.state_event.off('playStateChanged', handlePlayInfoChanged)
    global.state_event.off('mylistUpdated', handlePlayInfoChanged)
    global.state_event.off('playPlayedListChanged', handlePlayInfoChanged)
  }
}
