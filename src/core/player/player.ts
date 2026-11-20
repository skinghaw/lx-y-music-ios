import BackgroundTimer from 'react-native-background-timer'
import { isInitialized, initial as playerInitial, isEmpty, setPause, setPlay, setResource, setStop, initTrackInfo, getPosition } from '@/plugins/player'
import {
  setIsPlay,
  setStatusText,
} from '@/core/player/playStatus'
import { setProgress as updatePlayProgress } from '@/core/player/progress'
import playerState from '@/store/player/state'
import settingState from '@/store/setting/state'
import {
  getList,
  setPlayMusicInfo,
  setMusicInfo,
  setPlayListId,
} from '@/core/player/playInfo'
import {
  clearPlayedList,
  addPlayedList,
  removePlayedList,
} from '@/core/player/playedList'
import {
  clearTempPlayeList,
  removeTempPlayList,
} from '@/core/player/tempPlayList'
import { getMusicUrlInfo, getPicPath, getLyricInfo } from '@/core/music'
import { requestMsg } from '@/utils/message'
import { getRandom } from '@/utils/common'
import { checkIgnoringBatteryOptimization, checkNotificationPermission, debounceBackgroundTimer } from '@/utils/tools'
import { LIST_IDS } from '@/config/constant'
import { clearForcePlatformSwitch, isForcePlatformSwitch } from '@/core/music/platformSwitch'
import { writeBackPlatformMatch } from '@/core/music/platformMatchWriteBack'
import { ensurePlatformMatchLoaded, getCachedPlatformMatch } from '@/utils/data/platformMatchCache'
import { addListMusics, removeListMusics } from '@/core/list'
import { addDislikeInfo } from '@/core/dislikeList'
import { getUnifiedPlaybackState } from '@/plugins/player/engine'
import { markTimeoutExitInteraction } from './timeoutExit'
import { filterList } from './utils'
import { getQualityOverride, setQualityOverride } from './qualityOverride'
import { ensureAudioSourceForMusic } from './audioSourcePriority'
import { resetPlayFailureGuard } from './autoSkipGuard'
import { markUserPaused } from './playIntent'
import { learnPlayedQuality } from './qualityLearn'
import { guardLog } from '@/utils/guardLog'
import { maybeEnforceAudioCacheLimit } from '@/core/player/audioCacheLimit'
import { clearUrlHandoff } from '@/core/player/urlHandoff'
import playerActions from '@/store/player/action'

// import { checkMusicFileAvailable } from '@renderer/utils/music'

const createDelayNextTimeout = (delay: number) => {
  let timeout: number | null
  const clearDelayNextTimeout = () => {
    // console.log(this.timeout)
    if (timeout) {
      BackgroundTimer.clearTimeout(timeout)
      timeout = null
    }
  }

  const addDelayNextTimeout = () => {
    clearDelayNextTimeout()
    timeout = BackgroundTimer.setTimeout(() => {
      timeout = null
      if (global.lx.isPlayedStop) return
      void playNext(true)
    }, delay)
  }

  return {
    clearDelayNextTimeout,
    addDelayNextTimeout,
  }
}
// 取链彻底失败后的兜底跳歌延时。旧值 5000 太长（用户要的是「播不了赶紧下一首」），
// 但也不能为 0：留一点时间让状态条刷新、避免连续失败的歌一瞬间连跳。
// 取链失败不再直接跳歌（交给 controller 的失败链），只保留清理入口
const { clearDelayNextTimeout } = createDelayNextTimeout(1500)
// 起播序号：连点不同歌曲时只让最后一次真正下发到引擎（见 handlePlay 的说明）
let playRequestSeq = 0
const { addDelayNextTimeout: addLoadTimeout, clearDelayNextTimeout: clearLoadTimeout } = createDelayNextTimeout(100000)

const createGettingUrlId = (musicInfo: LX.Music.MusicInfo | LX.Download.ListItem) => {
  const tInfo = 'progress' in musicInfo ? musicInfo.metadata.musicInfo.meta.toggleMusicInfo : musicInfo.meta.toggleMusicInfo
  return `${musicInfo.id}_${tInfo?.id ?? ''}`
}

// —— 换源闸门（gettingUrlId）的时间上界 ——
// 见 isGettingUrlIdGateActive 的注释：闸门曾能永久残留，把 controller 的引擎事件投递
// 永久掐断（卡片冻结 / 自动下一首停摆，重启 App 才恢复）。
let gettingUrlIdSetAt = 0
let loggedStaleGateValue: string | null = null
const GETTING_URL_ID_GATE_MAX_MS = 20000

/**
 * 「换源闸门」此刻是否仍然有效（controller.ts 用它决定要不要丢弃 trackPlayer 引擎事件）。
 *
 * 背景（2026-10-06 用户实测：卡片失效时在 App 内暂停→播放也无效）：
 * `global.lx.gettingUrlId` 非空时 controller 会丢弃**所有** trackPlayer 事件，而它只在
 * setMusicUrl 的 finally 里清，旧实现还要求 musicInfo 与当前播放信息**引用相等** ——
 * 只要那次 URL 请求没走到 finally（请求不 settle），或加载期间播放信息被「同 id 的新对象」
 * 换代，它就会永久非空：引擎事件永久被丢 —— 不发布 nowPlaying（控制中心 / 灵动岛卡片冻结
 * 在旧态、按钮方向反、进度条停走）、不派发 trackChanged / ended（自动下一首等联动一并停摆）；
 * 而音频照播、App 内进度照走（那条链路走原生 4Hz 位置事件与 1s 慢校准，不经过本闸门）。
 * 直观表现就是「有声音但卡片失效、重启 App 才恢复」。
 * 所以闸门必须有时间上界：超过 GETTING_URL_ID_GATE_MAX_MS 仍未被清就放行事件 ——
 * 继续丢事件比卡片永久失效更糟；迟到的 URL 结果仍会被 diffCurrentMusicInfo 拦下。
 */
export const isGettingUrlIdGateActive = () => {
  if (!global.lx.gettingUrlId) return false
  if (gettingUrlIdSetAt <= 0) return true
  const ageMs = Date.now() - gettingUrlIdSetAt
  if (ageMs < GETTING_URL_ID_GATE_MAX_MS) return true
  if (loggedStaleGateValue !== global.lx.gettingUrlId) {
    loggedStaleGateValue = global.lx.gettingUrlId
    // Release 的 JS console 会进系统日志：这一行是真机判断「闸门卡死」的直接证据
    // 这条**不走 guardLog**：它是「闸门异常残留导致引擎事件被丢弃」的唯一真机证据，
    // 每个进程最多打一次（下面用 loggedStaleGateValue 去重），必须无条件进系统日志，
    // 否则用户报「卡片冻结」时没有任何可归因的痕迹（契约 sim-engine-event-gate 也依赖它）。
    console.log(`###LXPlayerGuard### gettingUrl 闸门超时放行（已 ${ageMs}ms，值=${global.lx.gettingUrlId}）`)
  }
  return false
}

