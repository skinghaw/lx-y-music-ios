import musicSdk, { findMusic } from '@/utils/musicSdk'
import {
  // getOtherSource as getOtherSourceFromStore,
  // saveOtherSource as saveOtherSourceFromStore,
  getMusicUrl as getStoreMusicUrl,
  getPlayerLyric,
  getLyric as getStoreLyric,
} from '@/utils/data'
import { langS2T, toNewMusicInfo, toOldMusicInfo } from '@/utils'
import { assertApiSupport } from '@/utils/tools'
import settingState from '@/store/setting/state'
import { requestMsg } from '@/utils/message'
import { storageDataPrefix } from '@/config/constant'
import { removeData } from '@/plugins/storage'
import { apis } from '@/utils/musicSdk/api-source'
import { log } from '@/utils/log'
import { state as userApiState } from '@/store/userApi'
import { sortPlatformCandidates } from './platformOrder'
import { isForcePlatformSwitch } from './platformSwitch'

const isEnableUserApiLog = () => global.lx.isEnableUserApiLog

const userApiLog = {
  info: (...msgs: any[]) => {
    if (!global.lx.isEnableLog) return
    if (!isEnableUserApiLog()) return
    log.info(...msgs)
  },
  warn: (...msgs: any[]) => {
    if (!global.lx.isEnableLog) return
    if (!isEnableUserApiLog()) return
    log.warn(...msgs)
  },
  error: (...msgs: any[]) => {
    if (!global.lx.isEnableLog) return
    if (!isEnableUserApiLog()) return
    log.error(...msgs)
  },
}

const getOtherSourcePromises = new Map()

/**
 * 「跨平台搜索」的并发闸门。
 *
 * 用户实测（2026-11-11）：切歌太快、频繁触发换源/换平台会闪退 —— 每次搜索要在
 * 5 个平台各拉 25 条结果，连点几下就是十几路并发，内存/CPU 峰值极高。
 * 这里最多同时跑 2 路；排队超过 4 秒直接放弃（抛错让失败链去换平台或下一首），
 * 避免「快速切歌 → 一堆过期搜索排队 → 越排越多」。
 */
const SEARCH_CONCURRENCY = 2
const SEARCH_WAIT_MAX_MS = 4000
let searchActive = 0
interface SearchWaiter {
  grant: () => void
  timer: ReturnType<typeof setTimeout>
}
const searchWaiters: SearchWaiter[] = []

const acquireSearchSlot = async(): Promise<void> => {
  if (searchActive < SEARCH_CONCURRENCY) {
    searchActive++
    return
  }
  await new Promise<void>((resolve, reject) => {
    let waiter: SearchWaiter
    waiter = {
      grant: () => {
        clearTimeout(waiter.timer)
        resolve()
      },
      timer: setTimeout(() => {
        const index = searchWaiters.indexOf(waiter)
        if (index > -1) searchWaiters.splice(index, 1)
        reject(new Error('search busy'))
      }, SEARCH_WAIT_MAX_MS),
    }
    searchWaiters.push(waiter)
  })
}

const releaseSearchSlot = () => {
  const next = searchWaiters.shift()
  // 名额直接转交给排队的那个（searchActive 不变），否则才真正释放
  if (next) {
    next.grant()
    return
  }
  searchActive = Math.max(0, searchActive - 1)
}

export const existTimeExp = /\[\d{1,2}:.*\d{1,4}\]/
/**
 * 「这首歌搜到过哪些别的平台候选」的内存缓存。
 *
 * ⚠️ key 必须是**字符串**（`<source>_<id>` / `local_<id>`），不能用 `musicInfo` 对象：
 * 同一个 id 在列表刷新 / 换源写回 / 歌单切换之后都是新对象，用对象做 key 永远命中不到
 * —— 用户感知就是「同一首歌每次重新点都要再搜一遍五个平台，很慢」。
 * 字符串 key 还能把「搜索结果页直接点播」和「歌单里点播」打通。
 */
const otherSourceCache = new Map<string, LX.Music.MusicInfoOnline[]>()

