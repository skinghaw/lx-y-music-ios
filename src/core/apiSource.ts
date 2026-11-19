// import { setUserApi as setUserApiAction } from '@renderer/utils/ipc'
import musicSdk from '@/utils/musicSdk'
// import apiSourceInfo from '@renderer/utils/musicSdk/api-source-info'
import { updateSetting } from './common'
import settingState from '@/store/setting/state'
import { destroyUserApi, setUserApi } from './userApi'
import apiSourceInfo from '@/utils/musicSdk/api-source-info'

export interface SetApiSourceOptions {
  /**
   * 不要把这次切换记成「主源」（默认 false = 记为主源）。
   *
   * 只有「用户手动选源」才应该改写主源。失败链自动换音源、按歌曲记录切源都属于
   * 「临时用一下备用源」：若它们也改主源，主源会被一路带走，下一首就没有可回的主源了
   * （见 core/player/audioSourcePriority.ts）。
   */
  keepPrimary?: boolean
}

export const setApiSource = (apiId: string, options: SetApiSourceOptions = {}) => {
  if (global.lx.apiInitPromise[1]) {
    global.lx.apiInitPromise[0] = new Promise((resolve) => {
      global.lx.apiInitPromise[1] = false
      global.lx.apiInitPromise[2] = (result: boolean) => {
        global.lx.apiInitPromise[1] = true
        resolve(result)
      }
    })
  }
  if (/^user_api/.test(apiId)) {
    setUserApi(apiId).catch((err) => {
      if (!global.lx.apiInitPromise[1]) global.lx.apiInitPromise[2](false)
      console.log(err)
      let api = apiSourceInfo.find((api) => !api.disabled)
      if (!api) return
      if (api.id != settingState.setting['common.apiSource']) setApiSource(api.id)
    })
  } else {
    global.lx.qualityList = musicSdk.supportQuality[apiId] ?? {}
    destroyUserApi()
    if (!global.lx.apiInitPromise[1]) global.lx.apiInitPromise[2](true)
    // apiSource.value = apiId
    // void setUserApiAction(apiId)
  }

  if (apiId != settingState.setting['common.apiSource']) {
    if (!options.keepPrimary) {
      updateSetting({ 'common.apiSource': apiId, 'common.primaryAudioSource': apiId })
    } else {
      updateSetting({ 'common.apiSource': apiId })
    }
    requestAnimationFrame(() => {
      global.state_event.apiSourceUpdated(apiId)
    })
  }
}