interface PlayUrlInfo {
  url: string
  quality: LX.Quality | null
}
const currentStreamInfo = {
  musicId: null as string | null,
  url: '',
  quality: null as LX.Quality | null,
}
/**
 * 检查音乐信息是否已更改
 */
const diffCurrentMusicInfo = (curMusicInfo: LX.Music.MusicInfo | LX.Download.ListItem): boolean => {
  // return curMusicInfo !== playerState.playMusicInfo.musicInfo || playerState.isPlay
  return createGettingUrlId(curMusicInfo) != global.lx.gettingUrlId || curMusicInfo.id != playerState.playMusicInfo.musicInfo?.id || playerState.isPlay
}

/**
 * 这次取链的结果是否已经过期（别的歌开始了 / 已被新一轮取链顶掉）。
 *
 * 与 diffCurrentMusicInfo 的关键区别：**不看 `playerState.isPlay`**。
 * 后者把「正在播放」也算成「已更改」，导致「播放中刷新同一个 URL」拿到的结果
 * 会在 then 里被当成过期直接丢掉 —— 具体表现就是用户点播放页的音质徽标切档、
 * 或在播放中点换源，地址其实取回来了却什么也没发生（状态条卡在「歌曲链接获取中」）；
 * 自动换平台的写回（onToggleSource → writeBackPlatformMatch）也因此永远不触发，
 * 于是每次重播都要重新换一次源。
 */
const isStaleMusicLoad = (musicInfo: LX.Music.MusicInfo | LX.Download.ListItem): boolean =>
  createGettingUrlId(musicInfo) != global.lx.gettingUrlId ||
  musicInfo.id != playerState.playMusicInfo.musicInfo?.id

// —— 取链硬上界 ——
// 症状（2026-11-09 用户实测）：歌单里个别歌曲一直显示「缓冲中」，播放失败策略完全
// 不生效，手动换源后立刻正常，日志里过很久才出现 ERROR。
//
// 原因：取播放地址这条链没有任何总时长约束。它内部会做「音质逐级降级 → 换源搜索
// （findMusic 12s 上限）→ 逐个平台试（每个平台 15s HTTP 超时）」，最坏情况要好几分钟；
// 而这段时间里既没有 error 事件、也没有任何状态推进 —— UI 就停在「缓冲中」，
// 失败策略（只在 error 回调里执行）根本没机会跑。用户手动换源之所以能救回来，
// 是因为那条路径绕过了整条自动链。
//
// 所以给整条链加一个硬上界：到点就按失败处理（reject），让 controller 的
// 「降音质 / 换源 / 跳下一首」兜底立即接管。默认 30s 可在设置里调。
const PLAY_URL_TIMEOUT_DEFAULT_SEC = 12
const PLAY_URL_TIMEOUT_MIN_SEC = 8
const getPlayUrlTimeoutMs = () => {
  const sec = Number(settingState.setting['player.playUrlTimeout'])
  const safeSec = Number.isFinite(sec) && sec > 0 ? sec : PLAY_URL_TIMEOUT_DEFAULT_SEC
  return Math.max(PLAY_URL_TIMEOUT_MIN_SEC, safeSec) * 1000
}

const withPlayUrlDeadline = async<T>(promise: Promise<T>, musicInfo: LX.Music.MusicInfo | LX.Download.ListItem, overrideMs?: number): Promise<T> => {
  const timeoutMs = overrideMs ?? getPlayUrlTimeoutMs()
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      // Release 的 console 会进系统日志：真机判断「取链卡死」的直接证据
      guardLog(`取播放地址超时（${timeoutMs}ms），交给失败策略：${musicInfo.id}`)
      reject(new Error(global.i18n.t('player__get_url_timeout')))
    }, timeoutMs)
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}