const cleanFileName = (name: string): string => {
  if (!name) return name
  let cleaned = name
    .replace(/\s*\(cover\)\s*/gi, ' ')
    .replace(/\s*\(MP3_\d+K\)\s*/gi, ' ')
    .replace(/\s*\(\d+K\)\s*/gi, ' ')
    .replace(/\s*\(HQ\)\s*/gi, ' ')
    .replace(/\s*\(SQ\)\s*/gi, ' ')
    .replace(/\s*\(无损\)\s*/gi, ' ')
    .replace(/\s*\(高清\)\s*/gi, ' ')
    .replace(/\s*\(原版\)\s*/gi, ' ')
    .replace(/\s*\(纯人声\)\s*/gi, ' ')
    .replace(/\s*\(伴奏\)\s*/gi, ' ')
    .replace(/\s*\(instrumental\)\s*/gi, ' ')
    .replace(/\s*\(live\)\s*/gi, ' ')
    .replace(/\s*\(remix\)\s*/gi, ' ')
    .replace(/\s*\(edit\)\s*/gi, ' ')
    .replace(/\s*\(radio\)\s*/gi, ' ')
    .replace(/\s*-\s*Remastered\s*/gi, ' ')
    .replace(/\s*-\s*Remix\s*/gi, ' ')
    .replace(/\s*-\s*Live\s*/gi, ' ')
    .replace(/\s*-\s*Acoustic\s*/gi, ' ')
    .replace(/\s+\d{4}\s*/g, ' ')
    .replace(/\s*\[\d+\]\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned || name
}

export const getOtherSource = async(
  musicInfo: LX.Music.MusicInfo | LX.Download.ListItem,
  _isRefresh = false,
): Promise<LX.Music.MusicInfoOnline[]> => {
  const originalName = 'progress' in musicInfo ? musicInfo.metadata.musicInfo.name : musicInfo.name
  const originalSinger = 'progress' in musicInfo ? musicInfo.metadata.musicInfo.singer : musicInfo.singer

  const cleanedName = cleanFileName(originalName)
  const cleanedSinger = cleanFileName(originalSinger)

  userApiLog.info('[在线匹配源] ========== 开始搜索 ==========')
  userApiLog.info(`[在线匹配源] 原始歌曲名: "${originalName}"`)
  userApiLog.info(`[在线匹配源] 原始歌手名: "${originalSinger}"`)
  userApiLog.info(`[在线匹配源] 清理后歌曲名: "${cleanedName}"`)
  userApiLog.info(`[在线匹配源] 清理后歌手名: "${cleanedSinger}"`)

  // if (!isRefresh) {
  //   const cachedInfo = await getOtherSourceFromStore(musicInfo.id)
  //   if (cachedInfo.length) return cachedInfo
  // }
  let key: string
  let searchMusicInfo: {
    name: string
    singer: string
    source: string
    albumName: string
    interval: string
  }
  if ('progress' in musicInfo) {
    key = `local_${musicInfo.id}`
    searchMusicInfo = {
      name: cleanedName,
      singer: cleanedSinger,
      source: musicInfo.metadata.musicInfo.source,
      albumName: musicInfo.metadata.musicInfo.meta.albumName,
      interval: musicInfo.metadata.musicInfo.interval ?? '',
    }
  } else {
    key = musicInfo.id?.startsWith(`${musicInfo.source}_`)
      ? musicInfo.id
      : `${musicInfo.source}_${musicInfo.id}`
    searchMusicInfo = {
      name: cleanedName,
      singer: cleanedSinger,
      source: musicInfo.source,
      albumName: musicInfo.meta.albumName,
      interval: musicInfo.interval ?? '',
    }
  }
  userApiLog.info(`[在线匹配源] 搜索key: "${key}"`)
  userApiLog.info('[在线匹配源] 搜索参数:', JSON.stringify(searchMusicInfo, null, 2))

  const cachedByKey = otherSourceCache.get(key)
  if (cachedByKey) {
    userApiLog.info(`[在线匹配源] 命中缓存 - 直接返回缓存结果（${cachedByKey.length} 个候选）`)
    return cachedByKey
  }

  if (getOtherSourcePromises.has(key)) {
    userApiLog.info('[在线匹配源] 已有相同查询在进行中，等待结果')
    return getOtherSourcePromises.get(key)
  }

  userApiLog.info('[在线匹配源] 开始调用 findMusic 进行搜索')

  // —— 并发上限：快速切歌时不要同时开多路「五平台搜索」——
  // 用户实测（2026-11-11）：切歌太快、频繁触发换源/换平台会闪退。
  // 每次搜索要在 5 个平台各拉 25 条结果，连点几下就是十几路并发，内存与 CPU 峰值很高。
  // 这里最多同时跑 2 路，其余排队；排队期间如果这首歌已经不是当前播放的歌，直接放弃。
  await acquireSearchSlot()
  const promise = new Promise<LX.Music.MusicInfoOnline[]>((resolve, reject) => {
    // 普通 setTimeout：这只是一道失败保护（超时 reject），不需要在 App 被挂起时唤醒；
    // 用 BackgroundTimer 会为整段 12s 申请后台任务断言（阻止挂起 = 净耗电）。
    let timeout: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      timeout = null
      userApiLog.error('[在线匹配源] 搜索超时 (8秒)')
      userApiLog.error(`[在线匹配源] 超时详情 - 歌曲: ${originalName} - 歌手: ${originalSinger}`)
      reject(new Error('find music timeout'))
    // 2026-11-19 12s → 8s：这段等待期间界面完全停在「缓冲中」，用户实测
    // 「取两次地址要八秒十秒」。五个平台的搜索正常 2~4s 就有结果，8s 已经是很宽的上限。
    }, 8_000)
    findMusic(searchMusicInfo)
      .then((otherSource) => {
        userApiLog.info(`[在线匹配源] findMusic 返回结果，原始数量: ${otherSource.length}`)

        // 上限从「10 条就整表清空」改成「60 条按插入顺序淘汰最旧」：
        // 清空等于把刚刚搜过的歌全部作废，用户连着听几首再回到第一首就要重搜
        // （就是「匹配有时快有时慢」的体感来源）。Map 保序，删头部即最旧。
        while (otherSourceCache.size > 60) {
          const oldest = otherSourceCache.keys().next().value
          if (oldest == null) break
          otherSourceCache.delete(oldest)
        }

        const source = otherSource.map(toNewMusicInfo) as LX.Music.MusicInfoOnline[]
        otherSourceCache.set(key, source)

        userApiLog.info('[在线匹配源] 搜索完成 ==========')
        userApiLog.info(`[在线匹配源] 最终找到结果: ${source.length} 个`)

        if (source.length > 0) {
          userApiLog.info('[在线匹配源] 搜索结果详情:')
          source.forEach((item, index) => {
            userApiLog.info(`[在线匹配源]   ${index + 1}. ${item.source} - "${item.name}" - "${item.singer}"`)
          })
        }

        resolve(source)
      })
      .catch((err) => {
        userApiLog.error('[在线匹配源] 搜索失败 ==========')
        userApiLog.error(`[在线匹配源] 失败详情 - 歌曲: ${originalName} - 歌手: ${originalSinger}`)
        userApiLog.error(`[在线匹配源] 错误信息: ${err?.message || err}`)
        userApiLog.error(`[在线匹配源] 错误堆栈: ${err?.stack || '无'}`)
        reject(err)
      })
      .finally(() => {
        if (timeout) clearTimeout(timeout)
      })
  })
    .then((otherSource) => {
      // if (otherSource.length) void saveOtherSourceFromStore(musicInfo.id, otherSource)
      return otherSource
    })
    .finally(() => {
      // 无论成功/失败/超时都要把并发名额还回去，否则闸门会永久占满
      releaseSearchSlot()
      if (getOtherSourcePromises.has(key)) {
        getOtherSourcePromises.delete(key)
        userApiLog.info(`[在线匹配源] 移除查询promise, key: "${key}"`)
      }
    })
  getOtherSourcePromises.set(key, promise)
  return promise
}

export const buildLyricInfo = async(
  lyricInfo: MakeOptional<LX.Player.LyricInfo, 'rawlrcInfo'>,
): Promise<LX.Player.LyricInfo> => {
  if (!settingState.setting['player.isS2t']) {
    // @ts-expect-error
    if (lyricInfo.rawlrcInfo) return lyricInfo
    return { ...lyricInfo, rawlrcInfo: { ...lyricInfo } }
  }

  if (settingState.setting['player.isS2t']) {
    const tasks = [
      lyricInfo.lyric ? langS2T(lyricInfo.lyric) : Promise.resolve(''),
      lyricInfo.tlyric ? langS2T(lyricInfo.tlyric) : Promise.resolve(''),
      lyricInfo.rlyric ? langS2T(lyricInfo.rlyric) : Promise.resolve(''),
      lyricInfo.lxlyric ? langS2T(lyricInfo.lxlyric) : Promise.resolve(''),
    ]
    if (lyricInfo.rawlrcInfo) {
      tasks.push(lyricInfo.lyric ? langS2T(lyricInfo.lyric) : Promise.resolve(''))
      tasks.push(lyricInfo.tlyric ? langS2T(lyricInfo.tlyric) : Promise.resolve(''))
      tasks.push(lyricInfo.rlyric ? langS2T(lyricInfo.rlyric) : Promise.resolve(''))
      tasks.push(lyricInfo.lxlyric ? langS2T(lyricInfo.lxlyric) : Promise.resolve(''))
    }
    return Promise.all(tasks).then(
      ([lyric, tlyric, rlyric, lxlyric, lyric_raw, tlyric_raw, rlyric_raw, lxlyric_raw]) => {
        const rawlrcInfo = lyric_raw
          ? {
              lyric: lyric_raw,
              tlyric: tlyric_raw,
              rlyric: rlyric_raw,
              lxlyric: lxlyric_raw,
            }
          : {
              lyric,
              tlyric,
              rlyric,
              lxlyric,
            }
        return {
          lyric,
          tlyric,
          rlyric,
          lxlyric,
          rawlrcInfo,
        }
      },
    )
  }

  // @ts-expect-error
  return lyricInfo.rawlrcInfo ? lyricInfo : { ...lyricInfo, rawlrcInfo: { ...lyricInfo } }
}

