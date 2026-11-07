import { LIST_IDS } from '@/config/constant'
import {
  createList,
  getListMusics,
  overwriteList,
  overwriteListFull,
  overwriteListMusics,
} from '@/core/list'
import { updateSetting } from '@/core/common'
import { filterSensitiveSettingsForSync, getAllDataForSync } from '@/core/sync/syncHelpers'
import { overwriteUserApis } from '@/core/userApi'
import { filterMusicList, fixNewMusicInfoQuality, toNewMusicInfo } from '@/utils'
import { savePlayHistory, getPlayHistory } from '@/utils/data'
import { normalizeRemoteSyncedDownloadTasks, saveDownloadTasks } from '@/utils/data/download'
import { log } from '@/utils/log'
import { confirmDialog, handleReadFile, handleSaveFile, showImportTip, toast } from '@/utils/tools'
import {
  isKMusicBackup,
  kMusicBackupSummary,
  kMusicBackupToUserLists,
  extractPlistData,
  kMusicRecentToPlayHistory,
} from '@/utils/kMusicBackup'
import { normalizeKMusicPlayStats, savePlayStats } from '@/core/playStats'
import listState from '@/store/list/state'
import downloadState from '@/store/download/state'

const getAllLists = async () => {
  const lists = []
  lists.push(
    await getListMusics(listState.defaultList.id).then((musics) => ({
      ...listState.defaultList,
      list: musics,
    }))
  )
  lists.push(
    await getListMusics(listState.loveList.id).then((musics) => ({
      ...listState.loveList,
      list: musics,
    }))
  )

  for await (const list of listState.userList) {
    lists.push(await getListMusics(list.id).then((musics) => ({ ...list, list: musics })))
  }

  return lists
}
const importOldListData = async (lists: any[]) => {
  const allLists = await getAllLists()
  for (const list of lists) {
    try {
      const targetList = allLists.find((l) => l.id == list.id)
      if (targetList) {
        targetList.list = filterMusicList((list.list as any[]).map((m) => toNewMusicInfo(m)) as LX.Music.MusicInfo[])
      } else {
        const listInfo = {
          name: list.name,
          id: list.id,
          list: filterMusicList((list.list as any[]).map((m) => toNewMusicInfo(m)) as LX.Music.MusicInfo[]),
          source: list.source,
          sourceListId: list.sourceListId,
          locationUpdateTime: list.locationUpdateTime ?? null,
        }
        allLists.push(listInfo as LX.List.UserListInfoFull)
      }
    } catch (err) {
      console.log(err)
    }
  }
  const defaultList = allLists.shift()!.list
  const loveList = allLists.shift()!.list
  await overwriteListFull({
    defaultList,
    loveList,
    userList: allLists as LX.List.UserListInfoFull[],
  })
}
const importNewListData = async (
  lists: Array<
    LX.List.MyDefaultListInfoFull | LX.List.MyLoveListInfoFull | LX.List.UserListInfoFull
  >
) => {
  const allLists = await getAllLists()
  for (const list of lists) {
    try {
      const targetList = allLists.find((l) => l.id == list.id)
      if (targetList) {
        targetList.list = filterMusicList(list.list).map((m) => fixNewMusicInfoQuality(m))
      } else {
        const data = {
          name: list.name,
          id: list.id,
          list: filterMusicList(list.list).map((m) => fixNewMusicInfoQuality(m)),
          source: (list as LX.List.UserListInfoFull).source,
          sourceListId: (list as LX.List.UserListInfoFull).sourceListId,
          locationUpdateTime: (list as LX.List.UserListInfoFull).locationUpdateTime ?? null,
        }
        allLists.push(data as LX.List.UserListInfoFull)
      }
    } catch (err) {
      console.log(err)
    }
  }
  const defaultList = allLists.shift()!.list
  const loveList = allLists.shift()!.list
  await overwriteListFull({
    defaultList,
    loveList,
    userList: allLists as LX.List.UserListInfoFull[],
  })
}

/**
 * Import a single list
 * @param listData
 * @param position
 * @returns
 */