let cancelDelayRetry: (() => void) | null = null
const delayRetry = async(musicInfo: LX.Music.MusicInfo | LX.Download.ListItem, isRefresh = false, quality?: LX.Quality): Promise<PlayUrlInfo | null> => {
  // if (cancelDelayRetry) cancelDelayRetry()
  return new Promise<PlayUrlInfo | null>((resolve, reject) => {
    // 限流重试的等待：2~6s 在移动端体感就是「点了没反应、然后突然开始」。
    // 缩到 1~3s，配合最多一次重试，最坏也只多等 3 秒。
    const time = getRandom(1, 3)
    setStatusText(global.i18n.t('player__getting_url_delay_retry', { time }))
    // ⚠️ BackgroundTimer：被平台限流时这个延时重试经常发生在锁屏 / 切后台之后，
    // 普通 setTimeout 会被 iOS 冻结 —— 重试永远不执行，这首歌（以及同平台的其它歌）
    // 就一直卡在「缓冲中」，直到用户回到前台。延时很短（2~6s），不会长期占后台断言。
    const tiemout = BackgroundTimer.setTimeout(() => {
      // isRetryed=true：这是最后一次机会，再被限流就交给失败链（换平台），不能继续等
      getMusicPlayUrl(musicInfo, isRefresh, true, quality).then((result) => {
        cancelDelayRetry = null
        resolve(result)
      }).catch(async(err: any) => {
        cancelDelayRetry = null
        reject(err)
      })
    }, time * 1000)
    cancelDelayRetry = () => {
      BackgroundTimer.clearTimeout(tiemout)
      cancelDelayRetry = null
      resolve(null)
    }
  })
}
const getMusicPlayUrl = async(musicInfo: LX.Music.MusicInfo | LX.Download.ListItem, isRefresh = false, isRetryed = false, quality?: LX.Quality): Promise<PlayUrlInfo | null> => {
  // this.musicInfo.url = await getMusicPlayUrl(targetSong, type)
  setStatusText(global.i18n.t('player__getting_url'))
  addLoadTimeout()
  // 冷启动后用户往往几秒内就点歌，而换平台缓存是异步从磁盘读的：
  // 不等预热完就判断「有没有换过平台」，会得到「没有」→ 又去跨平台搜一遍。
  // 用户实测「只有 App 内那一次缓存有效，重启后一样慢」就是这个竞态。
  await ensurePlatformMatchLoaded()

  // const type = getPlayType(settingState.setting['player.isPlayHighQuality'], musicInfo)
  // 本次取链是否被失败链要求「必须换到别的平台」（换音源不会打这个标记）
  const forceToggle = isForcePlatformSwitch(musicInfo.id)
  // ⚠️ 取链层的「自动换平台」只在**换平台这一步**开启。
  //
  // 之前是「链里只要有换平台步骤就开启」，结果是：换音源那一步刚把脚本切好、
  // 重新取链，取链层发现这个平台还是不出地址，就自己去搜别的平台了 ——
  // 用户排在前面的「切换音源」被绕过，看起来像「换音源根本没生效」。
  // 只有明确走到 switchPlatform 时（controller 会打标记）才允许跨平台搜索，
  // 其余情况（首次取链 / 降音质 / 刷新地址 / 换音源）都留在同一首歌、同一个平台。
  const allowToggleSource = forceToggle
  // 本次取链实际换到的平台（由 onToggleSource 回调给出）。取链成功后会写回歌单，
  // 下次播放就不必再从失败的平台重来一遍。
  let toggledTarget: LX.Music.MusicInfoOnline | null = null

  // 强制换平台：兜底链要求「换平台」时，不能再用已记录的 toggleMusicInfo
  // （那条路 allowToggleSource=false，会拿回同一个放不出声的地址）。
  // 见 core/music/platformSwitch.ts 的说明。（标记在上方已读取，见 forceToggle）
  const baseInfo = 'progress' in musicInfo ? musicInfo.metadata.musicInfo : musicInfo
  // 换平台结果有两个来源：
  //   ① 这条歌单记录自己的 meta.toggleMusicInfo（落雪原生「手动换源」写的就是它）；
  //   ② 全局换平台匹配缓存表（跨歌单 / 跨入口命中，见 utils/data/platformMatchCache）。
  // 缓存优先：它是「最近一次成功的换平台结果」；meta 可能是很久以前写的，那个平台
  // 现在也放不出来了 —— 那时失败链会强制再换一次并覆盖缓存。
  const cachedToggle = forceToggle ? null : getCachedPlatformMatch(baseInfo.id, baseInfo.source)
  if (cachedToggle) {
    guardLog(`换平台缓存命中：${baseInfo.id} → ${cachedToggle.source}/${cachedToggle.id}`)
  }
  const toggleMusicInfo = forceToggle
    ? null
    : (cachedToggle ?? baseInfo.meta.toggleMusicInfo ?? null)
  const effectiveRefresh = isRefresh || forceToggle

  // 单曲音质覆盖（播放页点音质徽标切换）优先于全局设置：否则下一次刷新 URL
  // （看门狗重取 / 换源 / 降级重试）会被全局值覆盖回去，用户刚选的音质白选。
  // 显式传入的 quality（降级重试）优先级最高，不能被覆盖。
  const effectiveQuality = quality ?? getQualityOverride(musicInfo.id) ?? undefined

  const requestUrl = (toggleMusicInfo ? getMusicUrlInfo({
    musicInfo: toggleMusicInfo,
    isRefresh: effectiveRefresh,
    quality: effectiveQuality,
    allowToggleSource: false,
  }) : Promise.reject(new Error('not found'))).catch(async() => {
    return getMusicUrlInfo({
      musicInfo,
      isRefresh: effectiveRefresh,
      quality: effectiveQuality,
      allowToggleSource,
      onToggleSource(_mInfo) {
        if (isStaleMusicLoad(musicInfo)) return
        if (_mInfo) toggledTarget = _mInfo
        setStatusText(global.i18n.t('toggle_source_try'))
      },
    })
  }).then(url => {
    if (global.lx.isPlayedStop || isStaleMusicLoad(musicInfo)) return null

    if (toggledTarget) {
      const origin = 'progress' in musicInfo ? musicInfo.metadata.musicInfo : musicInfo
      void writeBackPlatformMatch(origin as LX.Music.MusicInfo, toggledTarget)
    }
    return url
  }).catch(async err => {
    // console.log('err', err.message)
    if (global.lx.isPlayedStop ||
      isStaleMusicLoad(musicInfo) ||
      err.message == requestMsg.cancelRequest) return null

    if (err.message == requestMsg.tooManyRequests) {
      // ⚠️ 限流重试必须有上界（2026-11-11 用户实测「闪退后整个歌单都卡在缓冲」）。
      // 旧实现不管是不是重试过，一律 delayRetry → 平台把请求打回 429 时
      // 就变成「等 2~6 秒 → 再请求 → 又被限流 → 再等」的**无限循环**：
      // 界面永远停在缓冲中，失败链的换源/换平台一步都轮不到；
      // 同一平台的歌全都会这样（换个歌单/换平台就正常）。只允许重试一次。
      if (!isRetryed) return delayRetry(musicInfo, isRefresh, quality)
      throw err
    }

    // 超时直接上抛，不再「再试一次整条链」：那等于把 30s 翻倍，用户看到的就是
    // 「一直在缓冲」。重试交给 controller 的策略机（降音质 / 换源 / 跳歌）。
    if (err.message === global.i18n.t('player__get_url_timeout')) throw err

    if (!isRetryed) return getMusicPlayUrl(musicInfo, isRefresh, true, quality)

    throw err
  })

  // 换源给更长的硬上界：要在别的平台里搜索（12s 上界）+ 逐个平台取链，
  // 用 20s 会把一次本来能成功的换源掐断（上游这个位置是 100s 的 loadTimeout）。
  return withPlayUrlDeadline(requestUrl, musicInfo, forceToggle ? 45000 : undefined).finally(() => {
    // 一次性标记：本次取链结束后无论成败都清掉，避免误伤下一次正常取链
    if (forceToggle) clearForcePlatformSwitch()
  })
}

// 启动恢复的一次性 seek 时间：handleRestorePlay 写入、setMusicUrl 消费后即清。
// 旧实现非刷新路径直接取 playerState.progress.nowPlayTime —— 切歌时该值是旧歌的
// 残留位置（handleStop 归零走异步 stop 事件，与 debounce 后的 URL 加载竞态），
// 捕获到旧值就把新歌 seek 到旧位置 = 「切歌不从头上播放」（真机有概率复现）。
//
// ⚠️ 必须带「是哪首歌」的身份：这个值是全局单例，而启动恢复只是**预置**了恢复位置
// （handleRestorePlay 不真正起播），要等被恢复那首歌的 URL 加载时才消费。若用户启动后
// 直接点另一首歌（用户实锤：听一半退出 → 重开 App → 点别的歌），那次 setMusicUrl 会把这个
// 全局值当成自己的起点，把新歌 seek 到上一首的位置 = 「新歌从旧歌进度开始播放」。
// 所以按 createGettingUrlId()（id + 切源 id）绑定：只有同一首歌才吃这个恢复位置，
// 其它歌一律从 0 开始（该全局值也会在这次加载完成时被清掉，不跨歌残留）。
let pendingRestoreSeek: { key: string, time: number } | null = null
export const isPendingRestorePlay = (musicInfo: LX.Music.MusicInfo | LX.Download.ListItem | null | undefined) =>
  musicInfo != null && pendingRestoreSeek != null && pendingRestoreSeek.key === createGettingUrlId(musicInfo)
/**
 * 取播放地址并起播。
 * @param force 强制重取：跳过「闸门压着这首歌就先别动」的早退判断。
 *   加载看门狗 / 手动切音质 / 手动换源必须用它 —— 否则一次没 settle 的请求会把
 *   这首歌永久锁在「不能重新取 URL」的状态，看门狗每 20s 的重试全被自己挡掉。
 */
