import { connectServer } from '@/plugins/sync'
import { updateSetting } from '@/core/common'
import { getSyncHost } from '@/plugins/sync/data'
import { triggerWebDAVSync, markPlayStatsChanged } from '@/core/sync/webdavSync.ts'

export default async(setting: LX.AppSetting) => {
  // 听歌统计落盘后触发一次「只上传统计」的增量同步。
  // 原来只听歌、不改歌单时统计永远传不上去（同步只在冷启动/歌单变化/手动时跑）。
  // 注册放这里而不是 webdavSync 模块顶层：本模块执行时 global.app_event 一定已就绪。
  global.app_event.on('playStatsUpdated', markPlayStatsChanged)
  if (setting['sync.webdav.url']) {
    void triggerWebDAVSync()
  }
  if (!setting['sync.enable']) return

  const host = await getSyncHost()
  // console.log(host)
  if (!host) {
    updateSetting({ 'sync.enable': false })
    return
  }
  // 冷启动自动连接：静默连接，不弹 "Sync connected" toast（手动/重连仍会弹）。
  void connectServer(host, undefined, { silent: true })
}
