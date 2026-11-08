import { dateFormat } from './common'
import he from 'he'

export { tranditionalize as langS2T } from '@/utils/simplify-chinese-main'

export * from './common'

// https://stackoverflow.com/a/53387532
export function compareVer(currentVer: string, targetVer: string): -1 | 0 | 1 {
  // treat non-numerical characters as lower version
  // replacing them with a negative number based on charcode of each character
  const fix = (s: string) => `.${s.toLowerCase().charCodeAt(0) - 2147483647}.`

  const currentVerArr: Array<string | number> = ('' + currentVer)
    .replace(/[^0-9.]/g, fix)
    .split('.')
  const targetVerArr: Array<string | number> = ('' + targetVer).replace(/[^0-9.]/g, fix).split('.')
  let c = Math.max(currentVerArr.length, targetVerArr.length)
  for (let i = 0; i < c; i++) {
    // convert to integer the most efficient way
    currentVerArr[i] = ~~currentVerArr[i]
    targetVerArr[i] = ~~targetVerArr[i]
    if (currentVerArr[i] > targetVerArr[i]) return 1
    else if (currentVerArr[i] < targetVerArr[i]) return -1
  }
  return 0
}

export const toNewMusicInfo = (oldMusicInfo: any): LX.Music.MusicInfo | null => {
  if (!oldMusicInfo?.songmid || !oldMusicInfo.source) {
    return null
  }

  const meta: Record<string, any> = {
    songId: oldMusicInfo.songmid,
    albumName: oldMusicInfo.albumName || '',
    picUrl: oldMusicInfo.img || '',
  }
  const newInfo = {
    id: typeof oldMusicInfo.songmid === 'string' && oldMusicInfo.songmid.startsWith(`${oldMusicInfo.source}_`)
      ? oldMusicInfo.songmid
      : `${oldMusicInfo.source}_${oldMusicInfo.songmid}`,
    name: oldMusicInfo.name || '',
    alias: oldMusicInfo.alias || '',
    singer: oldMusicInfo.singer || '',
    artists: oldMusicInfo.artists || [],
    source: oldMusicInfo.source,
    interval: oldMusicInfo.interval || '',
    meta: meta as LX.Music.MusicInfoOnline['meta'],
  }

  if (oldMusicInfo.source == 'local') {
    meta.filePath = oldMusicInfo.filePath ?? oldMusicInfo.songmid ?? ''
    meta.ext = oldMusicInfo.ext ?? /\.(\w+)$/.exec(meta.filePath as string)?.[1] ?? ''
  } else {
    meta.fee = oldMusicInfo.meta?.fee
    meta.noCopyrightRcmd = oldMusicInfo.noCopyrightRcmd || oldMusicInfo.meta?.noCopyrightRcmd
    if (oldMusicInfo.originCoverType || oldMusicInfo.meta?.originCoverType) {
      meta.originCoverType = oldMusicInfo.originCoverType || oldMusicInfo.meta.originCoverType
    }
    meta.qualitys = oldMusicInfo.types || []
    meta._qualitys = oldMusicInfo._types || {}
    meta.albumId = oldMusicInfo.albumId || ''
    if ((oldMusicInfo).mixSongId) meta.mixSongId = (oldMusicInfo).mixSongId

    if (meta._qualitys && typeof meta._qualitys === 'object' && Array.isArray(meta.qualitys)) {
      if (meta._qualitys.flac32bit && !meta._qualitys.hires) {
        meta._qualitys.hires = meta._qualitys.flac32bit
        delete meta._qualitys.flac32bit

        meta.qualitys = meta.qualitys.map((quality) => {
          if (quality.type == 'flac32bit') quality.type = 'hires'
          return quality
        })
      }

      // flac24bit 与 hires 已拆分为独立音质档位，不再合并。

      if (meta._qualitys.effect && !meta._qualitys.atmos) {
        meta._qualitys.atmos = meta._qualitys.effect
        delete meta._qualitys.effect

        meta.qualitys = meta.qualitys.map((quality: any) => {
          if (quality.type == 'effect') quality.type = 'atmos'
          return quality
        })
      }

      if (meta._qualitys.effect_plus && !meta._qualitys.atmos_plus) {
        meta._qualitys.atmos_plus = meta._qualitys.effect_plus
        delete meta._qualitys.effect_plus

        meta.qualitys = meta.qualitys.map((quality: any) => {
          if (quality.type == 'effect_plus') quality.type = 'atmos_plus'
          return quality
        })
      }
    }

    switch (oldMusicInfo.source) {
      case 'kg':
        meta.hash = oldMusicInfo.hash
        newInfo.id = oldMusicInfo.songmid + '_' + oldMusicInfo.hash
        break
      case 'tx':
        meta.strMediaMid = oldMusicInfo.strMediaMid
        meta.songmid = oldMusicInfo.songmid || oldMusicInfo.songId || oldMusicInfo.id
        meta.albumMid = oldMusicInfo.albumMid
        meta.id = oldMusicInfo.songId || oldMusicInfo.id
        break
      case 'mg':
        meta.copyrightId = oldMusicInfo.copyrightId
        meta.lrcUrl = oldMusicInfo.lrcUrl
        meta.mrcUrl = oldMusicInfo.mrcUrl
        meta.trcUrl = oldMusicInfo.trcUrl
        break
      case 'bilibili':
        meta._bilibiliData = oldMusicInfo._bilibiliData
        break
    }
  }

  return newInfo
}