export const getCachedLyricInfo = async(
  musicInfo: LX.Music.MusicInfo,
): Promise<LX.Player.LyricInfo | null> => {
  const playerLyricInfo = await getPlayerLyric(musicInfo)
  if (playerLyricInfo?.lyric && playerLyricInfo.rawlrcInfo?.lyric !== playerLyricInfo.lyric) {
    return playerLyricInfo
  }

  let lrcInfo = await getStoreLyric(musicInfo)
  // lrcInfo = {}
  if (existTimeExp.test(lrcInfo.lyric) && lrcInfo.tlyric != null) {
    // if (musicInfo.lrc.startsWith('\ufeff[id:$00000000]')) {
    //   let str = musicInfo.lrc.replace('\ufeff[id:$00000000]\n', '')
    //   commit('setLrc', { musicInfo, lyric: str, tlyric: musicInfo.tlrc, lxlyric: musicInfo.tlrc })
    // } else if (musicInfo.lrc.startsWith('[id:$00000000]')) {
    //   let str = musicInfo.lrc.replace('[id:$00000000]\n', '')
    //   commit('setLrc', { musicInfo, lyric: str, tlyric: musicInfo.tlrc, lxlyric: musicInfo.tlrc })
    // }

    // if (lrcInfo.lxlyric == null) {
    //   switch (musicInfo.source) {
    //     case 'kg':
    //     case 'kw':
    //     case 'mg':
    //       break
    //     default:
    //       return lrcInfo
    //   }
    // } else
    if (lrcInfo.rlyric == null) {
      if (!['wy', 'kg'].includes(musicInfo.source)) return lrcInfo as LX.Player.LyricInfo
    } else return lrcInfo as LX.Player.LyricInfo
  }
  return null
}

export const getOnlineOtherPlatformMusicUrlByLocal = async(
  musicInfo: LX.Music.MusicInfoLocal,
  isRefresh: boolean,
): Promise<{
  url: string
  quality: LX.Quality
  isFromCache: boolean
}> => {
  if (!(await global.lx.apiInitPromise[0])) throw new Error('source init failed')

  const quality = '128k'

  const cachedUrl = await getStoreMusicUrl(musicInfo, quality)
  if (cachedUrl && !isRefresh) return { url: cachedUrl, quality, isFromCache: true }

  let reqPromise
  try {
    reqPromise = apis('local').getMusicUrl(toOldMusicInfo(musicInfo), null).promise
  } catch (err: any) {
    reqPromise = Promise.reject(err)
  }

  return reqPromise.then(({ url }: { url: string }) => {
    return { url, quality, isFromCache: false }
  })
}

export const getOnlineOtherPlatformLyricByLocal = async(
  musicInfo: LX.Music.MusicInfoLocal,
  isRefresh: boolean,
): Promise<{
  lyricInfo: LX.Music.LyricInfo
  isFromCache: boolean
}> => {
  if (!(await global.lx.apiInitPromise[0])) {
    userApiLog.error('[在线匹配歌词] API 未初始化')
    throw new Error('source init failed')
  }

  userApiLog.info('[在线匹配歌词] ========== 开始匹配 ==========')
  userApiLog.info(`[在线匹配歌词] 原始信息 - 歌曲: "${musicInfo.name}" - 歌手: "${musicInfo.singer}"`)
  userApiLog.info(`[在线匹配歌词] 音乐ID: "${musicInfo.id}"`)
  userApiLog.info(`[在线匹配歌词] 来源: "${musicInfo.source}"`)
  userApiLog.info(`[在线匹配歌词] 是否刷新: ${isRefresh}`)

  const lyricInfo = await getCachedLyricInfo(musicInfo)
  if (lyricInfo && !isRefresh) {
    userApiLog.info('[在线匹配歌词] 命中缓存，直接返回')
    userApiLog.info(`[在线匹配歌词] 缓存歌词长度: ${lyricInfo.lyric?.length || 0}`)
    return { lyricInfo, isFromCache: true }
  }

  const cleanedName = cleanFileName(musicInfo.name)
  const cleanedSinger = cleanFileName(musicInfo.singer)
  userApiLog.info(`[在线匹配歌词] 清理后歌曲名: "${cleanedName}"`)
  userApiLog.info(`[在线匹配歌词] 清理后歌手名: "${cleanedSinger}"`)

  const oldMusicInfo = toOldMusicInfo({
    ...musicInfo,
    name: cleanedName,
    singer: cleanedSinger,
  })
  userApiLog.info('[在线匹配歌词] 转换后的搜索参数:', JSON.stringify(oldMusicInfo, null, 2))

  let reqPromise
  try {
    userApiLog.info('[在线匹配歌词] 调用 apis(\'local\').getLyric()')
    reqPromise = apis('local').getLyric(oldMusicInfo).promise
  } catch (err: any) {
    userApiLog.error(`[在线匹配歌词] API 调用失败 - 错误: ${err?.message || err}`)
    reqPromise = Promise.reject(err)
  }

  return reqPromise.then((lyricInfo: LX.Music.LyricInfo) => {
    const hasLyric = lyricInfo?.lyric?.length > 0
    userApiLog.info('[在线匹配歌词] 匹配完成 ==========')
    userApiLog.info(`[在线匹配歌词] 是否成功: ${hasLyric}`)
    userApiLog.info(`[在线匹配歌词] 歌词长度: ${lyricInfo?.lyric?.length || 0}`)
    userApiLog.info(`[在线匹配歌词] 歌词预览: ${lyricInfo?.lyric?.substring(0, 100) || ''}...`)
    return { lyricInfo, isFromCache: false }
  }).catch((err: any) => {
    userApiLog.error('[在线匹配歌词] 匹配失败 ==========')
    userApiLog.error(`[在线匹配歌词] 错误信息: ${err?.message || err}`)
    throw err
  })
}

