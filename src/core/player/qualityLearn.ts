import { LIST_IDS } from '@/config/constant'
import { mergeQualityTypes } from '@/core/music/qualityDetail'

/**
 * 「播过就知道」——把本次实际播放到的音质档位写回歌单里的这首歌。
 *
 * 动机：从电脑版导入的歌单（`playlist` 类型）只带最少字段，没有 `_qualitys`，
 * 于是列表里没有音质标。除了主动「刷新歌曲信息」，播放本身也是一次可靠的信息源：
 * 既然这个档位真的取到了地址并且放出声了，那这首歌在该平台就支持这个档位。
 *
 * 只补不覆盖；跳过临时列表；并且**合并写盘**——`updateListMusics` 每次都会
 * 重写整张歌单，逐首触发在上千首的歌单上会明显卡顿，所以攒 15 秒批量写一次。
 */

/** 本次会话已经学习过的 key（listId|musicId），避免反复读写 */
const learnedKeys = new Set<string>()
/** 待写盘的更新：listId → { 歌曲 id → 新 musicInfo } */
const pending = new Map<string, Map<string, LX.Music.MusicInfo>>()
let flushTimer: ReturnType<typeof setTimeout> | null = null
const FLUSH_DELAY = 15000

const flush = async() => {
  flushTimer = null
  if (!pending.size) return
  const batches = [...pending.entries()]
  pending.clear()
  const coreList = await import('@/core/list').catch(() => null)
  if (!coreList) return
  for (const [, items] of batches) {
    if (!items.size) continue
    try {
      await coreList.updateListMusics(
        [...items.entries()].map(([id, musicInfo]) => ({ id, musicInfo })),
      )
    } catch {
      // 写盘失败不影响播放
    }
  }
}

const scheduleFlush = () => {
  if (flushTimer != null) return
  flushTimer = setTimeout(() => { void flush() }, FLUSH_DELAY)
}

export const learnPlayedQuality = async(
  musicInfo: LX.Music.MusicInfo | LX.Download.ListItem | undefined,
  quality: LX.Quality | null | undefined,
  listId: string | null | undefined,
) => {
  if (!quality || !musicInfo || !listId) return
  if (!('source' in musicInfo) || musicInfo.source === 'local') return
  if (listId === LIST_IDS.TEMP || listId === LIST_IDS.DOWNLOAD) return

  const meta = (musicInfo.meta ?? {}) as any
  if (meta._qualitys?.[quality]) return

  const key = `${listId}|${musicInfo.id}`
  if (learnedKeys.has(key)) return
  learnedKeys.add(key)

  try {
    const { getListMusics } = await import('@/core/list')
    const list = await getListMusics(listId)
    const item = list.find((music) => music.id === musicInfo.id)
    if (!item) return
    const nextMeta = { ...((item.meta ?? {}) as any) }
    // 这里只知道「这一个档位」，其余档位保持原样
    const changed = mergeQualityTypes(nextMeta, { types: [], _types: { [quality]: {} } })
    if (!changed) return
    let bucket = pending.get(listId)
    if (!bucket) {
      bucket = new Map()
      pending.set(listId, bucket)
    }
    bucket.set(item.id, { ...item, meta: nextMeta })
    scheduleFlush()
  } catch {
    // 学习失败不影响播放
  }
}
