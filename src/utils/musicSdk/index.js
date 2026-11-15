import kw from './kw'
import kg from './kg'
import tx from './tx'
import wy from './wy'
import mg from './mg'
import bilibili from './bilibili'
import git from './git'
import qishui from './qishui'
// import yt from './yt'
import { supportQuality } from './api-source'
import { versionChars } from './versionChars'

const sources = {
  sources: [
    {
      name: '酷我音乐',
      id: 'kw',
    },
    {
      name: '酷狗音乐',
      id: 'kg',
    },
    {
      name: 'QQ音乐',
      id: 'tx',
    },
    {
      name: '网易音乐',
      id: 'wy',
    },
    {
      name: '咪咕音乐',
      id: 'mg',
    },
    {
      name: '哔哩哔哩',
      id: 'bilibili',
    },
    // 已下线的平台入口（用户要求移除，2026-10-16）：git = Gitcode、qs = 汽水音乐。
    // 从本枚举数组里拿掉后，所有「平台入口」自动消失：推荐页平台按钮、歌单页平台胶囊、
    // 榜单页、搜索/热搜平台、搜索设置「启用搜索平台」、列表设置「推荐页平台按钮排序」。
    // SDK 与 registry（git, / qs: qishui,）保留：老歌单、老链接里的歌仍能取链播放 ——
    // 播放取链走 musicSdk[source]，与本枚举数组无关。
    // {
    //   name: 'Gitcode',
    //   id: 'git',
    // },
    // {
    //   name: '汽水音乐',
    //   id: 'qs',
    // },
    // {
    //   name: 'YouTube',
    //   id: 'yt',
    // },
  ],
  kw,
  kg,
  tx,
  wy,
  mg,
  bilibili,
  git,
  qs: qishui,
  // yt,
}

const musicSdk = {
  ...sources,
  supportQuality,
}

export default musicSdk

export const init = () => {
  const tasks = []
  for (let source of sources.sources) {
    let sm = sources[source.id]
    sm && sm.init && tasks.push(sm.init())
  }
  return Promise.all(tasks)
}

// 给单平台搜索加超时兜底：部分平台的搜索请求没有内置 timeout，挂起时
// Promise.all 永远不 settle，会连带卡死依赖 searchMusic 的跨平台匹配
// （歌单/排行榜封面逐首匹配、播放匹配等）。超时后按失败处理（返回 null）。
const withSearchTimeout = (promise, ms = 10000) => {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms)
    promise.then(
      (v) => { clearTimeout(timer); resolve(v) },
      () => { clearTimeout(timer); resolve(null) },
    )
  })
}

export const searchMusic = async({ name, singer, source: s, limit = 25 }) => {
  const trimStr = (str) => (typeof str == 'string' ? str.trim() : str)
  const musicName = trimStr(name)
  const tasks = []
  const excludeSource = ['xm', 'git', 'bilibili']
  // 参与「搜索 / 跨平台匹配」的源 = 平台入口枚举 + 汽水。
  // 汽水不在 `sources.sources` 里（它的平台入口是用户主动下线的），但搜索和换源要能用，
  // 见 store/search/music/state.ts 的说明；这里按 id 展开，避免把汽水加回入口枚举。
  const searchSourceIds = sources.sources.map((item) => item.id)
  if (sources.qs && sources.qs.musicSearch) searchSourceIds.push('qs')
  for (const sourceId of searchSourceIds) {
    if (!sources[sourceId]?.musicSearch || sourceId == s || excludeSource.includes(sourceId)) { continue }
    tasks.push(
      withSearchTimeout(
        sources[sourceId].musicSearch.search(`${musicName} ${singer || ''}`.trim(), 1, limit),
      ),
    )
  }
  return (await Promise.all(tasks)).filter((s) => s)
}

/**
 * 跨平台「找同一首歌」——**逐行移植 lx-music-desktop** 的
 * `src/renderer/utils/musicSdk/index.js` → `findMusic`。
 *
 * 为什么必须照抄桌面版：
 *   移动端旧实现比桌面版少了两道关键闸门，于是「换源」经常换到另一首歌：
 *     1) 没有 `versionChars` 版本词校验 → 「晴天」会匹配到「晴天 (Live)」「晴天-伴奏」
 *        「晴天 (DJ版)」；
 *     2) 末了两级兜底是「歌名包含（不看歌手）」和「直接返回第一个搜索结果」——
 *        名字只要沾一点边就当成同一首，最坏情况就是随便播一首别的歌。
 *        桌面版**从不做这种兜底**，宁可返回空。
 *
 * 判定顺序（每个平台只挑一首，全部不满足就返回 null）：
 *   ① 时长必须相近（±5 秒；任一侧未知时放行）
 *   ② 歌名完全相等 + 歌手包含
 *   ③ 歌手完全相等 + 歌名包含（且版本词一致）
 *   ④ 专辑相等 + 歌手包含 + 歌名包含（且版本词一致）
 * 之后把所有平台的入选结果按「匹配强度」排序，供上层逐个尝试。
 */