export const setMusicUrl = (musicInfo: LX.Music.MusicInfo | LX.Download.ListItem, isRefresh?: boolean, quality?: LX.Quality, force = false) => {
  // addLoadTimeout()
  // 同一首歌：闸门正压着这首歌（URL 请求可能挂起）时只有**超时**才放行重试 ——
  // 否则这首歌会被永久锁在「不能重新取 URL」的状态（loading 看门狗的 refresh 也会被挡掉）；
  // 其余情况维持旧语义（无事可做直接早退，不会凭空重新起播）。
  if (!force && !diffCurrentMusicInfo(musicInfo)) {
    const gateValue = global.lx.gettingUrlId
    const gateHoldsThisSong = gateValue != '' && gateValue == createGettingUrlId(musicInfo)
    if (!gateHoldsThisSong || isGettingUrlIdGateActive()) return
  }
  if (force) {
    // 强制路径要显式放开闸门：否则后续 controller 仍在丢弃引擎事件
    // （卡片冻结 / 自动下一首停摆都源于此），本次加载也不会被 finally 正确清理。
    global.lx.gettingUrlId = ''
    gettingUrlIdSetAt = 0
    loggedStaleGateValue = null
  }
  if (cancelDelayRetry) cancelDelayRetry()
  global.lx.gettingUrlId = createGettingUrlId(musicInfo)
  gettingUrlIdSetAt = Date.now()
  loggedStaleGateValue = null
  // 新的一次取链 = 用户/自动流程要这首歌出声，解除「用户主动暂停」标记
  markUserPaused(false)
  // 通知 controller「开始取地址」：取链阶段单独计时（平台没资源时这一段会一直挂着，
  // 不产生任何引擎事件，只能靠这条独立的看门狗兜底）。
  ;(global.lx as any).onPlayerLoadStart?.(musicInfo.id)
  // 非 refresh = 新歌：只有「启动恢复的那首歌」携带显式恢复时间，其余一律从 0 开始
  const restoreSeek = pendingRestoreSeek
  const isRestoredMusic = !isRefresh && restoreSeek != null && restoreSeek.key === createGettingUrlId(musicInfo)
  const currentTimePromise = isRefresh
    ? getPosition().catch(() => playerState.progress.nowPlayTime)
    : Promise.resolve(isRestoredMusic ? restoreSeek.time : 0)
  if (isRestoredMusic && restoreSeek.time > 0) {
    updatePlayProgress(restoreSeek.time, playerState.progress.maxPlayTime)
    global.app_event.seekLyric(restoreSeek.time)
  }
  /**
   * 新歌起播前先把音源切到「这首歌该用的那个」。
   *
   *   · 有「靠某个备用源救活过」的记录 → 直接切到它（一次到位，不用再走一轮失败链）；
   *   · 没有记录 → 回主源（上一首若用过备用源，这里切回来，其他歌不受影响）。
   *
   * **只在非 refresh 路径做**：刷新地址 / 降音质 / 失败链换源都是「同一首歌的重取」，
   * 这里再动音源就会把失败链刚切好的备用源立刻切回主源，换音源永远不生效。
   * 详见 core/player/audioSourcePriority.ts。
   */
  const audioSourceReady = isRefresh ? Promise.resolve() : ensureAudioSourceForMusic(musicInfo.id)
  void audioSourceReady.then(async() => await getMusicPlayUrl(musicInfo, isRefresh, false, quality)).then(async(result) => {
    if (!result) return
    const currentTime = await currentTimePromise
    // 一次性消费：无论这次加载的是不是被恢复的那首歌，都清掉这个全局值
    pendingRestoreSeek = null
    if (currentTime > 0) {
      updatePlayProgress(currentTime, playerState.progress.maxPlayTime)
      global.app_event.seekLyric(currentTime)
    }
    currentStreamInfo.musicId = musicInfo.id
    currentStreamInfo.url = result.url
    currentStreamInfo.quality = result.quality
    // 地址已经交付给引擎：**立刻**放开换源闸门，不要等 finally。
    // 闸门开着的时候 controller 会丢弃所有 trackPlayer 事件 —— 包括引擎紧接着发出的
    // loading / buffering / playing / error。用户实测的「URL 拿到了但一直缓冲、
    // 换源与兜底全都不触发」就是因为：地址已拿到、音频放不出来，但闸门还压着，
    // controller 收不到任何事件，起播看门狗自然起不来。
    if (musicInfo.id == playerState.playMusicInfo.musicInfo?.id) {
      global.lx.gettingUrlId = ''
      gettingUrlIdSetAt = 0
      loggedStaleGateValue = null
    }
    setResource(musicInfo, result.url, currentTime, result.quality)
    // 「播过就知道」：把实际取到的音质档位写回歌单里的这一首。
    // 本地导入的歌单没有 meta._qualitys（列表里也就没有音质标），
    // 播放过一次之后这首就有档位信息了，音质标与后续取链都更准。
    void learnPlayedQuality(
      'progress' in musicInfo ? musicInfo.metadata.musicInfo : musicInfo,
      result.quality,
      playerState.playMusicInfo.listId,
    )
  }).catch((err: any) => {
    setStatusText(err.message as string)
    global.app_event.error()
    // ⚠️ 不要在这里直接 addDelayNextTimeout 跳歌：
    // 那等于「取链失败 → 立刻下一首」，用户在上面的失败处理顺序里排的
    // 「刷新播放地址 / 换平台」永远不会被执行（旧实现就是这样）。
    // 交给 controller 的策略链统一处理；延后一拍是因为本函数的 finally 还要清闸门，
    // 同步通知会让下一次 setMusicUrl 刚设好的闸门被这里的 finally 清掉。
    setTimeout(() => {
      ;(global.lx as any).onPlayerLoadFailed?.(musicInfo.id)
    }, 0)
  }).finally(() => {
    // 用「歌曲 id」比较而不是对象引用：加载期间播放信息可能被同 id 的新对象换代
    // （列表更新 / 切源等），引用比较会失败 → gettingUrlId 永久残留 → controller 的
    // 闸门永久丢弃引擎事件（卡片冻结、自动下一首停摆，只有重启 App 才恢复）。
    // 详见 isGettingUrlIdGateActive 的注释。
    const currentId = playerState.playMusicInfo.musicInfo?.id
    if (currentId != null && musicInfo.id == currentId) {
      global.lx.gettingUrlId = ''
      gettingUrlIdSetAt = 0
      loggedStaleGateValue = null
      clearLoadTimeout()
    }
  })
}