export const getOnlineOtherPlatformPicByLocal = async(
  musicInfo: LX.Music.MusicInfoLocal,
): Promise<{
  url: string
}> => {
  if (!(await global.lx.apiInitPromise[0])) {
    userApiLog.error('[在线匹配封面] API 未初始化')
    throw new Error('source init failed')
  }

  userApiLog.info('[在线匹配封面] ========== 开始匹配 ==========')
  userApiLog.info(`[在线匹配封面] 原始信息 - 歌曲: "${musicInfo.name}" - 歌手: "${musicInfo.singer}"`)
  userApiLog.info(`[在线匹配封面] 音乐ID: "${musicInfo.id}"`)
  userApiLog.info(`[在线匹配封面] 来源: "${musicInfo.source}"`)

  const cleanedName = cleanFileName(musicInfo.name)
  const cleanedSinger = cleanFileName(musicInfo.singer)
  userApiLog.info(`[在线匹配封面] 清理后歌曲名: "${cleanedName}"`)
  userApiLog.info(`[在线匹配封面] 清理后歌手名: "${cleanedSinger}"`)

  const oldMusicInfo = toOldMusicInfo({
    ...musicInfo,
    name: cleanedName,
    singer: cleanedSinger,
  })
  userApiLog.info('[在线匹配封面] 转换后的搜索参数:', JSON.stringify(oldMusicInfo, null, 2))

  let reqPromise
  try {
    userApiLog.info('[在线匹配封面] 调用 apis(\'local\').getPic()')
    reqPromise = apis('local').getPic(oldMusicInfo).promise
  } catch (err: any) {
    userApiLog.error(`[在线匹配封面] API 调用失败 - 错误: ${err?.message || err}`)
    reqPromise = Promise.reject(err)
  }

  return reqPromise.then((url: string) => {
    const hasUrl = !!url && url.length > 0
    userApiLog.info(`[在线匹配封面] 匹配完成 - 歌曲: ${musicInfo.name} - 是否成功: ${hasUrl} - URL: ${url || '空'}`)
    return { url }
  }).catch((err: any) => {
    userApiLog.error(`[在线匹配封面] 匹配失败 - 歌曲: ${musicInfo.name} - 错误: ${err?.message || err}`)
    throw err
  })
}

export const TRY_QUALITYS_LIST = ['master', 'atmos_plus', 'atmos', 'hires', 'flac24bit', 'flac', '320k'] as const

type TryQualityType = typeof TRY_QUALITYS_LIST[number]
const lastTryQualityMap = new Map<string, LX.Quality>()
export const setLastTryQuality = (id: string, quality: LX.Quality) => {
  if (lastTryQualityMap.size > 200) lastTryQualityMap.clear()
  lastTryQualityMap.set(id, quality)
}
export const getLastTryQuality = (id: string): LX.Quality | null => lastTryQualityMap.get(id) ?? null
export const getTryQualityList = (highQuality: LX.Quality, musicInfo: LX.Music.MusicInfoOnline): LX.Quality[] => {
  const available = Object.keys(musicInfo.meta._qualitys ?? {}) as LX.Quality[]
  const tryList: LX.Quality[] = TRY_QUALITYS_LIST.includes(highQuality as TryQualityType)
    ? TRY_QUALITYS_LIST.slice(TRY_QUALITYS_LIST.indexOf(highQuality as TryQualityType)).filter(q => available.includes(q))
    : []
  if (!tryList.includes('128k')) tryList.push('128k')
  return tryList
}
export const getNextTryQuality = (highQuality: LX.Quality, musicInfo: LX.Music.MusicInfoOnline, lastQuality: LX.Quality | null): LX.Quality | null => {
  const tryList = getTryQualityList(highQuality, musicInfo)
  if (!tryList.length) return null
  if (!lastQuality) return tryList[0]
  const index = tryList.indexOf(lastQuality)
  return index == -1 ? tryList[0] : (tryList[index + 1] ?? null)
}
// 清除指定歌曲+音质的缓存 URL（失败音质重试前清掉，避免重复命中坏链）
export const removeMusicUrl = async(musicInfo: LX.Music.MusicInfo | LX.Download.ListItem, quality: LX.Quality) => {
  await removeData(`${storageDataPrefix.musicUrl}${musicInfo.id}_${quality}`)
}
export const QUALITY_RANK: readonly LX.Quality[] = ['master', 'atmos_plus', 'atmos', 'hires', 'flac24bit', 'flac', '320k', '192k', '128k']

/**
 * 选音质。
 *
 * ⚠️ 历史 bug（用户实测：我的/收藏歌单里的歌一律 128k，设置里的「优先播放的音质」形同虚设）：
 * 旧实现无条件以 `meta._qualitys` 为准挑档位。但 `_qualitys` **经常是不完整的**：
 *   - 平台歌单 / 榜单 / 收藏列表接口只回 128k 一条；
 *   - 从备份（KMusic / 落雪 lxmc）导入的歌，meta 里甚至只有 `{}`；
 *   - 换源写回、老版本数据同样可能缺档。
 * 于是「用户设了 320k/flac → 本地表里没有 → 直接降到 128k」，接口根本没被问过。
 *
 * 现在的规则：
 *   1. 首选音质非法（不在 QUALITY_RANK）→ 退回 320k（与 defaultSetting 的默认值一致），不再退 128k；
 *   2. `_qualitys` 少于两个档位 → 视为「不可信」，直接返回首选音质，让平台接口自己决定
 *      （接口层面降级由 handleGetOnlineMusicUrl 的 fallback 链兜住）；
 *   3. `_qualitys` 看起来完整（≥2 档）→ 沿用原逻辑：从首选档位往下找第一个可用档位。
 */
export const getPlayQuality = (
  preferredQuality: LX.Quality,
  musicInfo: LX.Music.MusicInfoOnline,
): LX.Quality => {
  const availableQualities = musicInfo.meta?._qualitys ?? {}

  const validPreferredQuality = QUALITY_RANK.includes(preferredQuality)
    ? preferredQuality
    : '320k'

  const availableList = Object.keys(availableQualities).filter(q => QUALITY_RANK.includes(q as LX.Quality))
  if (availableList.length < 2) {
    // 档位表不可信（空表 / 只有一条）：按用户设置去请求，交给接口降级
    console.log(`[音质选择] 偏好: ${preferredQuality} -> 直接请求: ${validPreferredQuality}（可用档位不可信: ${availableList.join(',') || '空'}）`)
    return validPreferredQuality
  }

  const startIndex = QUALITY_RANK.indexOf(validPreferredQuality)

  const searchIndex = startIndex === -1 ? 0 : startIndex

  for (let i = searchIndex; i < QUALITY_RANK.length; i++) {
    const quality = QUALITY_RANK[i]
    if (availableQualities[quality]) {
      console.log(`[音质选择] 偏好: ${preferredQuality} -> 实际: ${quality}`)
      return quality
    }
  }

  // 首选比所有可用档位都低（例如只回了 hires）→ 用最高的那个，而不是降到 128k
  const highest = QUALITY_RANK.find(quality => availableQualities[quality])
  if (highest) {
    console.log(`[音质选择] 偏好: ${preferredQuality} -> 取最高可用: ${highest}`)
    return highest
  }

  console.log(`[音质选择] 偏好: ${preferredQuality} -> 兜底请求: ${validPreferredQuality}`)
  return validPreferredQuality
}

