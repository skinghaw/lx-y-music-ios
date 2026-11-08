import { getListMusics } from '@/core/list'
import listState from '@/store/list/state'
import { filterSensitiveSettingsForSync, getAllDataForSync } from './syncHelpers'

/**
 * 「落雪格式」全量备份文件。
 *
 * ## 为什么要做成电脑版的结构
 *
 * 电脑版落雪（lx-music-desktop）的「设置 → 备份 → 导入全部数据」只认
 * `allData` / `allData_v2` 两种 type（见其 `SettingBackup.vue`）：
 *
 *     { type: 'allData_v2', setting: {...}, playList: [ {id,name,list}, ... ] }
 *
 * 文件扩展名 `.lxmc` 只是 **gzip(JSON)**（`src/common/utils/nodejs.ts`
 * 的 saveLxConfigFile / readLxConfigFile）。而本 App 之前导出的是自己的
 * `allData_v3`，电脑版 switch 落到 default 分支 → 弹「不支持」，用户看到的就是
 * 「导出的文件电脑版导入没反应」。
 *
 * 所以这里统一产出 `allData_v2` 外壳：
 *   - `setting` / `playList` 给电脑版用；
 *   - `data` 挂本 App 的全量数据（播放历史 / 听歌统计 / 下载任务 / 自定义源），
 *     电脑版只会读它认识的三个键，多余字段自动忽略；本 App 导入时优先读它。
 *
 * 一份文件，两边都能吃。
 */

/** 与电脑版导出顺序一致：试听列表 → 我喜欢 → 用户歌单 */
const getAllListsForBackup = async() => {
  const lists: Array<Record<string, any>> = []
  lists.push({ ...listState.defaultList, list: await getListMusics(listState.defaultList.id) })
  lists.push({ ...listState.loveList, list: await getListMusics(listState.loveList.id) })
  for (const list of listState.userList) {
    lists.push({ ...list, list: await getListMusics(list.id) })
  }
  return lists
}

export interface LxBackupFile {
  type: 'allData_v2'
  setting: Partial<LX.AppSetting>
  playList: Array<Record<string, any>>
  /** 本 App 扩展字段：电脑版忽略，本 App 用它做全量恢复 */
  data?: LX.ConfigFile.AllDataV3['data']
}

export const buildLxBackupData = async(): Promise<LxBackupFile> => {
  const fullData = JSON.parse(JSON.stringify(await getAllDataForSync())) as LX.ConfigFile.AllDataV3['data']
  return {
    type: 'allData_v2',
    // 电脑版会把 setting 全量写进它自己的配置，敏感凭据（cookie / 密码）一律不外带
    setting: filterSensitiveSettingsForSync(fullData.settings ?? {}),
    playList: await getAllListsForBackup(),
    data: fullData,
  }
}