export const findMusic = async(musicInfo) => {
  const { name, singer, albumName, interval, source: s } = musicInfo
  // 汽水**不参与**这里的自动匹配（2026-11-16 回滚点）：
  // findMusic 是「自动换源 / 换平台 / 失败兜底」挑候选的唯一入口，而汽水没有明文
  // 播放地址（只有元数据 + 试听片段），它作为候选被选中后只能再走一遍跨平台匹配，
  // 结果是「卡在缓冲中来回换」而不是出声。汽水只保留在用户主动的两个入口：
  // 搜索页页签、播放页「换源」面板列表（那里是展示候选，不是自动决策）。
  const lists = (await searchMusic({ name, singer, source: s, limit: 25 }))
    .filter((item) => item?.source !== 'qs')

  const singersRxp = /、|&|;|；|\/|,|，|\|/
  const sortSingle = (singer) => singersRxp.test(singer)
    ? singer.split(singersRxp).sort((a, b) => a.localeCompare(b)).join('、')
    : (singer || '')
  const sortMusic = (arr, callback) => {
    const tempResult = []
    for (let i = arr.length - 1; i > -1; i--) {
      const item = arr[i]
      if (callback(item)) {
        delete item.fSinger
        delete item.fMusicName
        delete item.fAlbumName
        delete item.fInterval
        tempResult.push(item)
        arr.splice(i, 1)
      }
    }
    tempResult.reverse()
    return tempResult
  }
  const getIntv = (interval) => {
    if (!interval) return 0
    const intvArr = String(interval).split(':')
    let intv = 0
    let unit = 1
    while (intvArr.length) {
      intv += parseInt(intvArr.pop()) * unit
      unit *= 60
    }
    return intv
  }
  const trimStr = (str) => typeof str == 'string' ? str.trim() : (str || '')
  const filterStr = (str) => typeof str == 'string'
    ? str.replace(/\s|'|\.|,|，|&|"|、|\(|\)|（|）|`|~|-|<|>|\||\/|\]|\[|!|！/g, '')
    : String(str || '')
  const fMusicName = filterStr(name).toLowerCase()
  const fSinger = filterStr(sortSingle(singer)).toLowerCase()
  const fAlbumName = filterStr(albumName).toLowerCase()
  const fInterval = getIntv(interval)

  // 时长：任一侧为 0（未知）时放行；都有值时要求相差不超过 5 秒
  const isEqualsInterval = (intv) => Math.abs((fInterval || intv) - (intv || fInterval)) <= 5
  // 版本词必须「同有同无」：目标没有 Live，候选带 live 就不算同一首
  const isEqualsVersionMusicNameChar = (name) => {
    for (const char of versionChars) {
      if (name.includes(char) !== fMusicName.includes(char)) return false
    }
    return true
  }
  const isIncludesName = (name) => (fMusicName.includes(name) || name.includes(fMusicName)) &&
    isEqualsVersionMusicNameChar(name)
  const isIncludesSinger = (singer) => fSinger ? (fSinger.includes(singer) || singer.includes(fSinger)) : true
  const isEqualsAlbum = (album) => fAlbumName ? fAlbumName == album : true

  const result = lists.map(source => {
    for (const item of source.list) {
      item.name = trimStr(item.name)
      item.singer = trimStr(item.singer)
      item.fSinger = filterStr(sortSingle(item.singer).toLowerCase())
      item.fMusicName = filterStr(String(item.name ?? '').toLowerCase())
      item.fAlbumName = filterStr(String(item.albumName ?? '').toLowerCase())
      item.fInterval = getIntv(item.interval)
      if (!isEqualsInterval(item.fInterval)) {
        item.name = null
        continue
      }
      // ② 歌名完全相等（版本词自然一致）+ 歌手包含
      if (item.fMusicName == fMusicName && isIncludesSinger(item.fSinger)) return item
    }
    for (const item of source.list) {
      if (item.name == null) continue
      // ③ 歌手完全相等 + 歌名包含（版本词一致）
      if (item.fSinger == fSinger && isIncludesName(item.fMusicName)) return item
    }
    for (const item of source.list) {
      if (item.name == null) continue
      // ④ 专辑相等 + 歌手包含 + 歌名包含（版本词一致）
      if (isEqualsAlbum(item.fAlbumName) && isIncludesSinger(item.fSinger) && isIncludesName(item.fMusicName)) return item
    }
    // 都不满足：这个平台没有同一首歌。**不再退回「第一个结果」**。
    return null
  }).filter(s => s)

  const newResult = []
  if (result.length) {
    newResult.push(...sortMusic(result, item => item.fSinger == fSinger && item.fMusicName == fMusicName && item.interval == interval))
    newResult.push(...sortMusic(result, item => item.fMusicName == fMusicName && item.fSinger == fSinger && item.fAlbumName == fAlbumName))
    newResult.push(...sortMusic(result, item => item.fSinger == fSinger && item.fMusicName == fMusicName))
    newResult.push(...sortMusic(result, item => item.fMusicName == fMusicName && item.interval == interval))
    newResult.push(...sortMusic(result, item => item.fSinger == fSinger && item.interval == interval))
    newResult.push(...sortMusic(result, item => item.interval == interval))
    newResult.push(...sortMusic(result, item => item.fMusicName == fMusicName))
    newResult.push(...sortMusic(result, item => item.fSinger == fSinger))
    newResult.push(...sortMusic(result, item => item.fAlbumName == fAlbumName))
    for (const item of result) {
      delete item.fSinger
      delete item.fMusicName
      delete item.fAlbumName
      delete item.fInterval
    }
    newResult.push(...result)
  }

  if (typeof console !== 'undefined') {
    console.log(`[在线匹配] "${name}" - "${singer}" (${interval || '?'}) → 命中 ${newResult.length} 个平台` +
      (newResult.length ? '：' + newResult.map(m => `${m.source}:"${m.name}"`).join(' / ') : ''))
  }
  return newResult
}
