import { getMusicUrlInfo, getLyricInfo } from '@/core/music'
import { getNextPlayMusicInfo } from '@/core/player/player'
import { hasUrlHandoff, putUrlHandoff } from '@/core/player/urlHandoff'
import { canPreloadNext } from '@/core/player/preloadGuard'
import playerState from '@/store/player/state'
import settingState from '@/store/setting/state'
import { preloadLog } from '@/utils/preloadLog'

/**
 * 起播即预取「下一首」的播放地址（音频预加载）。
 *
 * 2026-11-16 重写，修了三处问题：
 *
 * 1) **取回来的地址被扔掉**：原来只调 `getMusicUrl` 拿个字符串就结束，而播放地址缓存
 *    `player.cacheMusicUrl` 当时默认关着 → 起播时又取一次。现在把地址 + 真实音质写进
 *    `core/player/urlHandoff`（内存交接表），`getMusicUrlInfo` 会优先命中它，
 *    切歌时省掉「取链 + 跨平台匹配 + 音质探测」。
 *
 * 2) **「失败自动再下一首」是假的**：原来 catch 里又调了一次 `getNextPlayMusicInfo()`，
 *    而这个函数没有「再往后一首」的参数 —— 每次返回的都是**同一首**，于是「换下一首」
 *    其实只是把同一首重试 5 次（还带着换源），既慢又容易触发限流。
 *    现在改成：同一首最多试 2 次（第二次 isRefresh 重取），失败就放弃，
 *    文案也改成了实话（见 lang/zh-cn.json 的 setting_play_audio_preload_desc）。
 *
 * 3) **没有竞态保护**：原来 `stopPreload()` 只把 isPreloading 置 false，在途请求继续跑，
 *    切歌后可能把「上一首的下一首」的地址/歌词写进缓存。现在用 requestId：
 *    每次 start/stop 都递增，异步回来先校验，过期结果直接丢弃。
 */

/** 每次发起/取消预加载都递增；异步各步回来校验，不匹配即作废 */
let requestId = 0
let isPreloading = false

const isStillValid = (id: number, startSongId: string) =>
  id === requestId && playerState.playMusicInfo.musicInfo?.id === startSongId

const preloadNextMusic = async(rid: number) => {
  const currentMusicInfo = playerState.playMusicInfo.musicInfo
  if (!currentMusicInfo) {
    preloadLog.info('No current music info, skipping preload')
    return
  }
  const currentSongId = currentMusicInfo.id

  try {
    const nextPlayMusicInfo = await getNextPlayMusicInfo()
    if (rid !== requestId) return
    if (!nextPlayMusicInfo) {
      preloadLog.info('No next song to preload')
      return
    }

    let currentInfo = nextPlayMusicInfo.musicInfo
    if ('progress' in currentInfo) {
      preloadLog.info('Skipping download item, not preloading')
      return
    }

    // 进度预加载（init/player/preloadNextMusic.ts）可能已经预热过这首歌
    if (hasUrlHandoff(currentInfo.id)) {
      preloadLog.info(`Already handed off: "${currentInfo.name}"`)
      return
    }

    preloadLog.info(`Target: "${currentInfo.name}" - "${currentInfo.singer}" (source: ${currentInfo.source}, id: ${currentInfo.id})`)

    // 同一首最多试 2 次：第一次正常取，第二次强制刷新（跳过地址缓存/换源记录）
    for (let attempt = 0; attempt < 2; attempt++) {
      if (rid !== requestId) return
      try {
        preloadLog.info(`Attempt ${attempt + 1}/2 for "${currentInfo.name}" from "${currentInfo.source}"`)
        const { url, quality } = await getMusicUrlInfo({
          musicInfo: currentInfo,
          isRefresh: attempt > 0,
          allowToggleSource: true,
          onToggleSource: (mInfo) => {
            if (mInfo) {
              preloadLog.info(`Source toggled to "${mInfo.source}" for "${mInfo.name}"`)
              currentInfo = mInfo
            }
          },
        })
        if (rid !== requestId) return
        // 期间用户已经切歌：这条结果对当前播放没有意义，别再写进交接表
        if (!isStillValid(rid, currentSongId)) return
        if (!url) throw new Error('empty url')
        putUrlHandoff(currentInfo.id, url, quality)
        preloadLog.info(`Success! Handoff ready for "${currentInfo.name}" (quality: ${quality ?? 'unknown'}, length: ${url.length})`)
        // 预取歌词：切歌后歌词立即就绪，避免「歌词滞后于音频」
        void getLyricInfo({ musicInfo: currentInfo, isRefresh: false }).catch(() => {})
        return
      } catch (err: any) {
        preloadLog.error(`Failed attempt ${attempt + 1} for "${currentInfo.name}": ${err?.message || err}`)
      }
    }
    preloadLog.warn('Preload failed, will fetch again on playback')
  } catch (err: any) {
    preloadLog.error(`Unexpected error: ${err?.message || err}`)
  }
}

export const startPreload = () => {
  if (!settingState.setting['player.isEnableAudioPreload']) return
  if (isPreloading) return
  isPreloading = true
  const rid = ++requestId
  // 先过「能不能预加载」这一关（开关 + 仅 WiFi）。放在异步里是因为网络类型
  // 需要向原生问一次；期间用户切歌会让 rid 失效，下面的 finally 只在自己那轮生效。
  void (async() => {
    if (!await canPreloadNext()) {
      if (rid === requestId) isPreloading = false
      return
    }
    if (rid !== requestId) return
    preloadLog.init()
    await preloadNextMusic(rid)
  })().finally(() => {
    if (rid === requestId) isPreloading = false
  })
}

/** 取消预加载：在途结果一律作废（切歌 / 暂停 / 出错时调用） */
export const stopPreload = () => {
  requestId++
  isPreloading = false
}
