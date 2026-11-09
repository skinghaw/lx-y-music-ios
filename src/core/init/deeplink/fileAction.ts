import { readMetadata } from '@/utils/localMediaMetadata'
import { handleImportList } from '@/screens/Home/Views/Setting/settings/Backup/actions'
import { handleImportLocalFile } from '@/screens/Home/Views/Setting/settings/Basic/UserApiEditModal/action'
import { type FileType } from '@/utils/fs'
import { confirmDialog, handleReadFile } from '@/utils/tools'
import playerState from '@/store/player/state'
import { addTempPlayList } from '@/core/player/tempPlayList'
import { LIST_IDS } from '@/config/constant'
import { playNext } from '@/core/player/player'
import {
  buildLocalMusicInfo,
  buildLocalMusicInfoByFilePath,
} from '@/screens/Home/Views/Mylist/MyList/listAction'

/** 「单个歌单」文件的几种 type（电脑版 playlist / 本 App playListPart(_v2)） */
const SINGLE_LIST_TYPES = ['playlist', 'playListPart', 'playListPart_v2']

export const handleFileLXMCAction = async(file: FileType) => {
  // 先探一下文件类型，决定弹窗文案：单个歌单 vs 整包备份。
  // 用户从文件 App「用 LX-Y 打开」时看不到内容，文案必须说清后果：
  //   - 单个歌单：只新增这一个歌单，不动其他数据；
  //   - 整包：会用备份里的歌单/历史/统计覆盖本地（设置入口那条路仍是主入口）。
  let configData: any = null
  try {
    configData = await handleReadFile(file.path)
  } catch {
    configData = null
  }
  const isSingleList = SINGLE_LIST_TYPES.includes(configData?.type as string)
  const listName = (configData?.data as { name?: string } | undefined)?.name ?? ''

  if (
    !(await confirmDialog({
      message: isSingleList
        ? global.i18n.t('deep_link_file_playlist_confirm_tip', { name: file.name, listName })
        : global.i18n.t('deep_link_file_lxmc_confirm_tip', { name: file.name }),
    }))
  ) { return }

  handleImportList(file.path)
}

export const handleFileMusicAction = async(file: FileType) => {
  const info = await readMetadata(file.path)
  const isPlaying = !!playerState.playMusicInfo.musicInfo
  const musicInfo = info
    ? buildLocalMusicInfo(file.path, info)
    : buildLocalMusicInfoByFilePath(file)
  console.log(musicInfo)
  addTempPlayList([{ listId: LIST_IDS.PLAY_LATER, musicInfo, isTop: true }])
  if (isPlaying) void playNext()
}

export const handleFileJSAction = async(file: FileType) => {
  if (
    !(await confirmDialog({
      message: global.i18n.t('deep_link_file_js_confirm_tip', { name: file.name }),
    }))
  ) { return }

  handleImportLocalFile(file.path)
}
