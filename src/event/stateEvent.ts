import Event from './Event'
import type { InitState as CommonState } from '@/store/common/state'
import type { InitState as ListState } from '@/store/list/state'
import type { InitState as PlayerState } from '@/store/player/state'
import type { InitState as VersionState } from '@/store/version/state'
import type { InitState as AnnouncementState } from '@/store/announcement/state'
import { type I18n } from '@/lang'

// {
//   // sync: {
//   //   send_action_list: 'send_action_list',
//   //   handle_action_list: 'handle_action_list',
//   //   send_sync_list: 'send_sync_list',
//   //   handle_sync_list: 'handle_sync_list',
//   // },
// }

export class StateEvent extends Event {
  configUpdated(keys: Array<keyof LX.AppSetting>, setting: Partial<LX.AppSetting>) {
    this.emit('configUpdated', keys, setting)
  }

  wyLikedListChanged() {
    this.emit('wyLikedListChanged')
  }

  wyUidChanged() {
    this.emit('wyUidChanged')
  }

  txLikedListChanged() {
    this.emit('txLikedListChanged')
  }

  kgLikedListChanged() {
    this.emit('kgLikedListChanged')
  }

  wyFollowedListChanged() {
    this.emit('wyFollowedListChanged')
  }

  wySubscribedAlbumsChanged() {
    this.emit('wySubscribedAlbumsChanged')
  }

  wySubscribedPlaylistsChanged() {
    this.emit('wySubscribedPlaylistsChanged')
  }

  txSubscribedPlaylistsChanged() {
    this.emit('txSubscribedPlaylistsChanged')
  }

  kgSubscribedPlaylistsChanged() {
    this.emit('kgSubscribedPlaylistsChanged')
  }

  languageChanged(locale: I18n['locale']) {
    this.emit('languageChanged', locale)
  }

  fontSizeUpdated(size: number) {
    this.emit('fontSizeUpdated', size)
  }

  statusbarHeightUpdated(size: number) {
    this.emit('statusbarHeightUpdated', size)
  }

  safeAreaTopUpdated(size: number) {
    this.emit('safeAreaTopUpdated', size)
  }

  safeAreaBottomUpdated(size: number) {
    this.emit('safeAreaBottomUpdated', size)
  }

  apiSourceUpdated(source: LX.AppSetting['common.apiSource']) {
    this.emit('apiSourceUpdated', source)
  }

  themeUpdated(theme: LX.ActiveTheme) {
    this.emit('themeUpdated', theme)
  }

  bgPicUpdated(bgPic: string | null) {
    this.emit('bgPicUpdated', bgPic)
  }

  playerMusicInfoChanged(musicInfo: PlayerState['musicInfo']) {
    this.emit('playerMusicInfoChanged', musicInfo)
  }

  playMusicInfoChanged(playMusicInfo: PlayerState['playMusicInfo']) {
    this.emit('playMusicInfoChanged', playMusicInfo)
  }

  playInfoChanged(playInfo: PlayerState['playInfo']) {
    this.emit('playInfoChanged', playInfo)
  }

  playStateTextChanged(text: PlayerState['statusText']) {
    this.emit('playStateTextChanged', text)
  }

  playStateChanged(state: PlayerState['isPlay']) {
    this.emit('playStateChanged', state)
  }

  /**
   * 当前**实际**播放音质变化（取链返回的真实档位，不是设置里的偏好）。
   * 播放页音质徽标靠它刷新：换源 / 降级 / 手动切音质后都要跟着变。
   * musicId 用于按歌校验（切歌瞬间 quality 还是上一首的残留值）。
   */
  playQualityChanged(quality: PlayerState['quality'], musicId: PlayerState['qualityMusicId']) {
    this.emit('playQualityChanged', quality, musicId)
  }

  playProgressChanged(progress: PlayerState['progress']) {
    this.emit('playProgressChanged', progress)
  }

  playPlayedListChanged(playedList: PlayerState['playedList']) {
    this.emit('playPlayedListChanged', playedList)
  }

  playTempPlayListChanged(tempPlayList: PlayerState['tempPlayList']) {
    this.emit('playTempPlayListChanged', tempPlayList)
  }

  /**
   * 我的列表更新
   */
  mylistUpdated(
    lists: Array<LX.List.MyDefaultListInfo | LX.List.MyLoveListInfo | LX.List.UserListInfo>,
  ) {
    this.emit('mylistUpdated', lists)
  }

  /**
   * 我的列表切换
   */
  mylistToggled(id: string) {
    this.emit('mylistToggled', id)
  }

  /**
   * 「把这个歌单滚到正在播放的那首」。
   *
   * 为什么不能复用 mylistToggled：`setActiveList` 在 id 没变时会**直接 return**
   * （不广播事件），而用户「点开正在播放的那首所在的歌单」时往往点的就是当前
   * 已选中的那张——事件根本不会发出，所以连点很多次都没反应。
   * 定位请求必须与「切换列表」解耦，单独发一条。
   */
  mylistJumpToPlaying(id: string) {
    this.emit('mylistJumpToPlaying', id)
  }

  fetchingListStatusUpdated(fetchingListStatus: ListState['fetchingListStatus']) {
    this.emit('fetchingListStatusUpdated', fetchingListStatus)
  }

  syncStatusUpdated(status: LX.Sync.Status) {
    this.emit('syncStatusUpdated', status)
  }

  versionInfoUpdated(info: VersionState['versionInfo']) {
    this.emit('versionInfoUpdated', info)
  }

  versionInfoIgnoreVersionUpdated(version: VersionState['ignoreVersion']) {
    this.emit('versionInfoIgnoreVersionUpdated', version)
  }

  versionDownloadProgressUpdated(progress: VersionState['progress']) {
    this.emit('versionDownloadProgressUpdated', progress)
  }

  componentIdsUpdated(ids: CommonState['componentIds']) {
    this.emit('componentIdsUpdated', ids)
  }

  navActiveIdUpdated(id: CommonState['navActiveId']) {
    this.emit('navActiveIdUpdated', id)
  }

  sourceNamesUpdated(names: CommonState['sourceNames']) {
    this.emit('sourceNamesUpdated', names)
  }

  announcementUpdated(info: AnnouncementState) {
    this.emit('announcementUpdated', info)
  }
}

type EventMethods = Omit<EventType, keyof Event>

declare class EventType extends StateEvent {
  on<K extends keyof EventMethods>(event: K, listener: EventMethods[K]): any
  off<K extends keyof EventMethods>(event: K, listener: EventMethods[K]): any
}

export type StateEventTypes = Omit<EventType, keyof Omit<Event, 'on' | 'off'>>
export const createStateEventHub = (): StateEventTypes => {
  return new StateEvent()
}