export const toOldMusicInfo = (minfo: LX.Music.MusicInfo): any => {
  // meta 必须兜底：搜索结果 / 备份导入 / 老歌单里都可能出现没有 meta 的条目，
  // 直接读 `minfo.meta.songId` 会在评论、歌词、下载等所有走这里的链路上抛
  // “Cannot read property 'songmid' of undefined”（真机日志实锤）。
  const meta = (minfo.meta ?? {}) as any
  // 新版 MusicInfo 的 id 可能带 `tx_` / `wy_` 前缀，而评论 / 歌曲详情接口要的是裸 id。
  // 只在完全没有 meta 的兜底路径上用到它，所以这里顺手去前缀，避免把 `tx_xxx` 当 songmid 发出去。
  const rawId = typeof minfo.id === 'string' && minfo.id.startsWith(`${minfo.source}_`)
    ? minfo.id.slice(minfo.source.length + 1)
    : minfo.id
  const oInfo: Record<string, any> = {
    name: minfo.name,
    singer: minfo.singer,
    source: minfo.source,
    songmid: meta.songmid || meta.songId || meta.id || rawId,
    interval: minfo.interval,
    albumName: meta.albumName,
    img: meta.picUrl ?? '',
    typeUrl: {},
  }
  if (minfo.source == 'local') {
    oInfo.filePath = meta.filePath
    oInfo.ext = meta.ext
    oInfo.albumId = ''
    oInfo.types = []
    oInfo._types = {}
  } else {
    oInfo.albumId = meta.albumId
    oInfo.types = meta.qualitys
    oInfo._types = meta._qualitys
    oInfo.noCopyrightRcmd = meta.noCopyrightRcmd

    switch (minfo.source) {
      case 'kg':
        oInfo.hash = meta.hash || (minfo as any).hash || ''
        break
      case 'tx':
        oInfo.strMediaMid = meta.strMediaMid || ''
        // songmid 只能是 mid，不能拿数字 songId / 带 tx_ 前缀的 id 兜底；
        // 否则 tx 评论会先走 getSongId 的 `if (songId) return songId` 分支，把错误值当 topid。
        oInfo.songmid = meta.songmid || (minfo as any).songmid || meta.strMediaMid || rawId || ''
        oInfo.albumMid = meta.albumMid || ''
        oInfo.songId = meta.id || ''
        break
      case 'mg':
        oInfo.copyrightId = meta.copyrightId
        oInfo.lrcUrl = meta.lrcUrl
        oInfo.mrcUrl = meta.mrcUrl
        oInfo.trcUrl = meta.trcUrl
        oInfo.songId = meta.songId || meta.id || ''
        break
      case 'bilibili' as any:
        oInfo._bilibiliData = meta._bilibiliData
        break
    }
  }

  return oInfo
}