export const handleImportListPart = async (
  listData: LX.ConfigFile.MyListInfoPart['data'],
  position: number = listState.userList.length
) => {
  const targetList = listState.allList.find((l) => l.id === listData.id)
  if (targetList) {
    const confirm = await confirmDialog({
      message: global.i18n.t('list_import_part_confirm', {
        importName: listData.name,
        localName: targetList.name,
      }),
      cancelButtonText: global.i18n.t('list_import_part_button_cancel'),
      confirmButtonText: global.i18n.t('list_import_part_button_confirm'),
      bgClose: false,
    })
    if (confirm) {
      listData.name = targetList.name
      void overwriteList(listData)
        .then(() => {
          toast(global.i18n.t('setting_backup_part_import_list_tip_success'))
        })
        .catch((err) => {
          log.error(err)
          toast(global.i18n.t('setting_backup_part_import_list_tip_error'))
        })
      return
    }
    listData.id += `__${Date.now()}`
  }
  const userList = listData as LX.List.UserListInfoFull
  void createList({
    name: userList.name,
    id: userList.id,
    list: userList.list,
    source: userList.source,
    sourceListId: userList.sourceListId,
    position: Math.max(position, -1),
  })
    .then(() => {
      toast(global.i18n.t('setting_backup_part_import_list_tip_success'))
    })
    .catch((err) => {
      log.error(err)
      toast(global.i18n.t('setting_backup_part_import_list_tip_error'))
    })
}

const showConfirm = async () => {
  return confirmDialog({
    message: global.i18n.t('list_import_part_confirm_tip'),
    cancelButtonText: global.i18n.t('dialog_cancel'),
    confirmButtonText: global.i18n.t('confirm_button_text'),
    bgClose: false,
  })
}

const importBackupData = async (data: LX.ConfigFile.AllDataV3['data']) => {
  if (!(await showConfirm())) return true

  if (data.lists) await overwriteListFull(data.lists)

  if (Array.isArray(data.playHistory)) {
    await savePlayHistory(data.playHistory)
    global.app_event.playHistoryUpdated()
  }

  if (Array.isArray(data.downloadTasks)) {
    const tasks = normalizeRemoteSyncedDownloadTasks(data.downloadTasks)
    downloadState.tasks = tasks
    await saveDownloadTasks(tasks)
    global.app_event.download_list_changed()
  }

  if (data.settings) updateSetting(filterSensitiveSettingsForSync(data.settings))

  if (data.userApis) await overwriteUserApis(data.userApis)
  
  toast('部分设置需要重启后生效')
}

// 导入 KMusic 备份（KMusic-Backup.json）：
// 1) favoritesSnapshot 里的歌单 → 落雪 userList
// 2) userDefaultsPlist 里的 kmusic_play_stats_v1 → 听歌报告统计
// 3) userDefaultsPlist 里的 kmusic_recent_played → 播放历史（时间戳为近似值）
const importKMusicBackup = async (backup: any) => {
  const summary = kMusicBackupSummary(backup)
  const confirm = await confirmDialog({
    title: '导入 KMusic 备份',
    message: summary + '\n\n是否导入这些歌单、听歌统计与播放记录？',
    cancelButtonText: global.i18n.t('dialog_cancel'),
    confirmButtonText: global.i18n.t('confirm_button_text'),
    bgClose: false,
  })
  if (!confirm) return true

  const done: string[] = []

  // ① 歌单（逐个容错：单个歌单失败不影响其它歌单）
  const userLists = kMusicBackupToUserLists(backup)
  let failedLists = 0
  for (const listInfo of userLists) {
    try {
      const targetList = listState.userList.find((l) => l.name === listInfo.name)
      if (targetList) {
        // 同名歌单：合并歌曲（filterMusicList 内部去重）
        const existing = await getListMusics(targetList.id)
        const merged = filterMusicList([...existing, ...listInfo.list])
        await overwriteList({ ...targetList, list: merged } as any)
      } else {
        await createList({
          name: listInfo.name,
          id: listInfo.id,
          list: listInfo.list,
          source: listInfo.source,
          sourceListId: listInfo.sourceListId,
          position: -1,
        })
      }
    } catch (err: any) {
      failedLists++
      log.error(`[KMusic 导入] 歌单「${listInfo.name}」导入失败: ${err?.message ?? err}`)
    }
  }
  if (userLists.length) done.push(`${userLists.length - failedLists} 个歌单`)
  if (failedLists) toast(`${failedLists} 个歌单导入失败，可查看日志`)

  // ② 听歌统计 + ③ 最近播放（均在 userDefaultsPlist 内；同样做容错，失败不阻断歌单导入）
  try {
    const { playStats, recentPlayed } = extractPlistData(backup)

    if (playStats) {
      const snapshot = normalizeKMusicPlayStats(playStats)
      if (snapshot) {
        await savePlayStats(snapshot)
        done.push(`听歌统计（${snapshot.dayStats.length} 天 / ${snapshot.songStats.length} 首）`)
      }
    }

    if (recentPlayed?.length) {
      const imported = kMusicRecentToPlayHistory(recentPlayed)
      if (imported.length) {
        // 与本地已有历史合并（按 id 去重，按时间倒序）
        const existed = await getPlayHistory()
        const map = new Map<string, LX.Player.PlayHistoryItem>()
        for (const item of existed) map.set(item.id, item)
        for (const item of imported) map.set(item.id, item)
        const merged = [...map.values()]
          .sort((a, b) => b.playedAt - a.playedAt)
          .slice(0, 5000)
        await savePlayHistory(merged)
        global.app_event.playHistoryUpdated()
        done.push(`最近播放 ${imported.length} 首`)
      }
    }
  } catch (err: any) {
    log.error(`[KMusic 导入] 统计数据导入失败: ${err?.message ?? err}`)
    toast('听歌统计导入失败，歌单已完成导入')
  }

  if (!done.length) {
    toast('未在备份中识别到可导入的数据')
    return true
  }

  toast(`已导入：${done.join('、')}`)
  return true
}