// 恢复上次播放的状态
const handleRestorePlay = async(restorePlayInfo: LX.Player.SavedPlayInfo) => {
  const musicInfo = playerState.playMusicInfo.musicInfo
  if (!musicInfo) return

  // Avoid seeking the 2-second placeholder track during startup restore.
  const restoreTime = settingState.setting['player.isSavePlayTime'] ? restorePlayInfo.time : 0
  // 交给随后这首歌的 setMusicUrl 精确 seek（一次性、且按 id 绑定，别的歌不会被误 seek）
  pendingRestoreSeek = restoreTime > 0 ? { key: createGettingUrlId(musicInfo), time: restoreTime } : null
  updatePlayProgress(restoreTime, restorePlayInfo.maxTime)
  global.app_event.seekLyric(restoreTime)

  const playMusicInfo = playerState.playMusicInfo

  // 启动恢复只恢复「界面状态」（歌曲、进度、封面、歌词），**不碰播放引擎**。
  //
  // 原实现在这里把 2 秒静音占位轨装进引擎（initTrackInfo），而在 RNTP 里
  // `skip()` 之后 playWhenReady 默认是 true —— 占位轨会自己走起来，2 秒后发
  // `ended`，controller 把它当成「这首歌播完了」→ playNext(true) → 真的去取链
  // 播放下一首。表现就是「没开启动自动播放，打开 App 却自己搜歌放起来」，
  // 而且和开关无关（2026-11-16 用户反馈；上一版只加了开关判断，所以没修好）。
  //
  // 现在：开关关闭 → 引擎完全不动（也省掉一次引擎初始化，启动更快）；
  // 开关打开 → 由 playInfo 里的 play() 正常取链起播，占位轨不再参与。
  if (settingState.setting['player.startupAutoPlay'] === true) {
    void initTrackInfo(musicInfo, playerState.musicInfo)
  } else {
    guardLog('启动恢复：开关关闭，不装载引擎轨道（保持暂停态）')
    // 2026-11-20 用户反馈「划掉后台重开会继续播放（没开启动自动播放）」。
    // 根因：开关关闭时旧逻辑只不装载轨道，却没显式把「播放状态」钉成暂停 ——
    // 若引擎（RNTP）因 iOS 音频会话残留 / 其他路径已处于「播放中」，这里不纠正
    // 就会继续出声。显式置 false + 兜底暂停引擎，确保重开必为暂停态。
    setIsPlay(false)
    if (isInitialized()) void setPause().catch(() => {})
  }

  void getPicPath({ musicInfo, listId: playMusicInfo.listId }).then((url: string) => {
    if (
      musicInfo.id != playMusicInfo.musicInfo?.id ||
      playerState.musicInfo.pic == url ||
      playerState.loadErrorPicUrl == url
    ) return
    setMusicInfo({ pic: url })
    global.app_event.picUpdated()
  })

  void getLyricInfo({ musicInfo }).then((lyricInfo) => {
    if (musicInfo.id != playMusicInfo.musicInfo?.id) return
    setMusicInfo({
      lrc: lyricInfo.lyric,
      tlrc: lyricInfo.tlyric,
      lxlrc: lyricInfo.lxlyric,
      rlrc: lyricInfo.rlyric,
      rawlrc: lyricInfo.rawlrcInfo.lyric,
    })
    global.app_event.lyricUpdated()
  }).catch((err) => {
    console.log(err)
    if (musicInfo.id != playMusicInfo.musicInfo?.id) return
    setStatusText(global.i18n.t('lyric__load_error'))
  })

  if (settingState.setting['player.togglePlayMethod'] == 'random' && !playMusicInfo.isTempPlay) addPlayedList(playMusicInfo as LX.Player.PlayMusicInfo)
}


/**
 * 拉取当前歌曲的封面与歌词（换歌 / 换源后都要重来一遍）。
 * 从 debouncePlay 里抽出来，供「播放页手动换源」复用：换源后歌名相同但封面地址、
 * 歌词可能来自另一个平台，不重取的话封面会留着上一个平台的图。
 */
const loadMusicExtras = (musicInfo: LX.Music.MusicInfo | LX.Download.ListItem) => {
  void getPicPath({ musicInfo, listId: playerState.playMusicInfo.listId }).then((url: string) => {
    if (
      musicInfo.id != playerState.playMusicInfo.musicInfo?.id ||
      playerState.musicInfo.pic == url ||
      playerState.loadErrorPicUrl == url) return
    setMusicInfo({ pic: url })
    global.app_event.picUpdated()
  })

  void getLyricInfo({ musicInfo }).then((lyricInfo) => {
    if (musicInfo.id != playerState.playMusicInfo.musicInfo?.id) return
    setMusicInfo({
      lrc: lyricInfo.lyric,
      tlrc: lyricInfo.tlyric,
      lxlrc: lyricInfo.lxlyric,
      rlrc: lyricInfo.rlyric,
      rawlrc: lyricInfo.rawlrcInfo.lyric,
    })
    global.app_event.lyricUpdated()
  }).catch((err) => {
    console.log(err)
    if (musicInfo.id != playerState.playMusicInfo.musicInfo?.id) return
    setStatusText(global.i18n.t('lyric__load_error'))
  })
}

const debouncePlay = debounceBackgroundTimer((musicInfo: LX.Player.PlayMusic) => {
  setMusicUrl(musicInfo)
  loadMusicExtras(musicInfo)
}, 200)

/**
 * 播放页手动换源：把当前播放的这首歌换成用户选中的另一平台版本，并立即重取地址。
 *
 * 与「自动换源」的区别：自动换源是取链失败时的内部行为（结果写回 toggleMusicInfo，
 * 歌曲本身仍挂在原平台）；手动换源是用户的明确选择，所以同样写回歌单
 * （下次播放直接走这个平台），但**不换歌单里的位置**，当前进度也保留
 * （setMusicUrl 走 isRefresh，会取 getPosition()）。
 */
export const switchCurrentMusicSource = (toggled: LX.Music.MusicInfoOnline) => {
  const cur = playerState.playMusicInfo.musicInfo
  // 下载任务 / 本地文件没有「平台」可换
  if (!cur || 'progress' in cur) return
  const origin = cur
  const next = {
    ...origin,
    meta: { ...origin.meta, toggleMusicInfo: toggled },
  } as LX.Music.MusicInfo
  void writeBackPlatformMatch(origin, toggled)
  // 手动换源后，预加载交接表里那条「原平台的地址」就不能再用了
  clearUrlHandoff(origin.id)
  clearUrlHandoff(toggled.id)
  // 直接走 action 而不是 core/player/playInfo 的 setPlayMusicInfo：后者会把进度清零，
  // 换源时用户正听到一半，不应该跳回 0。
  playerActions.setPlayMusicInfo(playerState.playMusicInfo.listId, next, playerState.playMusicInfo.isTempPlay)
  // 与 core/player/playInfo 的 setPlayMusicInfo 保持同一套副作用：通知控制器重置恢复状态、
  // 重新起预加载（否则换源后控制中心卡片仍挂着旧平台的元数据）
  global.app_event.musicToggled()
  resetPlayFailureGuard()
  setMusicUrl(next, true, undefined, true)
  loadMusicExtras(next)
}

/**
 * 播放页手动切音质：只改当前这首歌（写入单曲覆盖表）并立即重取地址。
 * @param actualQuality 已经按「这首歌支持哪些档位」校正过的档位
 *   （调用方负责降级计算，见 PlayQualityPanel 的 resolveSupportedQuality）
 */