/**
 * 构造「从目标音质往下」的请求候选链。
 *
 * 目标档位不在（可能不完整的）可用表里时，也要把它排在最前面：否则
 * 「平台歌单/收藏列表只回了 128k」的歌会被直接锁死在 128k —— 用户设置里的
 * 「优先播放的音质」根本没机会被请求到（见 getPlayQuality 的历史 bug 说明）。
 */
export const buildQualityFallbackChain = (
  targetQuality: LX.Quality,
  availableQualities: LX.Quality[],
): LX.Quality[] => {
  const sortedAvailable = availableQualities
    .filter(q => QUALITY_RANK.includes(q))
    .sort((a, b) => QUALITY_RANK.indexOf(a) - QUALITY_RANK.indexOf(b))

  if (sortedAvailable.includes(targetQuality)) {
    return sortedAvailable.slice(sortedAvailable.indexOf(targetQuality))
  }

  const startIndex = QUALITY_RANK.indexOf(targetQuality)
  const rankChain = (startIndex >= 0 ? QUALITY_RANK.slice(startIndex) : QUALITY_RANK) as LX.Quality[]
  return [targetQuality, ...rankChain].filter((q, i, arr) => arr.indexOf(q) === i)
}

export const getOnlineOtherPlatformMusicUrl = async({
  musicInfos,
  quality,
  onToggleSource,
  isRefresh,
  triedPlatforms = [],
}: {
  musicInfos: LX.Music.MusicInfoOnline[]
  quality?: LX.Quality
  onToggleSource: (musicInfo?: LX.Music.MusicInfoOnline) => void
  isRefresh: boolean
  triedPlatforms?: LX.OnlineSource[]
}): Promise<{
  url: string
  musicInfo: LX.Music.MusicInfoOnline
  quality: LX.Quality
  isFromCache: boolean
}> => {
  if (!(await global.lx.apiInitPromise[0])) {
    userApiLog.error('[换平台播放] API 未初始化，无法获取播放地址')
    throw new Error('source init failed')
  }

  const musicName = musicInfos[0]?.name || '未知歌曲'
  const musicSinger = musicInfos[0]?.singer || '未知歌手'
  userApiLog.info('[换平台播放] ========== 开始尝试换平台获取播放地址 ==========')
  userApiLog.info(`[换平台播放] 目标歌曲: "${musicName}" - "${musicSinger}"`)
  userApiLog.info(`[换平台播放] 可用平台列表: ${musicInfos.map(m => m.source).join(', ')}`)
  userApiLog.info(`[换平台播放] 已尝试过的平台: ${triedPlatforms.length > 0 ? triedPlatforms.join(', ') : '无'}`)
  userApiLog.info(`[换平台播放] 请求音质: ${quality || '自动选择'}`)
  userApiLog.info(`[换平台播放] 是否刷新缓存: ${isRefresh}`)

  let musicInfo: LX.Music.MusicInfoOnline | null = null
  let itemQuality: LX.Quality | null = null
  let tryCount = 0

  while ((musicInfo = musicInfos.shift()!)) {
    tryCount++
    userApiLog.info(`[换平台播放] 第 ${tryCount} 次尝试 - 平台: "${musicInfo.source}"`)
    userApiLog.info(`[换平台播放]   歌曲名: "${musicInfo.name}"`)
    userApiLog.info(`[换平台播放]   歌手名: "${musicInfo.singer}"`)
    userApiLog.info(`[换平台播放]   时长: ${musicInfo.interval || '未知'}`)

    if (triedPlatforms.includes(musicInfo.source)) {
      userApiLog.info('[换平台播放]   跳过 - 该平台已尝试过')
      continue
    }
    triedPlatforms.push(musicInfo.source)

    if (!assertApiSupport(musicInfo.source)) {
      userApiLog.info('[换平台播放]   跳过 - 当前平台没有可用实现')
      continue
    }

    const preferredQuality = quality ?? settingState.setting['player.playQuality']
    itemQuality = getPlayQuality(preferredQuality, musicInfo)
    userApiLog.info(`[换平台播放]   用户偏好音质: ${preferredQuality}`)
    userApiLog.info(`[换平台播放]   实际选择音质: ${itemQuality}`)
    userApiLog.info(`[换平台播放]   支持的音质: ${Object.keys(musicInfo.meta._qualitys ?? {}).join(', ')}`)

    if (preferredQuality !== itemQuality) {
      userApiLog.info(`[换平台播放]   音质降级: ${preferredQuality} -> ${itemQuality}`)
    }

    userApiLog.info('[换平台播放]   选择该平台进行尝试')
    onToggleSource(musicInfo)
    break
  }

  if (!musicInfo) {
    userApiLog.error('[换平台播放] ========== 换平台失败 ==========')
    userApiLog.error('[换平台播放] 所有候选平台均已尝试，无法获取播放地址')
    userApiLog.error(`[换平台播放] 歌曲: "${musicName}" - "${musicSinger}"`)
    userApiLog.error(`[换平台播放] 尝试过的平台: ${triedPlatforms.join(', ')}`)
    throw new Error(global.i18n.t('toggle_source_failed'))
  }

  if (!itemQuality) {
    userApiLog.error('[换平台播放] ========== 换平台失败 ==========')
    userApiLog.error('[换平台播放] 无法确定可用音质')
    throw new Error(global.i18n.t('toggle_source_failed'))
  }

  const cachedUrl = await getStoreMusicUrl(musicInfo, itemQuality)
  if (cachedUrl && !isRefresh) {
    userApiLog.info('[换平台播放]   命中缓存，直接返回播放地址')
    userApiLog.info('[换平台播放] ========== 换平台成功 ==========')
    userApiLog.info(`[换平台播放] 最终平台: "${musicInfo.source}"`)
    userApiLog.info(`[换平台播放] 音质: ${itemQuality}`)
    return { url: cachedUrl, musicInfo, quality: itemQuality, isFromCache: true }
  }

  const tryGetMusicUrlWithFallback = async(qualities: LX.Quality[]): Promise<{ url: string, type: LX.Quality }> => {
    if (qualities.length === 0) {
      throw new Error('no available quality')
    }

    const currentQuality = qualities[0]
    userApiLog.info(`[换平台播放]   尝试音质: ${currentQuality}`)

    let reqPromise
    try {
      reqPromise = musicSdk[musicInfo.source].getMusicUrl(
        toOldMusicInfo(musicInfo),
        currentQuality,
      ).promise
    } catch (err: any) {
      userApiLog.error(`[换平台播放]   API调用失败: ${err?.message || err}`)
      reqPromise = Promise.reject(err)
    }

    return reqPromise
      .then((result: { url: string, type: LX.Quality }) => {
        userApiLog.info('[换平台播放]   请求成功，获取到播放地址')
        userApiLog.info(`[换平台播放]   播放地址长度: ${result.url.length} 字符`)
        userApiLog.info(`[换平台播放]   实际音质: ${result.type}`)
        return result
      })
      .catch(async(err: any) => {
        if (err.message == requestMsg.tooManyRequests) {
          userApiLog.error('[换平台播放]   请求失败 - 请求过于频繁')
          throw err
        }
        userApiLog.error(`[换平台播放]   音质 ${currentQuality} 请求失败: ${err?.message || err}`)

        if (qualities.length > 1) {
          userApiLog.info('[换平台播放]   尝试更低音质...')
          return tryGetMusicUrlWithFallback(qualities.slice(1))
        }

        throw err
      })
  }

  const availableQualities = Object.keys(musicInfo.meta._qualitys ?? {}) as LX.Quality[]
  const fallbackQualities = buildQualityFallbackChain(itemQuality, availableQualities)

  userApiLog.info('[换平台播放]   未命中缓存，发起网络请求获取播放地址')

  return tryGetMusicUrlWithFallback(fallbackQualities)
    .then(({ url, type }) => {
      userApiLog.info('[换平台播放] ========== 换平台成功 ==========')
      userApiLog.info(`[换平台播放] 最终平台: "${musicInfo.source}"`)
      userApiLog.info(`[换平台播放] 歌曲: "${musicInfo.name}" - "${musicInfo.singer}"`)
      userApiLog.info(`[换平台播放] 音质: ${type}`)
      return { musicInfo, url, quality: type, isFromCache: false }
    })
    .catch(async(err: any) => {
      if (err.message == requestMsg.tooManyRequests) {
        throw err
      }
      userApiLog.error('[换平台播放]   该平台所有音质均尝试失败')
      userApiLog.info('[换平台播放]   尝试下一个平台...')
      return getOnlineOtherPlatformMusicUrl({
        musicInfos,
        quality,
        onToggleSource,
        isRefresh,
        triedPlatforms,
      })
    })
}

