import settingState from '@/store/setting/state'
import { state as userApiState } from '@/store/userApi'
import { setApiSource } from '@/core/apiSource'
import { updateSetting } from '@/core/common'
import { guardLog } from '@/utils/guardLog'
import { getCachedAudioSourceMatch, ensureAudioSourceMatchLoaded, rememberAudioSourceMatch } from '@/utils/data/audioSourceMatchCache'
import { waitAudioSourceReady } from './sourceSwitch'

/**
 * 自定义音源的「主源 / 备用源」等级 + 按歌曲命中。
 *
 * ## 用户要的规则（2026-11-19）
 *
 *   · 自定义源管理里排在前面的优先级高，第一个就是**主源**，后面的是备用源；
 *   · 平时所有歌都按**主源**播放；
 *   · 某首歌只有备用源放得出来（失败链自动换源、或手动换）→ **记住这首歌**用那个源；
 *     以后播这首直接切到它，一次到位；
 *   · 其它歌不受影响 —— 下一首若没有记录，仍然回主源。
 *
 * ## 主源存在哪
 *
 * `common.primaryAudioSource`（新增设置项）。
 *
 * 为什么不直接拿 `common.apiSource` 当主源：按歌曲命中时我们必须把 `common.apiSource`
 * 切到那首歌的备用源，如果主源也读 apiSource，主源就被一路带走了 —— 下一首没有
 * 「回主源」可回（用户实测过这种「换了备用源之后再也回不去」的困惑）。
 * 所以两者分开：
 *   - `common.apiSource`          = 当前这一次真正生效的脚本（会被自动切换改动）
 *   - `common.primaryAudioSource` = 用户认定的主源（只有手动选源时才会变）
 *
 * 兼容老数据：primary 为空 / 指向已卸载的源时，依次回退 apiSource → 列表第一项
 * （「列表第一个就是主源」正是这里的最后兜底）。
 */

const isUserApi = (id: string) => /^user_api/.test(id)

/** 已安装的自定义音源，顺序 = 自定义源管理里的显示顺序（用户可拖拽排序） */
export const getOrderedAudioSources = (): LX.UserApi.UserApiInfo[] =>
  userApiState.list.filter(api => isUserApi(api.id))

const audioSourceName = (id: string) => {
  if (!id) return '内置源'
  if (!isUserApi(id)) return `内置源（${id}）`
  return userApiState.list.find(api => api.id === id)?.name ?? id
}

/** 当前生效的音源脚本 id */
export const getCurrentAudioSourceId = (): string => settingState.setting['common.apiSource']

/**
 * 主源：平时播放使用的音源。
 *
 *   用户主动选了内置源（apiSource 不是 user_api）→ 返回 ''：这是明确的「不要用
 *                                      自定义脚本」的选择，不能被这里切回某个脚本；
 *   primary 设置有效 → 用它（老版本升级上来没有 primary 的那一批走下面两步）
 *   apiSource 仍安装 → 用它
 *   否则 → 列表第一项（「上面第一个就是主源」）
 */
export const getPrimaryAudioSourceId = (): string => {
  const installed = getOrderedAudioSources()
  const current = getCurrentAudioSourceId()
  if (!isUserApi(current)) return ''
  const stored = settingState.setting['common.primaryAudioSource']
  if (isUserApi(stored) && installed.some(api => api.id === stored)) return stored
  if (installed.some(api => api.id === current)) return current
  return installed[0]?.id ?? ''
}

export interface AudioSourceRankItem {
  id: string
  name: string
  /** 是否为主源 */
  isPrimary: boolean
  /** 备用序号：1 = 第一备用（主源为 0） */
  backupIndex: number
}

/**
 * 设置页展示用的等级表：主源置顶，其余按列表顺序编号为「备用 1/2/3…」。
 * 与实际尝试顺序一致（失败链按列表顺序挑下一个没试过的源，见 sourceSwitch）。
 */
export const getAudioSourceRankList = (): AudioSourceRankItem[] => {
  const list = getOrderedAudioSources()
  // 用户当前用内置源时 getPrimaryAudioSourceId() 是 ''（不自动切脚本）——
  // 展示上仍然把列表第一项标成主源，避免整个列表都是「备用 N」看起来像没主次。
  const primary = getPrimaryAudioSourceId() || (list[0]?.id ?? '')
  const ordered = [
    ...list.filter(api => api.id === primary),
    ...list.filter(api => api.id !== primary),
  ]
  let backup = 0
  return ordered.map((api) => {
    const isPrimary = api.id === primary
    if (!isPrimary) backup++
    return {
      id: api.id,
      name: api.name,
      isPrimary,
      backupIndex: isPrimary ? 0 : backup,
    }
  })
}

