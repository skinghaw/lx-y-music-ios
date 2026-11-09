import { getBatchMusicQualityInfo as txBatchQuality } from '@/utils/musicSdk/tx/quality_detail'
import { getBatchMusicQualityInfo as kgBatchQuality } from '@/utils/musicSdk/kg/quality_detail'
import { getMusicQualityInfo as wyQuality } from '@/utils/musicSdk/wy/quality_detail'

/**
 * 查一首歌在某平台上**到底有哪些音质档位**。
 *
 * 为什么需要单独一个模块：
 *   - 各平台的「搜索」接口返回的字段并不一致。酷狗的搜索会顺手补 `_qualitys`，
 *     网易云的搜索一般也带，**QQ 音乐的搜索完全不返回音质信息** —— 只有
 *     `music.trackInfo.UniformRuleCtrl / CgiGetTrackInfo` 这个详情接口才有。
 *   - 于是「刷新歌曲信息」按歌名搜回来再合并时，QQ 的歌永远补不到音质档位，
 *     歌单里也就永远没有音质标（用户实测：刷新后「没有变化」）。
 *
 * 这里统一走各平台自己的音质明细接口拿 `_types`，结构对齐 LX 的
 * `{ types: [{type,size}], _types: { [type]: {size} } }`。
 */

export interface QualityTypes {
  types: Array<{ type: string, size: string }>
  _types: Record<string, any>
}

/** 映射表里的键可能是数字/字符串混用，统一按字符串比对 */
const lookupMap = (map: any, key: unknown): any => {
  if (!map || key == null || key === '') return null
  if (map[key as any] != null) return map[key as any]
  const target = String(key)
  for (const k of Object.keys(map)) {
    if (String(k) === target) return map[k]
  }
  return null
}

/** 从歌曲信息里取「查音质明细」要用的标识 */
const getQualityKey = (musicInfo: LX.Music.MusicInfo): string => {
  const meta = (musicInfo.meta ?? {}) as any
  switch (musicInfo.source) {
    case 'tx':
      // QQ 的详情接口吃数字 songId（不是 songmid）
      return String(meta.songId || meta.id || '').replace(/^tx_/, '')
    case 'kg':
      return String(meta.hash || meta.audioId || '').replace(/^kg_/, '')
    case 'wy':
      return String(meta.songId || meta.id || '').replace(/^wy_/, '')
    default:
      return ''
  }
}

/**
 * 返回 null 表示「这个平台查不到/不支持」，调用方保持原样即可。
 */
export const fetchQualityTypes = async(musicInfo: LX.Music.MusicInfo): Promise<QualityTypes | null> => {
  const key = getQualityKey(musicInfo)
  if (!key) return null

  try {
    switch (musicInfo.source) {
      case 'tx': {
        const map = await txBatchQuality([{ id: key }]).promise
        const info = lookupMap(map, key)
        if (!info?._types) return null
        return { types: info.types ?? [], _types: info._types }
      }
      case 'kg': {
        const map = await kgBatchQuality([key]).promise
        const info = lookupMap(map, key)
        if (!info?._types) return null
        return { types: info.types ?? [], _types: info._types }
      }
      case 'wy': {
        // 网易云这个接口把 `types / _types` 原地填进返回值，promise 只是完成信号
        const request = wyQuality(key)
        await request.requestObj.promise
        if (!request._types || !Object.keys(request._types).length) return null
        return { types: request.types as any, _types: request._types as any }
      }
      default:
        return null
    }
  } catch {
    return null
  }
}

/** 把音质档位并进 meta：**只补不覆盖**，返回是否有变化 */
export const mergeQualityTypes = (
  target: Record<string, any>,
  quality: QualityTypes | null,
): boolean => {
  if (!quality?._types) return false
  const keys = Object.keys(quality._types)
  if (!keys.length) return false

  if (!target._qualitys || typeof target._qualitys !== 'object') target._qualitys = {}
  if (!Array.isArray(target.qualitys)) target.qualitys = []
  const added: string[] = []
  for (const key of keys) {
    if (target._qualitys[key]) continue
    target._qualitys[key] = quality._types[key]
    added.push(key)
  }
  if (!added.length) return false
  // qualitys 是 LX 渲染用的「有序档位列表」：保留原有顺序，只把新档位追加进去
  const exists = new Set((target.qualitys as any[]).map(q => q?.type))
  for (const key of added) {
    if (exists.has(key)) continue
    target.qualitys.push({ type: key, size: quality._types[key]?.size ?? '' })
  }
  return true
}
