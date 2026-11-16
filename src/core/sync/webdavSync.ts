import pako from 'pako'
import { AppState } from 'react-native'
import * as webdav from '@/utils/webdav'
import { overwriteListFull } from '@/core/list'
import { confirmDialog, toast } from '@/utils/tools'
import { updateSetting } from '@/core/common'
import settingState from '@/store/setting/state'
import { webDAVLog } from '@/core/webdavMusic/logger'
import { debounce } from '@/utils/common'
import { applyListOperation } from '@/utils/listManage'
import { overwriteUserApis } from '@/core/userApi.ts'
import { getPlayHistory, savePlayHistory } from '@/utils/data'
import {
  normalizeDownloadTasksForSync,
  normalizeRemoteSyncedDownloadTasks,
  saveDownloadTasks,
} from '@/utils/data/download'
import downloadState from '@/store/download/state'
import { flushPlayStats, getPlayStatsData, mergePlayStats } from '@/core/playStats'
import { getOperationQueue, clearOperationQueue, loadOperationQueue } from './opQueue'
import { filterSensitiveSettingsForSync, getAllDataForSync } from './syncHelpers'
import { buildLxBackupData } from './lxBackupFile'

let listsChanged = false
let isSyncing = false
let nextListsUploadExtraData: ListsSyncExtraData | null = null

interface ListsSyncFile {
  version?: string
  lastModified: number
  data: LX.List.ListDataFull
  playHistory?: LX.Player.PlayHistoryItem[]
  downloadTasks?: LX.Download.DownloadTask[]
}

interface ListsSyncExtraData {
  playHistory: LX.Player.PlayHistoryItem[]
  downloadTasks: LX.Download.DownloadTask[]
}

void loadOperationQueue()

const debouncedSync = debounce(() => {
  if (!settingState.setting['sync.webdav.enable'] || !settingState.setting['sync.webdav.syncLists']) return
  if (listsChanged) {
    void triggerWebDAVSync(false).finally(() => {
      listsChanged = false
    })
  }
}, 3000)

export const markListsChanged = () => {
  if (!settingState.setting['sync.webdav.enable']) return
  listsChanged = true
  debouncedSync()
}

function getRemoteListsFilePath(): string {
  const path = settingState.setting['sync.webdav.path'] || '/LX_Music/'
  const cleanPath = '/' + path.replace(/^\/|\/$/g, '')
  return `${cleanPath}/playlists.json`
}

function getRemoteSettingsFilePath(): string {
  const path = settingState.setting['sync.webdav.path'] || '/LX_Music/'
  const cleanPath = '/' + path.replace(/^\/|\/$/g, '')
  return `${cleanPath}/settings.json`
}

function getRemoteUserApisFilePath(): string {
  const path = settingState.setting['sync.webdav.path'] || '/LX_Music/'
  const cleanPath = '/' + path.replace(/^\/|\/$/g, '')
  return `${cleanPath}/user_apis.json`
}

function getRemotePlayStatsFilePath(): string {
  const path = settingState.setting['sync.webdav.path'] || '/LX_Music/'
  const cleanPath = '/' + path.replace(/^\/|\/$/g, '')
  return `${cleanPath}/play_stats.json`
}

/**
 * 听歌统计同步。
 *
 * 合并规则见 core/playStats.ts：按 (日期/歌曲, deviceId) 取最大值，展示时跨设备求和，
 * 所以多设备来回同步不会重复计数。
 */
async function syncPlayStats() {
  const path = getRemotePlayStatsFilePath()
  let remoteData: any = null
  let remoteContent: string | null = null
  try {
    remoteContent = await webdav.downloadFile(path)
    if (remoteContent) remoteData = JSON.parse(remoteContent)?.data ?? null
  } catch (error: any) {
    webDAVLog.warn(`[Stats Sync] 读取云端统计失败: ${error?.message ?? error}`)
  }

  const localBefore = getPlayStatsData().updatedAt
  const changed = mergePlayStats(remoteData)
  const remoteUpdatedAt = Number(remoteData?.updatedAt) || 0
  if (!changed && remoteContent && localBefore <= remoteUpdatedAt) return

  await flushPlayStats()
  await webdav.uploadFile(path, JSON.stringify({
    version: '1',
    lastModified: Date.now(),
    data: getPlayStatsData(),
  }))
  webDAVLog.info(`[Stats Sync] 统计已同步（本地合并${changed ? '有' : '无'}变化）`)
}

