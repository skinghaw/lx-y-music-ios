import { storageDataPrefix, storageDataPrefixOld, NAV_MENUS } from '@/config/constant'
import defaultSetting from '@/config/defaultSetting'
import { getData, removeData, saveData } from '@/plugins/storage'
import settingState from '@/store/setting/state'
import { exitApp, tipDialog } from '@/utils/tools'
import migrateSetting from './migrateSetting'
import { migrateMetaData, migrateListData } from './migrate'

const primitiveType = ['string', 'boolean', 'number']
const checkPrimitiveType = (val: any): boolean => val === null || primitiveType.includes(typeof val)

const arraysEqual = (a: any[], b: any[]): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

// ⚠️ 这个白名单决定「哪些键允许存数组/对象」。
// 漏加的后果不是报错，而是 `updateSetting` **静默丢弃**该键 —— 界面点了没反应、
// 重启也还是旧值。新增数组/对象型设置时必须同步加到这里。
// （2026-11-09 踩坑：player.failoverChain 漏加，导致「失败处理顺序」怎么点都调不动，
//   看起来像写死的逻辑。）
const DEEP_KEYS = ['common.navStatus', 'common.navOrder', 'common.sectionExpandedStatus', 'search.enabledSources', 'common.navFlatOrder', 'common.discoveryPlatformOrder', 'list.myListVisibility', 'player.toggleSourceOrder', 'player.toggleSourceDisabled', 'player.platformPriority', 'player.failoverChain']

const mergeSetting = (
  originSetting: LX.AppSetting,
  targetSetting?: Partial<LX.AppSetting> | null,
): {
  setting: LX.AppSetting
  updatedSettingKeys: Array<keyof LX.AppSetting>
  updatedSetting: Partial<LX.AppSetting>
} => {
  let originSettingCopy: LX.AppSetting = { ...originSetting }
  const updatedSettingKeys: Array<keyof LX.AppSetting> = []
  const updatedSetting: Partial<LX.AppSetting> = {}

  if (targetSetting) {
    const originSettingKeys = Object.keys(originSettingCopy)
    const targetSettingKeys = Object.keys(targetSetting)

    const processKey = (key: keyof LX.AppSetting) => {
      const targetValue: any = targetSetting[key]
      const isPrimitive = checkPrimitiveType(targetValue)
      let shouldSkip = false

      if (!isPrimitive && !DEEP_KEYS.includes(key as string)) {
        shouldSkip = true
      } else if (DEEP_KEYS.includes(key as string)) {
        if (Array.isArray(targetValue) && Array.isArray(originSettingCopy[key])) {
          if (arraysEqual(targetValue, originSettingCopy[key])) shouldSkip = true
        } else if (typeof targetValue === 'object' && typeof originSettingCopy[key] === 'object' && targetValue !== null && originSettingCopy[key] !== null) {
          if (JSON.stringify(targetValue) === JSON.stringify(originSettingCopy[key])) shouldSkip = true
        } else if (targetValue == originSettingCopy[key]) {
          shouldSkip = true
        }
      } else if (targetValue == originSettingCopy[key]) {
        shouldSkip = true
      }

      if (!shouldSkip) {
        updatedSettingKeys.push(key)
        updatedSetting[key] = targetValue
        originSettingCopy[key] = targetValue
      }
    }

    if (originSettingKeys.length > targetSettingKeys.length) {
      for (const key of targetSettingKeys as Array<keyof LX.AppSetting>) {
        processKey(key)
      }
    } else {
      for (const key of originSettingKeys as Array<keyof LX.AppSetting>) {
        if (targetSetting[key] !== undefined) {
          processKey(key)
        }
      }
    }
  }

  return {
    setting: originSettingCopy,
    updatedSettingKeys,
    updatedSetting,
  }
}
export const updateSetting = (setting?: Partial<LX.AppSetting> | null, isInit: boolean = false) => {
  let originSetting: LX.AppSetting
  if (isInit) {
    originSetting = { ...defaultSetting }
  } else originSetting = settingState.setting

  const result = mergeSetting(originSetting, setting)

  result.setting.version = defaultSetting.version

  return result
}