const importPlayList = async (path: string) => {
  let configData: any
  try {
    configData = await handleReadFile(path)
  } catch (error: any) {
    log.error(error.stack)
    throw error
  }

  // KMusic 备份格式识别（KMusic-Backup.json）
  if (isKMusicBackup(configData)) {
    return importKMusicBackup(configData)
  }

  switch (configData.type) {
    case 'defautlList':
      if (!(await showConfirm())) return true
      await overwriteListMusics(
        LIST_IDS.DEFAULT,
        filterMusicList(
          (configData.data as LX.List.MyDefaultListInfoFull).list.map((m) => toNewMusicInfo(m)) as LX.Music.MusicInfo[]
        )
      )
      break
    case 'playList':
      if (!(await showConfirm())) return true
      await importOldListData(configData.data)
      break
    case 'playList_v2':
      if (!(await showConfirm())) return true
      await importNewListData(configData.data)
      break
    case 'allData':
      if (!(await showConfirm())) return true
      if (configData.defaultList)
        await overwriteListMusics(
          LIST_IDS.DEFAULT,
          filterMusicList(
            (configData.defaultList as LX.List.MyDefaultListInfoFull).list.map((m) =>
              toNewMusicInfo(m)
            ) as LX.Music.MusicInfo[]
          )
        )
      else await importOldListData(configData.playList)
      break
    case 'allData_v2':
      if (!(await showConfirm())) return true
      await importNewListData(configData.playList)
      break
    case 'allData_v3':
      return importBackupData(configData.data as LX.ConfigFile.AllDataV3['data'])
    case 'playListPart':
      configData.data.list = filterMusicList(
        (configData.data as LX.ConfigFile.MyListInfoPart['data']).list.map((m) => toNewMusicInfo(m)) as LX.Music.MusicInfo[]
      )

      void handleImportListPart(configData.data)
      return true
    case 'playListPart_v2':
      configData.data.list = filterMusicList(
        (configData.data as LX.ConfigFile.MyListInfoPart['data']).list
      ).map((m) => fixNewMusicInfoQuality(m))

      void handleImportListPart(configData.data)
      return true

    default:
      showImportTip(configData.type)
  }
}

export const handleImportList = (path: string) => {
  console.log(path)
  toast(global.i18n.t('setting_backup_part_import_list_tip_unzip'))
  void importPlayList(path)
    .then((skipTip) => {
      if (skipTip) return
      toast(global.i18n.t('setting_backup_part_import_list_tip_success'))
    })
    .catch((err) => {
      log.error(err)
      toast(global.i18n.t('setting_backup_part_import_list_tip_error'))
    })
}

const exportAllList = async (path: string) => {
  const data: LX.ConfigFile.AllDataV3 = JSON.parse(
    JSON.stringify({
      type: 'allData_v3',
      data: await getAllDataForSync(),
    })
  )

  try {
    await handleSaveFile(path + '/lx_backup.lxmc', data)
  } catch (error: any) {
    log.error(error.stack)
    throw error
  }
}
export const handleExportList = (path: string) => {
  toast(global.i18n.t('setting_backup_part_export_list_tip_zip'))
  void exportAllList(path)
    .then(() => {
      toast(global.i18n.t('setting_backup_part_export_list_tip_success'))
    })
    .catch((err: any) => {
      log.error(err.message)
      toast(
        global.i18n.t('setting_backup_part_export_list_tip_failed') + ': ' + (err.message as string)
      )
    })
}

// iOS 导出：写入指定文件（供系统分享面板使用）
export const handleExportListToFile = async (filePath: string) => {
  const data: LX.ConfigFile.AllDataV3 = JSON.parse(
    JSON.stringify({
      type: 'allData_v3',
      data: await getAllDataForSync(),
    })
  )

  try {
    await handleSaveFile(filePath, data)
  } catch (error: any) {
    log.error(error.stack)
    throw error
  }
}