export const applyPlayQualityToCurrent = (actualQuality: LX.Quality) => {
  const cur = playerState.playMusicInfo.musicInfo
  if (!cur) return
  const info = 'progress' in cur ? cur.metadata.musicInfo : cur
  setQualityOverride(info.id, actualQuality)
  // 换了音质：预加载交接表里那条是旧档位的地址，作废
  clearUrlHandoff(info.id)
  resetPlayFailureGuard()
  // isRefresh = true：保留当前播放位置，避免选个音质就从头上重新开始
  setMusicUrl(cur, true, actualQuality, true)
}

// 处理音乐播放
const handlePlay = async() => {
  if (!isInitialized()) {
    await checkNotificationPermission()
    void checkIgnoringBatteryOptimization()
    await playerInitial({
      volume: settingState.setting['player.volume'],
      playRate: settingState.setting['player.playbackRate'],
      cacheSize: settingState.setting['player.cacheSize'] ? parseInt(settingState.setting['player.cacheSize']) : 0,
      isHandleAudioFocus: settingState.setting['player.isHandleAudioFocus'],
      isEnableAudioOffload: settingState.setting['player.isEnableAudioOffload'],
    })
  }

  global.lx.isPlayedStop &&= false
  // 用户主动起播：清掉「连续失败跳歌」计数，否则上一次断网攒下的失败次数
  // 会让这次刚点开的歌在第一次失败时就被判定为「已经跳过太多首」而停下
  resetPlayFailureGuard()
  resetRandomNextMusicInfo()
  // 歌曲缓存上限：每次起播顺手检查一次（内部 10 分钟节流）。
  // 放这里而不是定时器里：只有真的在听歌才可能涨缓存，用户不播就不该唤醒 JS。
  maybeEnforceAudioCacheLimit()

  if (global.lx.restorePlayInfo) {
    void handleRestorePlay(global.lx.restorePlayInfo)
    global.lx.restorePlayInfo = null
    return
  }

  const playMusicInfo = playerState.playMusicInfo
  const musicInfo = playMusicInfo.musicInfo

  if (!musicInfo) return

  // —— 快速切歌的竞态闸（2026-11-11 用户实测「切歌太快会闪退」）——
  // 每次起播都要先 await setStop()（原生停止 + 事件回环），这一步是异步的：
  // 连点几首时会有多个 handlePlay 叠在一起，先后各发一次“停止 + 设资源”，
  // 原生侧 AVPlayerItem 被反复替换/释放，是这类闪退的典型来源。
  // 这里给每次起播编号，await 回来后如果已经不是最新一次就原地放弃，
  // 保证同一时刻只有最后一次点击真正下发到引擎。
  const playSeq = ++playRequestSeq
  await setStop()
  if (playSeq !== playRequestSeq) return
  global.app_event.pause()

  clearDelayNextTimeout()
  clearLoadTimeout()


  if (settingState.setting['player.togglePlayMethod'] == 'random' && !playMusicInfo.isTempPlay) addPlayedList(playMusicInfo as LX.Player.PlayMusicInfo)

  debouncePlay(musicInfo)
}

/**
 * 播放列表内歌曲
 * @param listId 列表id
 * @param id 歌曲id
 */
export const playListById = async(listId: string, id: string) => {
  const prevListId = playerState.playInfo.playerListId
  setPlayListId(listId)
  const musicInfo = getList(listId).find(m => m.id == id)
  if (!musicInfo) return
  const prevMaxTime = playerState.progress.maxPlayTime
  const restoreSeek = pendingRestoreSeek
  const isRestoredTarget = restoreSeek != null && restoreSeek.key === createGettingUrlId(musicInfo)
  setPlayMusicInfo(listId, musicInfo)
  if (isRestoredTarget && restoreSeek.time > 0) {
    updatePlayProgress(restoreSeek.time, prevMaxTime)
    global.app_event.seekLyric(restoreSeek.time)
  }
  if (settingState.setting['player.isAutoCleanPlayedList'] || prevListId != listId) clearPlayedList()
  clearTempPlayeList()
  await handlePlay()
}

/**
 * 播放列表内歌曲
 * @param listId 列表id
 * @param index 播放的歌曲位置
 */
export const playList = async(listId: string, index: number) => {
  const prevListId = playerState.playInfo.playerListId
  const listMusics = getList(listId)
  const musicInfo = listMusics[index]
  // ⚠️ 下标越界必须早退（对齐 playListById 的 `if (!musicInfo) return`）。
  // 旧实现直接往下走：setPlayMusicInfo(listId, undefined) 会把「当前播放歌曲」
  // 置成 undefined，接着播放页拿不到歌曲（进不去 / 一直缓冲），列表高亮也跟着错乱，
  // 只有切到别的歌单点歌才会重新赋值恢复 —— 用户实测「同一个歌单要先点一下歌单再点歌」。
  if (!musicInfo) return
  setPlayListId(listId)
  const prevMaxTime = playerState.progress.maxPlayTime
  const restoreSeek = pendingRestoreSeek
  const isRestoredTarget = restoreSeek != null && restoreSeek.key === createGettingUrlId(musicInfo)
  setPlayMusicInfo(listId, musicInfo)
  if (isRestoredTarget && restoreSeek.time > 0) {
    updatePlayProgress(restoreSeek.time, prevMaxTime)
    global.app_event.seekLyric(restoreSeek.time)
  }
  if (settingState.setting['player.isAutoCleanPlayedList'] || prevListId != listId) clearPlayedList()
  clearTempPlayeList()
  await handlePlay()
}

const handleToggleStop = async() => {
  await stop()
  setTimeout(() => {
    setPlayMusicInfo(null, null)
  })
}


const randomNextMusicInfo = {
  info: null as LX.Player.PlayMusicInfo | null,
  // index: -1,
}
export const resetRandomNextMusicInfo = () => {
  if (randomNextMusicInfo.info) {
    randomNextMusicInfo.info = null
    // randomNextMusicInfo.index = -1
  }
}