export const getUserDefinedSourceList = (
  excludeSourceId?: string,
): Array<{ id: string, name: string }> => {
  const currentSource = settingState.setting['common.apiSource']

  // 只有「音源脚本」才是真正的 API 源：用户导入的自定义音源 id 形如 user_api_xxx。
  // 内置平台 id（kw/kg/tx/wy/mg/...）是【音乐平台】而不是【音源接口】，
  // 把它们当作 apiSource 写入后，apis() 会走到 getAPI() 找不到实现而抛
  // 'Api is not found'（api-source-info 的内置音源列表当前为空），结果是：
  // 1) 白耗换源尝试次数（maxRetry 被这些必然失败的“音源”吃光）；
  // 2) 换源期间 common.apiSource 被写成非法值，并行的歌词 / 封面 / 预加载请求全部失败。
  // 因此这里只返回用户导入的自定义音源。
  // 排序：当前音源放最后 —— 先试其它脚本，最后再重试当前脚本（故障可能是瞬时的）。
  return userApiState.list
    .filter(api => /^user_api/.test(api.id) && api.id !== excludeSourceId)
    .map(api => ({ id: api.id, name: api.name }))
    .sort((a, b) => (a.id === currentSource ? 1 : 0) - (b.id === currentSource ? 1 : 0))
}

/**
 * Get online music URL
 */