/**
 * 修复2.0.0-dev.8之前以及LX Music Mod的新列表数据音质
 * @param musicInfo
 */
export const fixNewMusicInfoQuality = (musicInfo: LX.Music.MusicInfo) => {
  if (musicInfo.source == 'local') return musicInfo

  // @ts-expect-error
  if (musicInfo.meta?._qualitys?.flac32bit && !musicInfo.meta?._qualitys?.hires) {
    // @ts-expect-error
    musicInfo.meta._qualitys.hires = musicInfo.meta._qualitys.flac32bit
    // @ts-expect-error
    delete musicInfo.meta._qualitys.flac32bit

    musicInfo.meta.qualitys = musicInfo.meta.qualitys.map((quality) => {
      // @ts-expect-error
      if (quality.type == 'flac32bit') quality.type = 'hires'
      return quality
    })
  }

  // flac24bit 与 hires 已拆分为独立音质档位，不再合并。

  // @ts-expect-error
  if (musicInfo.meta?._qualitys?.effect && !musicInfo.meta?._qualitys?.atmos) {
    // @ts-expect-error
    musicInfo.meta._qualitys.atmos = musicInfo.meta._qualitys.effect
    // @ts-expect-error
    delete musicInfo.meta._qualitys.effect

    musicInfo.meta.qualitys = musicInfo.meta.qualitys.map((quality) => {
      // @ts-expect-error
      if (quality.type == 'effect') quality.type = 'atmos'
      return quality
    })
  }

  // @ts-expect-error
  if (musicInfo.meta?._qualitys?.effect_plus && !musicInfo.meta?._qualitys?.atmos_plus) {
    // @ts-expect-error
    musicInfo.meta._qualitys.atmos_plus = musicInfo.meta._qualitys.effect_plus
    // @ts-expect-error
    delete musicInfo.meta._qualitys.effect_plus

    musicInfo.meta.qualitys = musicInfo.meta.qualitys.map((quality) => {
      // @ts-expect-error
      if (quality.type == 'effect_plus') quality.type = 'atmos_plus'
      return quality
    })
  }

  return musicInfo
}

export const filterMusicList = <T extends LX.Music.MusicInfo>(list: T[]): T[] => {
  const ids = new Set<string>()
  return list.filter((s) => {
    if (!s.id || ids.has(s.id) || !s.name) return false
    if (s.singer == null) s.singer = ''
    ids.add(s.id)
    return true
  })
}

export const deduplicationList = <T extends LX.Music.MusicInfo>(list: T[]): T[] => {
  const ids = new Set<string>()
  return list.filter((s) => {
    if (ids.has(s.id)) return false
    ids.add(s.id)
    return true
  })
}

/**
 * 时间格式化
 */
export const dateFormat2 = (time: number): string => {
  let differ = Math.trunc((Date.now() - time) / 1000)
  if (differ < 60) {
    return global.i18n.t('date_format_second', { num: differ })
  } else if (differ < 3600) {
    return global.i18n.t('date_format_minute', { num: Math.trunc(differ / 60) })
  } else if (differ < 86400) {
    return global.i18n.t('date_format_hour', { num: Math.trunc(differ / 3600) })
  } else {
    return dateFormat(time)
  }
}

/**
 * 格式化播放数量
 * @param {*} num 数字
 */
export const formatPlayCount = (num: number): string => {
  if (num > 100000000) return `${Math.trunc(num / 10000000) / 10}亿`
  if (num > 10000) return `${Math.trunc(num / 1000) / 10}万`
  return String(num)
}

export const decodeName = (str: string | null = '') => {
  if (!str) return ''
  return he.decode(str)
}