/**
 * 听歌统计变化后的**独立**同步触发（只动 play_stats.json）。
 *
 * 为什么需要：原来的同步只有三条触发路径 —— 冷启动、歌单变化后 debounce、
 * 手动点「同步」。用户「只听歌、不改歌单」时统计永远传不上去，另一台设备
 * 看到的还是上次的数字（体感就是「听歌报告没同步」）。
 *
 * 这里刻意不复用 `triggerWebDAVSync`：它会把歌单 / 设置 / 落雪快照全部重传一遍，
 * 因为几十秒的听歌记录去重传整份歌单不划算。改成只上传统计文件，并做 2 分钟节流。
 */
const STATS_SYNC_DELAY = 2 * 60 * 1000
let statsSyncTimer: ReturnType<typeof setTimeout> | null = null
let statsSyncing = false

export const markPlayStatsChanged = () => {
  if (!settingState.setting['sync.webdav.enable'] || !settingState.setting['sync.webdav.url']) return
  if (statsSyncTimer != null) return
  statsSyncTimer = setTimeout(() => {
    statsSyncTimer = null
    // 后台不做网络同步（iOS 会把请求一起挂起，白白多一次失败日志）；回前台后的
    // 下一次落盘会重新触发。
    if (AppState.currentState !== 'active') return
    if (statsSyncing || isSyncing) return
    statsSyncing = true
    void syncPlayStats()
      .catch((error: any) => { webDAVLog.warn(`[Stats Sync] 增量同步失败: ${error?.message ?? error}`) })
      .finally(() => { statsSyncing = false })
  }, STATS_SYNC_DELAY)
}

// 事件绑定放在 core/init/sync.ts（那里 global.app_event 一定已创建；
// 本模块可能在更早期被设置页 import，此时 app_event 还不存在）。
async function uploadUserApis(path: string): Promise<number> {
  const timestamp = Date.now()
  const { userApis } = await getAllDataForSync()
  const dataObject = {
    version: '2',
    lastModified: timestamp,
    data: userApis,
  }
  await webdav.uploadFile(path, JSON.stringify(dataObject))
  return timestamp
}

async function uploadLists(path: string, listsData: LX.List.ListDataFull): Promise<number> {
  const timestamp = Date.now()
  const { playHistory, downloadTasks } = nextListsUploadExtraData ?? await getAllDataForSync()
  nextListsUploadExtraData = null
  const dataObject: Record<string, any> = {
    version: '2',
    lastModified: timestamp,
    data: listsData,
  }
  if (settingState.setting['sync.webdav.syncPlayHistory']) {
    dataObject.playHistory = playHistory
  }
  if (settingState.setting['sync.webdav.syncDownloadTasks']) {
    dataObject.downloadTasks = downloadTasks
  }
  await webdav.uploadFile(path, JSON.stringify(dataObject))
  updateSetting({ 'sync.webdav.lastSyncTimeLists': timestamp })
  return timestamp
}

const normalizeRemoteListsData = (remoteData: ListsSyncFile | any): ListsSyncFile => ({
  ...remoteData,
  data: remoteData.data,
  lastModified: remoteData.lastModified ?? 0,
  playHistory: Array.isArray(remoteData.playHistory) ? remoteData.playHistory : undefined,
  downloadTasks: Array.isArray(remoteData.downloadTasks) ? remoteData.downloadTasks : undefined,
})

const mergePlayHistory = (
  localHistory: LX.Player.PlayHistoryItem[],
  remoteHistory?: LX.Player.PlayHistoryItem[],
) => {
  const historyMap = new Map<string, LX.Player.PlayHistoryItem>()
  for (const item of remoteHistory ?? []) historyMap.set(item.id, item)
  for (const item of localHistory) historyMap.set(item.id, item)
  return [...historyMap.values()]
    .sort((a, b) => b.playedAt - a.playedAt)
    .slice(0, 5000)
}

const mergeDownloadTasks = (
  localTasks: LX.Download.DownloadTask[],
  remoteTasks?: LX.Download.DownloadTask[],
) => {
  const taskMap = new Map<string, LX.Download.DownloadTask>()
  for (const task of remoteTasks ?? []) taskMap.set(task.id, task)
  for (const task of localTasks) taskMap.set(task.id, task)
  return normalizeDownloadTasksForSync([...taskMap.values()].sort((a, b) => b.createdAt - a.createdAt))
}