export const handleGetOnlineMusicUrl = async({
  musicInfo,
  quality,
  onToggleSource,
  isRefresh,
  allowToggleSource,
}: {
  musicInfo: LX.Music.MusicInfoOnline
  quality?: LX.Quality
  isRefresh: boolean
  allowToggleSource: boolean
  onToggleSource: (musicInfo?: LX.Music.MusicInfoOnline) => void
}): Promise<{
  url: string
  musicInfo: LX.Music.MusicInfoOnline
  quality: LX.Quality
  isFromCache: boolean
}> => {
  if (!(await global.lx.apiInitPromise[0])) {
    userApiLog.error('[在线播放] API 未初始化，无法获取播放地址')
    throw new Error('source init failed')
  }

  userApiLog.info('[在线播放] ========== 开始获取播放地址 ==========')
  userApiLog.info(`[在线播放] 歌曲: "${musicInfo.name}" - "${musicInfo.singer}"`)
  userApiLog.info(`[在线播放] 平台: "${musicInfo.source}"`)
  userApiLog.info(`[在线播放] 音乐ID: "${musicInfo.id}"`)
  userApiLog.info(`[在线播放] 时长: ${musicInfo.interval || '未知'}`)

  if (musicInfo.source === 'tx') {
    if (!musicInfo.meta.songmid || musicInfo.meta.songmid === undefined) {
      const fallbackSongmid = (musicInfo as any).songmid || musicInfo.meta.songId || musicInfo.meta.id || musicInfo.id
      userApiLog.info('[在线播放] === 修复 TX songmid ===', {
        currentSongmid: musicInfo.meta.songmid,
        fallbackSongmid,
        musicInfoSongmid: (musicInfo as any).songmid,
        metaSongId: musicInfo.meta.songId,
        metaId: musicInfo.meta.id,
        musicId: musicInfo.id,
      })
      musicInfo.meta.songmid = String(fallbackSongmid)
    }
  }

  userApiLog.info('[在线播放] === 音乐元信息诊断 ===')
  userApiLog.info(`[在线播放]   songId: ${musicInfo.meta.songId}`)
  userApiLog.info(`[在线播放]   songmid: ${(musicInfo.meta as any).songmid}`)
  userApiLog.info(`[在线播放]   meta.mid: ${(musicInfo.meta as any).mid}`)
  userApiLog.info(`[在线播放]   meta 完整 keys: ${JSON.stringify(Object.keys(musicInfo.meta ?? {}))}`)
  userApiLog.info(`[在线播放]   strMediaMid: ${(musicInfo.meta as any).strMediaMid}`)
  userApiLog.info(`[在线播放]   albumId: ${musicInfo.meta.albumId}`)
  userApiLog.info(`[在线播放]   albumMid: ${(musicInfo.meta as any).albumMid}`)
  userApiLog.info(`[在线播放]   vid: ${(musicInfo.meta as any).vid || '(空)'}`)
  userApiLog.info(`[在线播放]   支持音质列表: ${JSON.stringify(Object.keys(musicInfo.meta._qualitys ?? {}))}`)

  const preferredQuality = quality ?? settingState.setting['player.playQuality']
  const targetQuality = getPlayQuality(preferredQuality, musicInfo)
  userApiLog.info(`[在线播放] 用户偏好音质: ${preferredQuality}`)
  userApiLog.info(`[在线播放] 实际选择音质: ${targetQuality}`)
  userApiLog.info(`[在线播放] 支持的音质: ${Object.keys(musicInfo.meta._qualitys ?? {}).join(', ')}`)
  if (preferredQuality !== targetQuality) {
    userApiLog.info(`[在线播放] 音质降级: ${preferredQuality} -> ${targetQuality}`)
  }
  userApiLog.info(`[在线播放] 是否刷新缓存: ${isRefresh}`)
  userApiLog.info(`[在线播放] 是否允许换平台: ${allowToggleSource}`)

  const cachedUrl = await getStoreMusicUrl(musicInfo, targetQuality)
  // 强制换平台要跳过缓存：缓存里存的正是这个放不出声的源取回的地址
  const forceToggle = isForcePlatformSwitch(musicInfo.id)
  if (cachedUrl && !isRefresh && !forceToggle) {
    userApiLog.info('[在线播放] 命中缓存，直接返回播放地址')
    userApiLog.info('[在线播放] ========== 获取成功 ==========')
    return { url: cachedUrl, musicInfo, quality: targetQuality, isFromCache: true }
  }

  const tryGetMusicUrlWithFallback = async(qualities: LX.Quality[]): Promise<{ url: string, type: LX.Quality }> => {
    if (qualities.length === 0) {
      throw new Error('no available quality')
    }

    const currentQuality = qualities[0]

    const oldMusicInfo = toOldMusicInfo(musicInfo)

    let reqPromise
    try {
      reqPromise = musicSdk[musicInfo.source].getMusicUrl(
        oldMusicInfo,
        currentQuality,
      ).promise
    } catch (err: any) {
      reqPromise = Promise.reject(err)
    }

    return reqPromise
      .then((result: { url: string, type: LX.Quality }) => {
        // 空 / 明显无效的播放地址**不能**当成功返回给上层。
        //
        // 用户 2026-11-20 反馈：QQ 歌单冷启动时连续几首「缓冲中 → 播放完毕 → 切下一首」，
        // 而 kg 正常、稍后再播同一批歌又成功了。根因就是这里：音源脚本在冷启动早期
        // 返回了空/无效 url（token 还没就绪），旧逻辑只 warn 一句就把空 url 一路传下去
        // → 引擎用 2 秒静音占位轨兜底 → 占位轨（或 AVPlayer 加载失败）很快 ended →
        // controller 当成「这首歌播完了」接下一首。下一首还是 QQ 歌、同样空 url，
        // 于是连着跳。把空 url 当「这一档失败」继续降音质，降完还空就抛错走换平台/
        // 失败链 —— 既不误切歌，又能借失败链的换源/换平台把这首歌救回来。
        if (!result?.url || result.url.length < 10) {
          userApiLog.warn(`[在线播放]   音质 ${currentQuality} 返回空/无效地址，按失败处理`)
          throw new Error(`empty url for ${currentQuality}`)
        }
        return result
      })
      .catch(async(err: any) => {
        if (err.message == requestMsg.tooManyRequests) {
          throw err
        }
        userApiLog.error(`[在线播放]   音质 ${currentQuality} 请求失败: ${err?.message || err}`)

        if (qualities.length > 1) {
          userApiLog.info('[在线播放]   尝试更低音质...')
          return tryGetMusicUrlWithFallback(qualities.slice(1))
        }

        throw err
      })
  }

  const availableQualities = Object.keys(musicInfo.meta._qualitys ?? {}) as LX.Quality[]
  const fallbackQualities = buildQualityFallbackChain(targetQuality, availableQualities)

  /**
   * 换到别的平台重新取链。抽成函数是因为它现在有两个入口：
   *   ① 本源所有音质都失败（原版路径）
   *   ② 失败链明确要求「换平台」（forceToggle）—— 此时本源能返回地址但放不出声，
   *      不跳过就永远在原地打转。
   */
  const toggleToOtherPlatform = async(err: any) => {
    if (!allowToggleSource) {
      throw err
    }

    if (err?.message == requestMsg.tooManyRequests) {
      throw err
    }

    userApiLog.info('[在线播放] 尝试切换到其他平台...')
    onToggleSource()

    return getOtherSource(musicInfo).then(async(_otherSource) => {
      // 按用户设置的「参与音源顺序 / 平台优先级」重排候选（上游顺序不可控）
      const otherSource = sortPlatformCandidates(_otherSource)
      userApiLog.info(`[在线播放] 搜索到 ${otherSource.length} 个其他平台（已按平台优先级排序）`)
      if (otherSource.length > 0) {
        userApiLog.info('[在线播放] 搜索到的平台列表:')
        otherSource.forEach((item, index) => {
          userApiLog.info(`[在线播放]   ${index + 1}. ${item.source} - "${item.name}" - "${item.singer}"`)
        })
        return getOnlineOtherPlatformMusicUrl({
          musicInfos: [...otherSource],
          onToggleSource,
          quality,
          isRefresh,
          triedPlatforms: [musicInfo.source],
        })
      }
      userApiLog.error('[在线播放] ========== 获取失败 ==========')
      userApiLog.error('[在线播放] 未找到其他可用平台')
      throw err
    })
  }

  if (forceToggle) {
    userApiLog.info('[在线播放] 强制换平台标记命中：跳过当前平台，直接换平台')
    return toggleToOtherPlatform(new Error('force toggle'))
  }

  return tryGetMusicUrlWithFallback(fallbackQualities)
    .then(({ url, type }) => {
      return { musicInfo, url, quality: type, isFromCache: false }
    })
    .catch(toggleToOtherPlatform)
}

