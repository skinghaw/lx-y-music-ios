import { updateListMusics } from '@/core/list'
import { getPlayHistory, savePlayHistory } from '@/utils/data'
import { rememberPlatformMatch } from '@/utils/data/platformMatchCache'
import { getListMusicSync } from '@/utils/listManage'
import listState from '@/store/list/state'
import { log } from '@/utils/log'

/**
 * 换**平台**成功后的「写回」。
 *
 * 注意：这是平台（kw/kg/tx…）之间的切换，不是音源脚本切换。
 * 换音源只改 `common.apiSource`，歌还是同一首、同一个平台，不需要写回歌单。
 *
 * 问题：自动换平台只是为当前这一次播放取到了别的平台的播放地址，
 * 歌曲本身还挂在原平台上。重进 App 再播同一首，又会从原平台取链、又失败一次
 * （用户实锤：每次都要重新换源，严重的直接播不出来）。
 *
 * 做法：把换平台结果写进原歌曲的 `meta.toggleMusicInfo`，而不是替换整首歌。
 *   - 歌曲 id / 位置 / 歌单归属都不变 → 列表高亮、播放历史、播放进度全都不受影响；
 *   - 下次播放时 player.ts 的 getMusicPlayUrl 会**优先**用 toggleMusicInfo 取链
 *     （这是落雪原生「手动换源」用的同一套机制），于是不再回原平台；
 *   - 不打断当前播放：这里只改数据，不触发重新加载。
 */

/** 同一次播放里重复触发保护（取链失败重试会多次回调） */
const written = new Set<string>()

const buildToggledInfo = (
  origin: LX.Music.MusicInfo,
  toggled: LX.Music.MusicInfoOnline,
): LX.Music.MusicInfo => ({
  ...origin,
  meta: {
    ...origin.meta,
    toggleMusicInfo: toggled,
  },
}) as unknown as LX.Music.MusicInfo

/**
 * 把换平台结果写回「包含这首歌的所有歌单」与播放历史。
 * 同时写进全局换平台匹配缓存表（跨歌单/跨入口命中，可在设置里清理）。
 * @returns 实际被写回的列表数量（0 表示这首歌不在任何歌单里，例如搜索结果直接播放）
 */
export const writeBackPlatformMatch = async(
  origin: LX.Music.MusicInfo | null | undefined,
  toggled: LX.Music.MusicInfoOnline | null | undefined,
): Promise<number> => {
  if (!origin || !toggled) return 0
  // 同一平台就不算「换平台」（只是刷新了 URL）
  if (origin.source === toggled.source) return 0
  if (origin.id === toggled.id) return 0

  // ⚠️ 先写全局缓存，再走「可能失败」的歌单写回：
  // 搜索结果 / 排行榜里直接播放的歌不在任何歌单里，下面会返回 0，
  // 但「这首歌该去哪个平台」这条信息仍然值得记住 —— 用户下次再点同一首
  // 就能直接命中，不必重新搜一遍（用户 2026-11-11 明确要求）。
  rememberPlatformMatch(origin, toggled)

  const key = `${origin.id}__${toggled.id}`
  if (written.has(key)) return 0
  written.add(key)
  if (written.size > 300) written.clear()

  const next = buildToggledInfo(origin, toggled)
  let count = 0

  const listIds = [
    listState.defaultList.id,
    listState.loveList.id,
    ...listState.userList.map(item => item.id),
  ]

  for (const listId of listIds) {
    try {
      const musics = getListMusicSync(listId)
      if (!musics.some(item => item.id === origin.id)) continue
      await updateListMusics([{ id: listId, musicInfo: next }])
      count++
    } catch (err: any) {
      log.warn(`[platformMatchWriteBack] 写回歌单 ${listId} 失败: ${err?.message ?? err}`)
    }
  }

  // 播放历史里也补一份，否则从「最近播放」再点进来仍然走原平台
  try {
    const history = await getPlayHistory()
    let changed = false
    const nextHistory = history.map((item) => {
      if (item.musicInfo.id !== origin.id) return item
      changed = true
      return { ...item, musicInfo: next }
    })
    if (changed) await savePlayHistory(nextHistory)
  } catch (err: any) {
    log.warn(`[platformMatchWriteBack] 写回播放历史失败: ${err?.message ?? err}`)
  }

  if (count) log.info(`[platformMatchWriteBack] ${origin.name}: ${origin.source} → ${toggled.source}，写回 ${count} 个歌单`)
  return count
}