const mergeDownloadTasksForLocal = (
  localTasks: LX.Download.DownloadTask[],
  remoteTasks?: LX.Download.DownloadTask[],
) => {
  const taskMap = new Map<string, LX.Download.DownloadTask>()
  for (const task of normalizeRemoteSyncedDownloadTasks(remoteTasks ?? [])) taskMap.set(task.id, task)
  for (const task of localTasks) taskMap.set(task.id, task)
  return [...taskMap.values()].sort((a, b) => b.createdAt - a.createdAt)
}

const getRemoteDownloadTasksForLocal = (remoteTasks: LX.Download.DownloadTask[]) => {
  const localTaskMap = new Map(downloadState.tasks.map(task => [task.id, task]))
  return normalizeRemoteSyncedDownloadTasks(remoteTasks)
    .map(task => {
      const localTask = localTaskMap.get(task.id)
      if (!localTask) return task
      return {
        ...task,
        status: localTask.status,
        errorMsg: localTask.errorMsg,
        progress: localTask.progress,
        metadataStatus: localTask.metadataStatus,
        isRemoteSynced: localTask.isRemoteSynced,
      }
    })
    .sort((a, b) => b.createdAt - a.createdAt)
}

const getMergedExtraData = async(remoteData: ListsSyncFile): Promise<ListsSyncExtraData> => {
  const localHistory = settingState.setting['sync.webdav.syncPlayHistory'] ? await getPlayHistory() : []
  return {
    playHistory: settingState.setting['sync.webdav.syncPlayHistory'] ? mergePlayHistory(localHistory, remoteData.playHistory) : [],
    downloadTasks: settingState.setting['sync.webdav.syncDownloadTasks'] ? mergeDownloadTasks(downloadState.tasks, remoteData.downloadTasks) : [],
  }
}


const hasLocalExtraDataChanges = async(remoteData: ListsSyncFile) => {
  const localHistory = settingState.setting['sync.webdav.syncPlayHistory'] ? await getPlayHistory() : []
  const localDownloads = settingState.setting['sync.webdav.syncDownloadTasks'] ? normalizeDownloadTasksForSync(downloadState.tasks) : []
  const remoteHistory = settingState.setting['sync.webdav.syncPlayHistory'] ? (remoteData.playHistory ?? []) : []
  const remoteDownloads = settingState.setting['sync.webdav.syncDownloadTasks'] ? normalizeDownloadTasksForSync(remoteData.downloadTasks ?? []) : []
  return JSON.stringify({ playHistory: localHistory, downloadTasks: localDownloads }) !== JSON.stringify({ playHistory: remoteHistory, downloadTasks: remoteDownloads })
}

async function applySyncedExtraData(remoteData: ListsSyncFile) {
  if (settingState.setting['sync.webdav.syncPlayHistory'] && Array.isArray(remoteData.playHistory)) {
    await savePlayHistory(remoteData.playHistory)
    global.app_event.playHistoryUpdated()
  }
  if (settingState.setting['sync.webdav.syncDownloadTasks'] && Array.isArray(remoteData.downloadTasks)) {
    const tasks = getRemoteDownloadTasksForLocal(remoteData.downloadTasks)
    downloadState.tasks = tasks
    await saveDownloadTasks(tasks)
    global.app_event.download_list_changed()
  }
}

async function applyMergedExtraData(remoteData: ListsSyncFile) {
  if (settingState.setting['sync.webdav.syncPlayHistory']) {
    const localHistory = await getPlayHistory()
    await savePlayHistory(mergePlayHistory(localHistory, remoteData.playHistory))
    global.app_event.playHistoryUpdated()
  }

  if (settingState.setting['sync.webdav.syncDownloadTasks']) {
    const tasks = mergeDownloadTasksForLocal(downloadState.tasks, remoteData.downloadTasks)
    downloadState.tasks = tasks
    await saveDownloadTasks(tasks)
    global.app_event.download_list_changed()
  }
}

async function uploadSettings(path: string): Promise<number> {
  const timestamp = Date.now()
  const { settings } = await getAllDataForSync()
  const dataObject = {
    version: '2',
    lastModified: timestamp,
    data: settings,
  }
  await webdav.uploadFile(path, JSON.stringify(dataObject))
  return timestamp
}