export const initSetting = async() => {
  let setting: Partial<LX.AppSetting> | null = await getData(storageDataPrefix.setting)

  // try migrate setting before v1
  if (!setting) {
    const config = await getData<{ setting?: any }>(storageDataPrefixOld.setting)
    if (config != null) {
      setting = migrateSetting(config)
      try {
        await migrateListData()
        await migrateMetaData()
      } catch (err: any) {
        void tipDialog({
          title: '数据迁移失败 (Failed to migrate data)',
          message: `请截图并在 GitHub 反馈。为了防止数据丢失，应用将停止运行。错误信息：\n${(err.stack ?? err.message) as string}`,
          btnText: 'Exit',
          bgClose: false,
        }).then(() => {
          exitApp()
        })
        throw err
      }
      await removeData(storageDataPrefixOld.setting)
    }
  }

  // 老键 player.autoPlayOnReturn（返回软件自动播放）**不再继承**到
  // player.startupAutoPlay（启动软件自动播放）。
  //
  // 2026-11-15 用户反馈「启动 App 会自动搜索播放音乐，但我并没有开这个功能」。
  // 原因就是这里的继承：老键在上游**从未接线**（只有设置项、没有任何消费方），
  // 用户当年开的只是「切回前台时继续播」的意愿，而继承到新键后语义变成
  // 「冷启动自动起播并取链」—— 等于凭空替用户打开了一个他没体验过、也不同意的新行为。
  // 正确做法：老键丢弃，新键一律从默认 false 开始，由用户自己去设置里开。
  if (setting && setting['player.startupAutoPlay'] === undefined) {
    setting['player.startupAutoPlay'] = false
  }
  // 一次性纠正已经踩过坑的存量用户：历史上被上面那段继承逻辑写成 true 的值，
  // 在这里重置回 false（写标记防重复）。用户真想要可以自己在设置里再打开。
  if (setting && setting['player.startupAutoPlay'] === true && setting['player.startupAutoPlay.legacyReset'] !== true) {
    setting['player.startupAutoPlay'] = false
  }
  if (setting) setting['player.startupAutoPlay.legacyReset'] = true

  const updatedSetting = updateSetting(setting, true)

  // 导航顺序迁移：以当前 NAV_MENUS 为权威来源，把后续新增的菜单项
  // 补进老用户持久化的 navOrder 与 navFlatOrder 末尾，
  // 避免侧边栏、自定义排序列表、播放页 PagerView 在任何模式下丢失新增项。
  const allMenuIds = NAV_MENUS.map(m => m.id)
  const patchOrder = (key: 'common.navOrder' | 'common.navFlatOrder') => {
    const order = updatedSetting.setting[key] as string[] | undefined
    if (!Array.isArray(order)) return
    const set = new Set(order)
    const missing = allMenuIds.filter(id => !set.has(id))
    if (!missing.length) return
    // 空数组保持为空，让运行时 getEffectiveFlatOrder 回退到 navOrder / NAV_MENUS，
    // 避免把从未自定义过扁平顺序的老用户的 flat 顺序强制覆盖成默认顺序。
    if (order.length === 0 && key === 'common.navFlatOrder') return
    updatedSetting.setting[key] = [...order, ...missing]
  }
  patchOrder('common.navOrder')
  patchOrder('common.navFlatOrder')

  // 另外把 navOrder 里存在、navFlatOrder 仍缺失的项再补一次（兼容旧逻辑）。
  const navOrder = updatedSetting.setting['common.navOrder'] as string[] | undefined
  const navFlatOrder = (updatedSetting.setting['common.navFlatOrder'] as string[] | undefined) ?? []
  if (Array.isArray(navOrder) && navOrder.length) {
    const flatSet = new Set(navFlatOrder)
    const missing = navOrder.filter(id => !flatSet.has(id) && NAV_MENUS.some(m => m.id === id))
    if (missing.length) {
      updatedSetting.setting['common.navFlatOrder'] = [...navFlatOrder, ...missing]
    }
  }

  // 搜索平台新增汽水（qs）：老用户持久化的 `search.enabledSources` 里没有这个键，
  // 而搜索页是用 `enabledSources[s]` 过滤的 —— 不补的话汽水永远不出现（用户 2026-11-15
  // 要求「搜索里能选汽水」）。只在键缺失时补 true，尊重用户后来手动关掉的选择。
  const enabledSources = updatedSetting.setting['search.enabledSources'] as Record<string, boolean> | undefined
  if (enabledSources && typeof enabledSources == 'object' && enabledSources.qs === undefined) {
    enabledSources.qs = true
  }

  void saveData(storageDataPrefix.setting, updatedSetting.setting)

  return updatedSetting
}