export const getNextPlayMusicInfo = async(): Promise<LX.Player.PlayMusicInfo | null> => {
  if (playerState.tempPlayList.length) { // 如果稍后播放列表存在歌曲则直接播放改列表的歌曲
    const playMusicInfo = playerState.tempPlayList[0]
    return playMusicInfo
  }

  if (playerState.playMusicInfo.musicInfo == null) return null

  if (randomNextMusicInfo.info) return randomNextMusicInfo.info

  const playMusicInfo = playerState.playMusicInfo
  const playInfo = playerState.playInfo
  // console.log(playInfo.playerListId)
  const currentListId = playInfo.playerListId
  if (!currentListId) return null
  const currentList = getList(currentListId)

  const playedList = playerState.playedList
  if (playedList.length) { // 移除已播放列表内不存在原列表的歌曲
    let currentId: string
    if (playMusicInfo.isTempPlay) {
      const musicInfo = currentList[playInfo.playerPlayIndex]
      if (musicInfo) currentId = musicInfo.id
    } else {
      currentId = playMusicInfo.musicInfo!.id
    }
    // 从已播放列表移除播放列表已删除的歌曲
    let index
    for (index = playedList.findIndex(m => m.musicInfo.id === currentId) + 1; index < playedList.length; index++) {
      const playMusicInfo = playedList[index]
      const currentId = playMusicInfo.musicInfo.id
      if (playMusicInfo.listId == currentListId && !currentList.some(m => m.id === currentId)) {
        removePlayedList(index)
        continue
      }
      break
    }

    if (index < playedList.length) return playedList[index]
  }
  // const isCheckFile = findNum > 2 // 针对下载列表，如果超过两次都碰到无效歌曲，则过滤整个列表内的无效歌曲
  let { filteredList, playerIndex } = await filterList({ // 过滤已播放歌曲
    listId: currentListId,
    list: currentList,
    playedList,
    playerMusicInfo: currentList[playInfo.playerPlayIndex],
    isNext: true,
  })

  if (!filteredList.length) return null
  // let currentIndex: number = filteredList.indexOf(currentList[playInfo.playerPlayIndex])
  if (playerIndex == -1 && filteredList.length) playerIndex = 0
  let nextIndex = playerIndex

  let togglePlayMethod = settingState.setting['player.togglePlayMethod']
  switch (togglePlayMethod) {
    case 'listLoop':
      nextIndex = playerIndex === filteredList.length - 1 ? 0 : playerIndex + 1
      break
    case 'random':
      nextIndex = getRandom(0, filteredList.length)
      break
    case 'list':
      nextIndex = playerIndex === filteredList.length - 1 ? -1 : playerIndex + 1
      break
    case 'singleLoop':
      break
    default:
      return null
  }
  if (nextIndex < 0) return null

  const nextPlayMusicInfo = {
    musicInfo: filteredList[nextIndex],
    listId: currentListId,
    isTempPlay: false,
  }

  if (togglePlayMethod == 'random') {
    randomNextMusicInfo.info = nextPlayMusicInfo
    // randomNextMusicInfo.index = nextIndex
  }
  return nextPlayMusicInfo
}

const handlePlayNext = async(playMusicInfo: LX.Player.PlayMusicInfo) => {
  setPlayMusicInfo(playMusicInfo.listId, playMusicInfo.musicInfo, playMusicInfo.isTempPlay)
  await handlePlay()
}
/**
 * 下一曲
 * @param isAutoToggle 是否自动切换
 * @returns
 */
export const playNext = async(isAutoToggle = false): Promise<void> => {
  if (!isAutoToggle) markTimeoutExitInteraction()
  if (playerState.tempPlayList.length) { // 如果稍后播放列表存在歌曲则直接播放改列表的歌曲
    const playMusicInfo = playerState.tempPlayList[0]
    removeTempPlayList(0)
    await handlePlayNext(playMusicInfo)
    return
  }

  const playMusicInfo = playerState.playMusicInfo
  const playInfo = playerState.playInfo
  if (playMusicInfo.musicInfo == null) return handleToggleStop()

  // console.log(playInfo.playerListId)
  const currentListId = playInfo.playerListId
  if (!currentListId) return handleToggleStop()
  const currentList = getList(currentListId)

  const playedList = playerState.playedList

  if (playedList.length) { // 移除已播放列表内不存在原列表的歌曲
    let currentId: string
    if (playMusicInfo.isTempPlay) {
      const musicInfo = currentList[playInfo.playerPlayIndex]
      if (musicInfo) currentId = musicInfo.id
    } else {
      currentId = playMusicInfo.musicInfo.id
    }
    // 从已播放列表移除播放列表已删除的歌曲
    let index
    for (index = playedList.findIndex(m => m.musicInfo.id === currentId) + 1; index < playedList.length; index++) {
      const playMusicInfo = playedList[index]
      const currentId = playMusicInfo.musicInfo.id
      if (playMusicInfo.listId == currentListId && !currentList.some(m => m.id === currentId)) {
        removePlayedList(index)
        continue
      }
      break
    }

    if (index < playedList.length) {
      await handlePlayNext(playedList[index])
      return
    }
  }
  if (randomNextMusicInfo.info) {
    await handlePlayNext(randomNextMusicInfo.info)
    return
  }
  // const isCheckFile = findNum > 2 // 针对下载列表，如果超过两次都碰到无效歌曲，则过滤整个列表内的无效歌曲
  let { filteredList, playerIndex } = await filterList({ // 过滤已播放歌曲
    listId: currentListId,
    list: currentList,
    playedList,
    playerMusicInfo: currentList[playInfo.playerPlayIndex],
    isNext: true,
  })

  if (!filteredList.length) return handleToggleStop()
  // let currentIndex: number = filteredList.indexOf(currentList[playInfo.playerPlayIndex])
  if (playerIndex == -1 && filteredList.length) playerIndex = 0
  let nextIndex = playerIndex

  let togglePlayMethod = settingState.setting['player.togglePlayMethod']
  if (!isAutoToggle) {
    switch (togglePlayMethod) {
      case 'list':
      case 'singleLoop':
      case 'none':
        togglePlayMethod = 'listLoop'
    }
  }
  switch (togglePlayMethod) {
    case 'listLoop':
      nextIndex = playerIndex === filteredList.length - 1 ? 0 : playerIndex + 1
      break
    case 'random':
      nextIndex = getRandom(0, filteredList.length)
      break
    case 'list':
      nextIndex = playerIndex === filteredList.length - 1 ? -1 : playerIndex + 1
      break
    case 'singleLoop':
      break
    default:
      nextIndex = -1
      return
  }
  if (nextIndex < 0) return

  await handlePlayNext({
    musicInfo: filteredList[nextIndex],
    listId: currentListId,
    isTempPlay: false,
  })
}

/**
 * 上一曲
 */