export async function manualUploadSettingsAndApis() {
  if (isSyncing) {
    toast('正在同步中，请稍后...')
    return
  }
  if (!settingState.setting['sync.webdav.enable'] || !settingState.setting['sync.webdav.url']) {
    toast('请先启用并配置 WebDAV 同步')
    return
  }

  const confirm = await confirmDialog({
    title: '确认上传',
    message: '这将使用本地的“设置”和“自定义音源”完全覆盖云端的数据，此操作不可逆，确定要继续吗？',
    confirmButtonText: '上传',
  })
  if (!confirm) return

  isSyncing = true
  toast('开始上传...')
  try {
    const remoteSettingsPath = getRemoteSettingsFilePath()
    const remoteUserApisPath = getRemoteUserApisFilePath()

    await uploadSettings(remoteSettingsPath)
    await uploadUserApis(remoteUserApisPath)

    toast('上传成功！')
  } catch (error: any) {
    webDAVLog.error(`[Manual Upload] Failed: ${error.stack ?? error.message}`)
    toast(`上传失败: ${error.message}`, 'long')
  } finally {
    isSyncing = false
  }
}

export async function manualDownloadSettingsAndApis() {
  if (isSyncing) {
    toast('正在同步中，请稍后...')
    return
  }
  if (!settingState.setting['sync.webdav.enable'] || !settingState.setting['sync.webdav.url']) {
    toast('请先启用并配置 WebDAV 同步')
    return
  }

  const confirm = await confirmDialog({
    title: '确认下载',
    message: '这将使用云端的“设置”和“自定义音源”完全覆盖本地的数据，此操作不可逆，确定要继续吗？',
    confirmButtonText: '下载',
  })
  if (!confirm) return

  isSyncing = true
  toast('开始下载...')
  try {
    const remoteSettingsPath = getRemoteSettingsFilePath()
    const remoteUserApisPath = getRemoteUserApisFilePath()

    const remoteSettingsContent = await webdav.downloadFile(remoteSettingsPath)
    if (remoteSettingsContent) {
      const remoteSettingsData = JSON.parse(remoteSettingsContent)
      updateSetting(filterSensitiveSettingsForSync(remoteSettingsData.data))
    } else {
      toast('云端未找到设置文件，跳过设置同步')
    }

    const remoteUserApisContent = await webdav.downloadFile(remoteUserApisPath)
    if (remoteUserApisContent) {
      const remoteApisData = JSON.parse(remoteUserApisContent)
      await overwriteUserApis(remoteApisData.data)
    } else {
      toast('云端未找到自定义音源文件，跳过音源同步')
    }

    toast('下载同步完成！')
  } catch (error: any) {
    webDAVLog.error(`[Manual Download] Failed: ${error.stack ?? error.message}`)
    toast(`下载失败: ${error.message}`, 'long')
  } finally {
    isSyncing = false
  }
}

export async function manualUploadLists() {
  if (isSyncing) {
    toast('正在同步中，请稍后...')
    return
  }
  if (!settingState.setting['sync.webdav.enable'] || !settingState.setting['sync.webdav.url']) {
    toast('请先启用并配置 WebDAV 同步')
    return
  }

  const confirm = await confirmDialog({
    title: '确认上传歌单',
    message: '这将使用本地的“所有歌单”完全覆盖云端的数据，此操作不可逆，确定要继续吗？',
    confirmButtonText: '上传',
  })
  if (!confirm) return

  isSyncing = true
  toast('开始上传歌单...')
  try {
    const remoteListsPath = getRemoteListsFilePath()
    const { lists } = await getAllDataForSync()
    await uploadLists(remoteListsPath, lists)
    await clearOperationQueue()
    toast('歌单上传成功！')
  } catch (error: any) {
    webDAVLog.error(`[Manual Upload Lists] Failed: ${error.stack ?? error.message}`)
    toast(`上传失败: ${error.message}`, 'long')
  } finally {
    isSyncing = false
  }
}

export async function manualDownloadLists() {
  if (isSyncing) {
    toast('正在同步中，请稍后...')
    return
  }
  if (!settingState.setting['sync.webdav.enable'] || !settingState.setting['sync.webdav.url']) {
    toast('请先启用并配置 WebDAV 同步')
    return
  }

  const confirm = await confirmDialog({
    title: '确认下载歌单',
    message: '这将使用云端的“所有歌单”完全覆盖本地的数据，此操作不可逆，确定要继续吗？',
    confirmButtonText: '下载',
  })
  if (!confirm) return

  isSyncing = true
  toast('开始下载歌单...')
  try {
    const remoteListsPath = getRemoteListsFilePath()
    const remoteListsContent = await webdav.downloadFile(remoteListsPath)
    if (remoteListsContent) {
      const remoteData = normalizeRemoteListsData(JSON.parse(remoteListsContent))
      await overwriteListFull(remoteData.data)
      await applySyncedExtraData(remoteData)
      await clearOperationQueue()
      updateSetting({ 'sync.webdav.lastSyncTimeLists': remoteData.lastModified })
      toast('歌单下载同步完成！')
    } else {
      toast('云端未找到歌单文件')
    }
  } catch (error: any) {
    webDAVLog.error(`[Manual Download Lists] Failed: ${error.stack ?? error.message}`)
    toast(`下载失败: ${error.message}`, 'long')
  } finally {
    isSyncing = false
  }
}