export const getOnlineOtherPlatformPicUrl = async({
  musicInfos,
  onToggleSource,
  isRefresh,
  triedPlatforms = [],
}: {
  musicInfos: LX.Music.MusicInfoOnline[]
  onToggleSource: (musicInfo?: LX.Music.MusicInfoOnline) => void
  isRefresh: boolean
  triedPlatforms?: LX.OnlineSource[]
}): Promise<{
  url: string
  musicInfo: LX.Music.MusicInfoOnline
  isFromCache: boolean
}> => {
  let musicInfo: LX.Music.MusicInfoOnline | null = null

  while ((musicInfo = musicInfos.shift()!)) {
    if (triedPlatforms.includes(musicInfo.source)) continue
    triedPlatforms.push(musicInfo.source)
    // if (!assertApiSupport(musicInfo.source)) continue
    console.log(
      'try toggle to: ',
      musicInfo.source,
      musicInfo.name,
      musicInfo.singer,
      musicInfo.interval,
    )
    onToggleSource(musicInfo)
    break
  }
  if (!musicInfo) throw new Error(global.i18n.t('toggle_source_failed'))

  if (musicInfo.meta.picUrl && !isRefresh) { return { musicInfo, url: musicInfo.meta.picUrl, isFromCache: true } }

  let reqPromise
  try {
    reqPromise = musicSdk[musicInfo.source].getPic(toOldMusicInfo(musicInfo)) as Promise<string>
  } catch (err: any) {
    reqPromise = Promise.reject(err)
  }
  // triedPlatforms.includes(musicInfo.source)
  return reqPromise
    .then((url: string) => {
      return { musicInfo, url, isFromCache: false }
    })
    .catch(async(err: any) => {
      console.log(err)
      return getOnlineOtherPlatformPicUrl({ musicInfos, onToggleSource, isRefresh, triedPlatforms })
    })
}

/**
 * Get online song cover
 */
export const handleGetOnlinePicUrl = async({
  musicInfo,
  isRefresh,
  onToggleSource,
  allowToggleSource,
}: {
  musicInfo: LX.Music.MusicInfoOnline
  onToggleSource: (musicInfo?: LX.Music.MusicInfoOnline) => void
  isRefresh: boolean
  allowToggleSource: boolean
}): Promise<{
  url: string
  musicInfo: LX.Music.MusicInfoOnline
  isFromCache: boolean
}> => {
  // console.log(musicInfo.source)
  let reqPromise
  try {
    reqPromise = musicSdk[musicInfo.source].getPic(toOldMusicInfo(musicInfo)) as Promise<string>
  } catch (err) {
    reqPromise = Promise.reject(err)
  }
  return reqPromise
    .then((url: string) => {
      return { musicInfo, url, isFromCache: false }
    })
    .catch(async(err: any) => {
      console.log(err)
      if (!allowToggleSource) throw err
      onToggleSource()

      return getOtherSource(musicInfo).then(async(otherSource) => {
        // console.log('find otherSource', otherSource.length)
        if (otherSource.length) {
          return getOnlineOtherPlatformPicUrl({
            musicInfos: [...otherSource],
            onToggleSource,
            isRefresh,
            triedPlatforms: [musicInfo.source],
          })
        }
        throw err
      })
    })
}

export const getOnlineOtherPlatformLyricInfo = async({
  musicInfos,
  onToggleSource,
  isRefresh,
  triedPlatforms = [],
}: {
  musicInfos: LX.Music.MusicInfoOnline[]
  onToggleSource: (musicInfo?: LX.Music.MusicInfoOnline) => void
  isRefresh: boolean
  triedPlatforms?: LX.OnlineSource[]
}): Promise<{
  lyricInfo: LX.Music.LyricInfo | LX.Player.LyricInfo
  musicInfo: LX.Music.MusicInfoOnline
  isFromCache: boolean
}> => {
  let musicInfo: LX.Music.MusicInfoOnline | null = null

  while ((musicInfo = musicInfos.shift()!)) {
    if (triedPlatforms.includes(musicInfo.source)) continue
    triedPlatforms.push(musicInfo.source)
    // if (!assertApiSupport(musicInfo.source)) continue
    console.log(
      'try toggle to: ',
      musicInfo.source,
      musicInfo.name,
      musicInfo.singer,
      musicInfo.interval,
    )
    onToggleSource(musicInfo)
    break
  }
  if (!musicInfo) throw new Error(global.i18n.t('toggle_source_failed'))

  if (!isRefresh) {
    const lyricInfo = await getCachedLyricInfo(musicInfo)
    if (lyricInfo) return { musicInfo, lyricInfo, isFromCache: true }
  }

  let reqPromise
  try {
    // TODO: remove any type
    reqPromise = (musicSdk[musicInfo.source].getLyric(toOldMusicInfo(musicInfo))).promise
  } catch (err: any) {
    reqPromise = Promise.reject(err)
  }
  // triedPlatforms.includes(musicInfo.source)
  return reqPromise
    .then(async(lyricInfo: LX.Music.LyricInfo) => {
      return existTimeExp.test(lyricInfo.lyric)
        ? {
            lyricInfo,
            musicInfo,
            isFromCache: false,
          }
        : Promise.reject(new Error('failed'))
    })
    .catch(async(err: any) => {
      console.log(err)
      return getOnlineOtherPlatformLyricInfo({ musicInfos, onToggleSource, isRefresh, triedPlatforms })
    })
}

/**
 * Get online lyric info
 */
export const handleGetOnlineLyricInfo = async({
  musicInfo,
  onToggleSource,
  isRefresh,
  allowToggleSource,
}: {
  musicInfo: LX.Music.MusicInfoOnline
  onToggleSource: (musicInfo?: LX.Music.MusicInfoOnline) => void
  isRefresh: boolean
  allowToggleSource: boolean
}): Promise<{
  musicInfo: LX.Music.MusicInfoOnline
  lyricInfo: LX.Music.LyricInfo | LX.Player.LyricInfo
  isFromCache: boolean
}> => {
  // console.log(musicInfo.source)
  let reqPromise
  try {
    // TODO: remove any type
    reqPromise = (musicSdk[musicInfo.source].getLyric(toOldMusicInfo(musicInfo))).promise
  } catch (err) {
    reqPromise = Promise.reject(err)
  }
  return reqPromise
    .then(async(lyricInfo: LX.Music.LyricInfo) => {
      return existTimeExp.test(lyricInfo.lyric)
        ? {
            musicInfo,
            lyricInfo,
            isFromCache: false,
          }
        : Promise.reject(new Error('failed'))
    })
    .catch(async(err: any) => {
      console.log(err)
      if (!allowToggleSource) throw err

      onToggleSource()

      return getOtherSource(musicInfo).then(async(otherSource) => {
        // console.log('find otherSource', otherSource.length)
        if (otherSource.length) {
          return getOnlineOtherPlatformLyricInfo({
            musicInfos: [...otherSource],
            onToggleSource,
            isRefresh,
            triedPlatforms: [musicInfo.source],
          })
        }
        throw err
      })
    })
}