export const playPrev = async(isAutoToggle = false): Promise<void> => {
  if (!isAutoToggle) markTimeoutExitInteraction()
  const playMusicInfo = playerState.playMusicInfo
  if (playMusicInfo.musicInfo == null) return handleToggleStop()
  const playInfo = playerState.playInfo

  const currentListId = playInfo.playerListId
  if (!currentListId) return handleToggleStop()
  const currentList = getList(currentListId)

  const playedList = playerState.playedList
  if (playedList.length) {
    let currentId: string
    if (playMusicInfo.isTempPlay) {
      const musicInfo = currentList[playInfo.playerPlayIndex]
      if (musicInfo) currentId = musicInfo.id
    } else {
      currentId = playMusicInfo.musicInfo.id
    }
    // 从已播放列表移除播放列表已删除的歌曲
    let index
    for (index = playedList.findIndex(m => m.musicInfo.id === currentId) - 1; index > -1; index--) {
      const playMusicInfo = playedList[index]
      const currentId = playMusicInfo.musicInfo.id
      if (playMusicInfo.listId == currentListId && !currentList.some(m => m.id === currentId)) {
        removePlayedList(index)
        continue
      }
      break
    }

    if (index > -1) {
      await handlePlayNext(playedList[index])
      return
    }
  }

  // const isCheckFile = findNum > 2
  let { filteredList, playerIndex } = await filterList({ // 过滤已播放歌曲
    listId: currentListId,
    list: currentList,
    playedList,
    playerMusicInfo: currentList[playInfo.playerPlayIndex],
    isNext: false,
  })
  if (!filteredList.length) return handleToggleStop()

  // let currentIndex = filteredList.indexOf(currentList[playInfo.playerPlayIndex])
  if (playerIndex == -1 && filteredList.length) playerIndex = 0
  let nextIndex = playerIndex
  if (!playMusicInfo.isTempPlay) {
    let togglePlayMethod = settingState.setting['player.togglePlayMethod']
    if (!isAutoToggle) {
      switch (togglePlayMethod) {
        case 'list':
        case 'singleLoop':
        case 'none':
          togglePlayMethod = 'listLoop'
      }
    }
    switch (togglePlayMethod) {
      case 'random':
        nextIndex = getRandom(0, filteredList.length)
        break
      case 'listLoop':
      case 'list':
        nextIndex = playerIndex === 0 ? filteredList.length - 1 : playerIndex - 1
        break
      case 'singleLoop':
        break
      default:
        nextIndex = -1
        return
    }
    if (nextIndex < 0) return
  }


  await handlePlayNext({
    musicInfo: filteredList[nextIndex],
    listId: currentListId,
    isTempPlay: false,
  })
}

// —— 手动播放意图（控制中心 / 灵动岛 / 锁屏的「播放」）——
// 背景（2026-10-03 用户反馈）：关闭「与其他应用同时播放」后，音乐被其它 App 打断暂停，
// 在别的 App 里下拉控制中心再点播放，第一次无效、要点两次才恢复。
//
// 第一次为什么会无效（任一环都足以吞掉那次按压）：
//   ① 中断会把 AVAudioSession 置为非激活，重新出声必须先 setActive(true)（TrackPlayer.play()
//      与原生遥控入口里做）；App 在后台被挂起时第一次按压可能落在 JS 还没跑起来的窗口，
//      引擎收到 play 但会话没起来 → 不出声；
//   ② 中断结束（permanent / paused）分支会补一次 pause()：若它压在这次手动 play 之后到达，
//      刚起来的播放会被立刻按停；
//   ③ 中断 / 缓冲抖动后引擎可能吞掉第一次 play（状态没回到 playing）。
// 处理：把「用户明确要求播放」记成一条有时间窗的意图 —— 立即播放，之后按短延迟复查引擎
// 真实状态，没进播放（playing / buffering / loading）就补发一次；用户手动暂停 / 停止时
// 立即清掉意图，重试绝不与用户对着干（service.ts 的中断结束分支读同一个意图）。
const PLAY_INTENT_WINDOW_MS = 2500
const PLAY_CONFIRM_DELAYS = [500, 1500]
let manualPlayIntentAt = 0
let playConfirmTimeouts: Array<ReturnType<typeof setTimeout>> = []

const clearPlayConfirmTimeouts = () => {
  for (const timeout of playConfirmTimeouts) clearTimeout(timeout)
  playConfirmTimeouts = []
}

/** 最近是否有「用户明确要求播放」的意图（中断结束的补 pause 不能压掉它） */
export const hasRecentManualPlayIntent = () =>
  manualPlayIntentAt > 0 && Date.now() - manualPlayIntentAt <= PLAY_INTENT_WINDOW_MS

const clearManualPlayIntent = () => {
  manualPlayIntentAt = 0
  clearPlayConfirmTimeouts()
}

/**
 * 用户明确要求播放（控制中心 / 灵动岛 / 锁屏的播放键）
 * 立即播放 + 延迟复查引擎真实播放态，没进播放就补发（见上方「第一次无效」三环）
 */
export const requestPlay = () => {
  manualPlayIntentAt = Date.now()
  clearPlayConfirmTimeouts()
  play()
  playConfirmTimeouts = PLAY_CONFIRM_DELAYS.map(delay => setTimeout(() => {
    if (!hasRecentManualPlayIntent()) return
    void getUnifiedPlaybackState().then((state) => {
      if (!hasRecentManualPlayIntent()) return
      if (state === 'playing' || state === 'buffering' || state === 'loading') return
      play()
    }).catch(() => {
      // 查询失败按「没起来」处理：下一拍复查继续兜底
    })
  }, delay))
}

/**
 * 恢复播放
 */
export const play = () => {
  if (playerState.playMusicInfo.musicInfo == null) return
  // 用户明确要播：解除「用户主动暂停」标记，失败兜底看门狗重新可以被触发
  markUserPaused(false)
  if (isEmpty()) {
    if (createGettingUrlId(playerState.playMusicInfo.musicInfo) != global.lx.gettingUrlId) setMusicUrl(playerState.playMusicInfo.musicInfo)
    return
  }
  void setPlay()
}

/**
 * 暂停播放
 */
export const pause = async() => {
  // 任何暂停（用户按键 / 中断自身）都让待补发的播放意图失效，避免重试把播放抢回来
  clearManualPlayIntent()
  // 记录「是用户在暂停」：缓冲卡住的看门狗靠这个标记避免把歌切走
  markUserPaused(true)
  await setPause()
}

/**
 * 停止播放
 */
export const stop = async() => {
  clearManualPlayIntent()
  await setStop()
  setTimeout(() => {
    global.app_event.stop()
  })
}

/**
 * 播放、暂停播放切换
 */
export const togglePlay = () => {
  markTimeoutExitInteraction()
  global.lx.isPlayedStop &&= false
  if (playerState.isPlay) {
    void pause()
  } else {
    play()
  }
}

/**
 * 收藏当前播放的歌曲
 */
export const collectMusic = () => {
  if (!playerState.playMusicInfo.musicInfo) return
  void addListMusics(LIST_IDS.LOVE, [
    'progress' in playerState.playMusicInfo.musicInfo
      ? playerState.playMusicInfo.musicInfo.metadata.musicInfo
      : playerState.playMusicInfo.musicInfo,
  ], settingState.setting['list.addMusicLocationType'])
}

/**
 * 取消收藏当前播放的歌曲
 */
export const uncollectMusic = () => {
  if (!playerState.playMusicInfo.musicInfo) return
  void removeListMusics(LIST_IDS.LOVE, [
    'progress' in playerState.playMusicInfo.musicInfo
      ? playerState.playMusicInfo.musicInfo.metadata.musicInfo.id
      : playerState.playMusicInfo.musicInfo.id,
  ])
}

/**
 * 不喜欢当前播放的歌曲
 */
export const dislikeMusic = async() => {
  if (!playerState.playMusicInfo.musicInfo) return
  const minfo = 'progress' in playerState.playMusicInfo.musicInfo ? playerState.playMusicInfo.musicInfo.metadata.musicInfo : playerState.playMusicInfo.musicInfo
  await addDislikeInfo([{ name: minfo.name, singer: minfo.singer }])
  await playNext(true)
}