/**
 * 云端额外放一份「落雪格式」全量备份 `lx_datas_v2.lxmc`（电脑版落雪可直接导入）。
 *
 * 原有的分文件同步（lists / settings / play_stats / user_apis）保持不变 ——
 * 这份快照只是**额外**产物，方便用户在电脑版里「导入全部数据」。
 *
 * 编码与电脑版一致：`.lxmc` = gzip(JSON)，见其 `saveLxConfigFile`。
 * 少数网盘对二进制 PUT 不友好，失败时退化为明文 `lx_datas_v2.json`
 * （桌面版 readLxConfigFile 对 .json 走明文，两者都认）。
 *
 * 失败不影响同步结果，只记日志。
 */
async function uploadLxBackupSnapshot() {
  const path = settingState.setting['sync.webdav.path'] || '/LX_Music/'
  const cleanPath = '/' + path.replace(/^\/|\/$/g, '')
  try {
    const data = await buildLxBackupData()
    const json = JSON.stringify(data)
    await webdav.uploadBinaryFile(`${cleanPath}/lx_datas_v2.lxmc`, Buffer.from(pako.gzip(json)))
    webDAVLog.info('[Backup] 已上传落雪格式快照 lx_datas_v2.lxmc')
  } catch (error: any) {
    webDAVLog.warn(`[Backup] lxmc 快照上传失败，退化为明文 json: ${error?.message ?? error}`)
    try {
      const data = await buildLxBackupData()
      await webdav.uploadFile(`${cleanPath}/lx_datas_v2.json`, JSON.stringify(data))
      webDAVLog.info('[Backup] 已上传落雪格式快照 lx_datas_v2.json（明文兜底）')
    } catch (fallbackError: any) {
      webDAVLog.warn(`[Backup] 落雪格式快照上传失败: ${fallbackError?.message ?? fallbackError}`)
    }
  }
}