/**
 * 这首歌应该用哪个音源。
 *   ① 有「靠某个源救活过」的记录，且那个源还装着 → 用它；
 *   ② 否则用主源。
 * 没有安装任何自定义音源时返回 ''（调用方按内置源处理，不做切换）。
 */
export const resolveAudioSourceForMusic = (musicId?: string | null): string => {
  const installed = getOrderedAudioSources()
  if (!installed.length) return ''
  const primary = getPrimaryAudioSourceId()
  // 没有主源 = 用户主动选了内置源，别把他切回某个脚本
  if (!primary) return ''
  if (!musicId) return primary
  const remembered = getCachedAudioSourceMatch(musicId)
  if (remembered && installed.some(api => api.id === remembered.apiId)) return remembered.apiId
  return primary
}

/**
 * 真的出声之后调用：把「这首歌用当前生效音源播出来了」记下来。
 *
 * 用户 2026-11-19：「主源命中了也可以记住，应该不怎么占用缓存的，可以提升听歌质量和效率」。
 * 所以记录不再只覆盖「换源救活」，主源直接播成功也写一条 —— 每首歌最多一条，
 * 换来的信息是「这首歌确实能被哪个源取到链」，下一首/下次播放直接命中。
 *
 * 内置源（非 user_api）不写：这张表描述的是自定义脚本的能力，内置源没有 id 可比。
 */
export const rememberCurrentAudioSource = (
  musicId?: string | null,
  quality?: LX.Quality | null,
) => {
  if (!musicId) return
  const apiId = getCurrentAudioSourceId()
  if (!isUserApi(apiId)) return
  const api = getOrderedAudioSources().find(item => item.id === apiId)
  if (!api) return
  rememberAudioSourceMatch(musicId, apiId, api.name, quality ?? null)
}

/** 这首歌是否有「专用音源」记录（播放页/调试日志用） */
export const getMusicAudioSourceOverride = (musicId?: string | null): string => {
  if (!musicId) return ''
  const installed = getOrderedAudioSources()
  const remembered = getCachedAudioSourceMatch(musicId)
  if (!remembered) return ''
  if (!installed.some(api => api.id === remembered.apiId)) return ''
  return remembered.apiId
}

/**
 * 起播前把音源切到「这首歌该用的那个」。
 *
 * 只在**新歌起播**（setMusicUrl 的非 refresh 路径）调用：
 *   - 刷新地址 / 降音质 / 失败链换源这些重取动作不能触发自动切源，
 *     否则失败链刚切到备用源，下一次重取就被这里切回主源，永远换不成功。
 *
 * 切换超时不阻塞播放：拿不到就绪信号也继续用当前脚本取链（能播最重要）。
 */
export const ensureAudioSourceForMusic = async(
  musicId?: string | null,
  timeoutMs = 3000,
): Promise<void> => {
  if (!musicId) return
  // 换音源记录是异步从磁盘读的：冷启动后用户往往几秒内就点歌，不等预热完就查，
  // 永远查不到「这首歌上次用的备用源」——用户看到的正是「重启后缓存好像没生效」。
  await ensureAudioSourceMatchLoaded(800)
  const target = resolveAudioSourceForMusic(musicId)
  if (!target) return
  const current = getCurrentAudioSourceId()
  if (target === current) return
  // 自动切源前先把「主源」固化下来：老版本升级上来没有 primary 这个键，
  // 此时主源是「回退算出来的」；若不写回，第一次自动切到备用源后，
  // 回退逻辑会拿 apiSource（已经变成备用源）当主源 —— 主源就再也回不来了。
  const primary = getPrimaryAudioSourceId()
  if (primary && settingState.setting['common.primaryAudioSource'] !== primary) {
    updateSetting({ 'common.primaryAudioSource': primary })
  }
  const isBackToPrimary = target === primary
  guardLog(
    `按歌曲音源切换：${audioSourceName(current)} → ${audioSourceName(target)}` +
    `（${isBackToPrimary ? '回到主源' : '命中这首歌的备用源'}）`,
  )
  try {
    // keepPrimary：自动切源绝不改写「主源」，否则备用源用一次就变成主源了
    setApiSource(target, { keepPrimary: true })
  } catch (err: any) {
    guardLog(`按歌曲音源切换失败（setApiSource 抛错）：${err?.message ?? err}`)
    return
  }
  const ok = await waitAudioSourceReady(timeoutMs)
  if (!ok) guardLog(`按歌曲音源切换未就绪（${audioSourceName(target)}），继续用当前源尝试取链`)
}
