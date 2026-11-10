import { useEffect, useRef, useState } from 'react'
import {
  getCachedCoverUrl,
  fetchCoverUrl,
  getCoverLoadEpoch,
  subscribeCoverLoadResume,
} from '@/core/music/coverUrl'

/**
 * 列表项封面 URL hook。
 *
 * 优先使用歌曲自带的 meta.picUrl；为空时按需动态获取（在线接口 / 本地内嵌 /
 * 网盘封面 / qs 跨平台匹配），结果带缓存与并发限制（见 core/music/coverUrl.ts）。
 * 用于解决「cookie 歌单 / WebDAV 同步 / 备份导入的歌单列表无封面，但播放时有封面」。
 *
 * 性能相关（2026-11-10）：滚动期间 `fetchCoverUrl` 直接返回空（不排队），
 * 列表停下 120ms 后 coverUrl 模块广播一次「恢复」，这里的 epoch 变化会让
 * 所有挂载中的行重跑 effect 把封面补上。依赖里刻意不放整个 item 对象：
 * 列表原地更新行对象时引用会变，按对象做依赖等于每行多点一次请求。
 */
const useCoverUrl = (item: {
  id?: string
  source: string
  name: string
  singer: string
  meta?: { picUrl?: string | null }
}): string => {
  // 汽水(qs) 等音源自身返回的封面（meta.picUrl）通常不可用/为空，播放链路对此一律
  // 走跨平台匹配（core/music/index.ts 对 qs 强制 picUrl=null）。列表侧保持一致：
  // 忽略 meta.picUrl，统一走 getCachedCoverUrl / fetchCoverUrl（qs 会分发到 qsCover
  // 跨平台匹配），避免「列表用不可用封面加载失败、播放详情页却有封面」的不一致。
  const isCrossMatchSource = item.source === 'qs'
  const picUrl = item.meta?.picUrl ?? ''
  const [url, setUrl] = useState<string>(() =>
    isCrossMatchSource ? getCachedCoverUrl(item) : (item.meta?.picUrl ?? getCachedCoverUrl(item)),
  )

  // 用 ref 读最新对象，避免把 item 放进依赖（引用变化 ≠ 内容变化）
  const itemRef = useRef(item)
  itemRef.current = item

  const [epoch, setEpoch] = useState(getCoverLoadEpoch)
  useEffect(() => subscribeCoverLoadResume(() => { setEpoch(getCoverLoadEpoch()) }), [])

  useEffect(() => {
    const song = itemRef.current
    if (!isCrossMatchSource && picUrl) {
      setUrl(picUrl)
      return
    }
    const cached = getCachedCoverUrl(song)
    if (cached) {
      setUrl(cached)
      return
    }
    let ignore = false
    void fetchCoverUrl(song).then((pic) => {
      if (!ignore && pic) setUrl(pic)
    })
    return () => {
      ignore = true
    }
  }, [item.id, item.source, item.name, item.singer, picUrl, isCrossMatchSource, epoch])

  return url
}

export default useCoverUrl
