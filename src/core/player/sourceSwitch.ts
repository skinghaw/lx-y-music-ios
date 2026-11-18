import settingState from '@/store/setting/state'
import { state as userApiState } from '@/store/userApi'
import { setApiSource } from '@/core/apiSource'
import { guardLog } from '@/utils/guardLog'
import { getCachedAudioSourceMatch } from '@/utils/data/audioSourceMatchCache'

/**
 * 切换**音源**（自定义音源脚本）。
 *
 * ## 这里的「音源」是什么
 *
 * 用户在「设置 → 基本设置 → 自定义源管理」里导入的脚本，id 形如 `user_api_xxx`
 * （澜音音源、墨澜聚合音源…）。同一时刻只有一个生效，由 `common.apiSource` 决定。
 *
 * 它和「平台」是两回事：
 *   - 平台（kw/kg/tx…）= 歌曲来自哪个音乐平台，换平台要**搜同名歌**
 *   - 音源（user_api_xxx）= 用哪个脚本去取某个平台的播放地址，换音源**不用搜歌**
 *
 * 所以「换音源」很便宜：把 `common.apiSource` 换成另一个脚本 → 等脚本初始化
 * → 用同一首歌重新取一次链。不需要跨平台搜索，也不需要写回歌单。
 *
 * ## 为什么要记录「已试过」
 *
 * 失败链可能会走好几轮（每轮看门狗到期再推进），不记录的话会在两个音源之间
 * 来回弹（A → B → A → B…），每次都白等一遍初始化。这里用模块级 Set 记录
 * 本次恢复过程中已经试过的脚本 id，歌一切换（`resetSourceSwitchState`）就清空。
 */

/** 本次恢复过程已试过的音源脚本 id */
const tried = new Set<string>()

/** 切歌 / 恢复结束时清空（controller 在歌 id 变化时调用） */
export const resetSourceSwitchState = () => {
  tried.clear()
}

const isUserApi = (id: string) => /^user_api/.test(id)

/** 全部已安装的自定义音源（含当前生效的那个） */
export const getInstalledAudioSources = () => userApiState.list.filter(api => isUserApi(api.id))

/** 当前生效的音源脚本 id */
export const getCurrentAudioSourceId = (): string => settingState.setting['common.apiSource']

/** 当前生效音源的名字（找不到时回退成 id，便于日志里认人） */
export const getCurrentAudioSourceName = (): string => {
  const id = getCurrentAudioSourceId()
  if (!isUserApi(id)) return id ? `内置源（${id}）` : '内置源'
  return userApiState.list.find(api => api.id === id)?.name ?? id
}

/** 还有没有「没试过」的其它音源可以换 */
export const hasOtherAudioSource = (musicId?: string): boolean => pickNextAudioSource(musicId) != null

/**
 * 下一个要尝试的音源。
 *
 * 顺序（用户 2026-11-18 要求「换音源匹配到歌曲也要保存」）：
 *   ① 这首歌**上次靠它成功过**的音源 —— 一次到位，不用盲试；
 *   ② 剩下的按「自定义源管理」里的安装顺序，挑第一个没试过的。
 *
 * 已经被试过的（`tried`）一律跳过；当前正在用的也跳过（换它没有意义）。
 * 记录的音源如果已经被卸载，会自动落到 ②。
 */
export const pickNextAudioSource = (musicId?: string): LX.UserApi.UserApiInfo | null => {
  const current = getCurrentAudioSourceId()
  const installed = getInstalledAudioSources()
  if (musicId) {
    const remembered = getCachedAudioSourceMatch(musicId)
    if (remembered && remembered.apiId !== current && !tried.has(remembered.apiId)) {
      const api = installed.find(item => item.id === remembered.apiId)
      if (api) return api
    }
  }
  return installed.find(api => api.id !== current && !tried.has(api.id)) ?? null
}

/**
 * 等音源脚本就绪。
 *
 * ⚠️ 必须在 `setApiSource()` **之后**再读 `global.lx.apiInitPromise[0]`：
 * `setApiSource` 内部会把那个 promise 换成一个新的 pending promise，
 * 提前读会拿到上一轮已经 resolve 的旧 promise，于是立刻返回 true —— 看起来
 * 「切换成功」，实际脚本还没加载完，紧接着的取链会直接报 'source init failed'。
 */
const waitAudioSourceReady = async(timeoutMs: number): Promise<boolean> => {
  const promise = global.lx.apiInitPromise[0]
  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(ok)
    }
    const timer = setTimeout(() => {
      guardLog(`音源初始化超时（${timeoutMs}ms），当作切换失败`)
      finish(false)
    }, timeoutMs)
    void promise.then(ok => { finish(ok) }).catch(() => { finish(false) })
  })
}

/**
 * 切到下一个音源脚本，并等它初始化完成。
 *
 * @returns ok=false 表示「没有可换的音源」或「新音源初始化失败/超时」，
 *          调用方应把这一步记为耗尽、继续走失败链的下一步。
 */
export const switchToNextAudioSource = async(
  musicId?: string,
  timeoutMs = 12000,
): Promise<{ ok: boolean, id?: string, name?: string, fromCache?: boolean }> => {
  const next = pickNextAudioSource(musicId)
  if (!next) {
    guardLog('没有其它可切换的自定义音源，跳过「切换音源」这一步')
    return { ok: false }
  }
  tried.add(next.id)
  const fromName = getCurrentAudioSourceName()
  // 是不是命中「这首歌上次靠它救活」的记录 —— 日志里要能区分，方便用户判断缓存有没有生效
  const fromCache = musicId ? getCachedAudioSourceMatch(musicId)?.apiId === next.id : false
  guardLog(`切换音源：${fromName} → ${next.name}${fromCache ? '（命中这首歌的换音源记录）' : ''}`)
  try {
    setApiSource(next.id)
  } catch (err: any) {
    guardLog(`切换音源失败（setApiSource 抛错）：${err?.message ?? err}`)
    return { ok: false, id: next.id, name: next.name }
  }
  const ok = await waitAudioSourceReady(timeoutMs)
  guardLog(ok ? `音源已切换并就绪：${next.name}` : `音源切换未成功：${next.name}`)
  return { ok, id: next.id, name: next.name, fromCache }
}

/**
 * 恢复成用户原本选的音源（如果没有切过就什么也不做）。
 *
 * 用在哪：切歌时如果这一首是靠「换音源」救回来的，下一首没必继续用它 ——
 * 用户的默认选择才应该是常态。不切回去的话，一次失败会让整个会议会话都跑在
 * 备用音源上，而用户完全不知道。
 */
export const restorePreferredAudioSource = (preferredId: string) => {
  if (!preferredId || !isUserApi(preferredId)) return
  if (getCurrentAudioSourceId() === preferredId) return
  guardLog(`恢复用户原本的音源：${preferredId}`)
  try {
    setApiSource(preferredId)
  } catch (err: any) {
    guardLog(`恢复音源失败：${err?.message ?? err}`)
  }
}