export async function triggerWebDAVSync(isManual = false) {
  if (isSyncing) {
    if (isManual) toast('正在同步中，请稍后...')
    return
  }
  if (!settingState.setting['sync.webdav.enable'] || !settingState.setting['sync.webdav.url']) {
    if (isManual) toast('请先启用并配置 WebDAV 同步')
    return
  }

  isSyncing = true
  if (isManual) toast('开始同步歌单...')

  const remoteListsPath = getRemoteListsFilePath()

  // 听歌统计与歌单互相独立：统计同步失败不应阻断歌单同步
  try {
    await syncPlayStats()
  } catch (error: any) {
    webDAVLog.warn(`[Stats Sync] 同步失败: ${error?.message ?? error}`)
  }

  try {
    const remoteListsContent = await webdav.downloadFile(remoteListsPath)

    if (remoteListsContent === null) {
      webDAVLog.info('[Sync] Remote lists not found. Uploading local state.')
      const { lists } = await getAllDataForSync()
      await uploadLists(remoteListsPath, lists)
      await clearOperationQueue()
      if (isManual) toast('歌单上传成功！')
    } else {
      const remoteData = normalizeRemoteListsData(JSON.parse(remoteListsContent))
      const remoteTimestamp = remoteData.lastModified
      const localTimestamp = settingState.setting['sync.webdav.lastSyncTimeLists'] ?? 0

      if (localTimestamp === 0) {
        webDAVLog.info('[Sync] First sync detected with existing remote data. Prompting user.')
        const userChoice = await confirmDialog({
          title: '首次同步确认',
          message: '云端已存在歌单数据。由于这是该设备上首次同步，请选择您的操作：\n\n“下载”：将使用云端数据覆盖本地（推荐用于恢复数据）。\n“上传”：将使用本地数据覆盖云端（请务必确认本地数据是您最终想要的版本）。',
          cancelButtonText: '下载云端并覆盖本地',
          confirmButtonText: '上传本地并覆盖云端',
        })

        if (userChoice === true) {
          webDAVLog.info('[Sync] User chose to upload local state during first sync.')
          const { lists: currentLocalLists } = await getAllDataForSync()
          await uploadLists(remoteListsPath, currentLocalLists)
          await clearOperationQueue()
          toast('本地歌单已上传覆盖云端！')
          return
        } else if (userChoice === false) {
          webDAVLog.info('[Sync] User chose to download remote state during first sync.')
          await overwriteListFull(remoteData.data)
          await applySyncedExtraData(remoteData)
          await clearOperationQueue()
          updateSetting({ 'sync.webdav.lastSyncTimeLists': remoteTimestamp })
          toast('已从云端同步歌单数据到本地！')
          return
        } else {
          webDAVLog.info('[Sync] First sync resolution cancelled.')
          if (isManual) toast('同步已取消')
          return
        }
      }

      const hasRemoteUpdate = remoteTimestamp > localTimestamp
      const localOpQueue = getOperationQueue()
      const hasLocalChanges = localOpQueue.length > 0 || listsChanged || await hasLocalExtraDataChanges(remoteData)

      if (hasRemoteUpdate) {
        webDAVLog.info('[Sync] Remote is newer. Starting merge process.')
        let mergedData = remoteData.data
        let conflictOccurred = false

        if (hasLocalChanges) {
          nextListsUploadExtraData = await getMergedExtraData(remoteData)
          webDAVLog.info(`[Sync] Applying ${localOpQueue.length} local operations onto remote data.`)
          try {
            for (const op of localOpQueue) {
              mergedData = await applyListOperation(mergedData, op)
            }
          } catch (error: any) {
            conflictOccurred = true
            webDAVLog.error('[Sync] A true conflict occurred during operation merge:', error.message)
          }
        }

        if (conflictOccurred) {
          nextListsUploadExtraData = null
          const userChoice = await confirmDialog({
            title: '同步冲突',
            message: '云端和本地的歌单修改无法自动合并。请选择要保留的版本：\n\n为防止意外，建议在操作前先备份当前歌单。',
            cancelButtonText: '云端覆盖本地',
            confirmButtonText: '本地覆盖云端',
          })
          if (userChoice === true) {
            webDAVLog.info('[Sync] Conflict resolved by user: Force pushing local state.')
            const { lists: currentLocalLists } = await getAllDataForSync()
            await uploadLists(remoteListsPath, currentLocalLists)
            await clearOperationQueue()
            toast('已强制使用本地歌单覆盖云端！')
          } else if (userChoice === false) {
            webDAVLog.info('[Sync] Conflict resolved by user: Force pulling remote state.')
            await overwriteListFull(remoteData.data)
            await applySyncedExtraData(remoteData)
            await clearOperationQueue()
            updateSetting({ 'sync.webdav.lastSyncTimeLists': remoteTimestamp })
            toast('已从云端同步歌单，本地更改已放弃！')
          } else {
            webDAVLog.info('[Sync] Conflict resolution cancelled by user.')
            toast('操作已取消')
          }
        } else {
          webDAVLog.info('[Sync] Merge successful or only remote changes detected.')
          await overwriteListFull(mergedData)
          if (hasLocalChanges) {
            await uploadLists(remoteListsPath, mergedData)
            await applyMergedExtraData(remoteData)
            if (isManual) toast('歌单合并同步成功！')
          } else {
            await applySyncedExtraData(remoteData)
            updateSetting({ 'sync.webdav.lastSyncTimeLists': remoteTimestamp })
            if (isManual) toast('歌单已从云端同步！')
          }
          await clearOperationQueue()
        }
      } else if (hasLocalChanges) {
        webDAVLog.info('[Sync] Local has unsynced changes. Uploading.')
        const { lists: currentLocalLists } = await getAllDataForSync()
        await uploadLists(remoteListsPath, currentLocalLists)
        await clearOperationQueue()
        if (isManual) toast('本地歌单已上传！')
      } else if (isManual) {
        webDAVLog.info('[Sync] Lists are up to date.')
        toast('歌单已是最新，无需同步')
      }
    }

    // 同步成功后再落一份「落雪格式」快照（电脑版可导入），失败不影响同步结论
    await uploadLxBackupSnapshot()
  } catch (error: any) {
    webDAVLog.error(`[Sync] Sync failed: ${error.stack ?? error.message}`)
    toast(`同步失败: ${error.message}`, 'long')
  } finally {
    isSyncing = false
  }
}
