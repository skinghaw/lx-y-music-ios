import { useCallback, useEffect, useRef } from 'react'
import { filterList, getHotComment } from './utils'
import List, { type ListType } from './components/List'
import { type CommentFloorActions } from './components/CommentFloor'
const limit = 15

export default ({
  musicInfo,
  onUpdateTotal,
  onUpdateSource,
  actions,
  refreshKey,
}: {
  musicInfo: LX.Music.MusicInfoOnline
  onUpdateTotal: (total: number) => void
  /** 上报实际取到评论的平台：跨平台回退后可能不同于歌曲所在平台 */
  onUpdateSource?: (source: LX.OnlineSource) => void
  actions?: CommentFloorActions
  refreshKey?: number
}) => {
  // const [isLoading, setIsLoading] = useState(false)
  const listRef = useRef<ListType>(null)
  const listInfo = useRef({
    page: 1,
    total: 0,
    maxPage: 1,
    isEnd: false,
    isLoading: false,
    isLoadError: false,
  })
  const handleGetComment = async(musicInfo: LX.Music.MusicInfoOnline, page: number) => {
    // setIsLoading(true)
    listInfo.current.isLoading = true
    return getHotComment(musicInfo, page, limit)
      .then((commentInfo) => {
        listInfo.current.page = page
        listInfo.current.isLoading = false
        // setIsLoading(false)
        if (listInfo.current.isLoadError) {
          listInfo.current.isLoadError = false
        }
        return commentInfo
      })
      .catch(async(err) => {
        console.log(err)
        if (err.message != '取消请求') {
          listInfo.current.isLoading = false
          // setIsLoading(false)
          listInfo.current.isLoadError = true
        }
        throw err
      })
  }
  const updateStatus = () => {
    if (listInfo.current.isLoadError) {
      listRef.current?.setStatus('error')
    } else if (listInfo.current.isEnd) {
      listRef.current?.setStatus('end')
    } else if (!listInfo.current.isLoading) {
      listRef.current?.setStatus('idle')
    }
  }
  const handleListLoadMore = () => {
    if (listInfo.current.isLoading || listInfo.current.isEnd) return
    const list = listRef.current?.getList() ?? []
    const page = list.length ? listInfo.current.page + 1 : 1
    listRef.current?.setStatus('loading')
    void handleGetComment(musicInfo, page)
      .then(({ comments, source }) => {
        let isEnd = page >= listInfo.current.maxPage
        if (listInfo.current.isEnd != isEnd) listInfo.current.isEnd = isEnd
        listRef.current?.setList(filterList([...listRef.current.getList(), ...comments]))
        onUpdateSource?.(source)
      })
      .finally(updateStatus)
      .catch(() => { /* 失败状态已由 updateStatus 呈现 */ })
  }

  const handleListRefresh = useCallback(() => {
    listRef.current?.setStatus('refreshing')
    void handleGetComment(musicInfo, 1)
      .then(({ comments, maxPage, total, source }) => {
        listInfo.current.total = total
        listInfo.current.maxPage = maxPage
        onUpdateTotal(total)
        let isEnd = maxPage === 1
        if (listInfo.current.isEnd != isEnd) listInfo.current.isEnd = isEnd
        listRef.current?.setList(filterList(comments))
        onUpdateSource?.(source)
      })
      .finally(updateStatus)
      .catch(() => { /* 失败状态已由 updateStatus 呈现 */ })
  }, [musicInfo, onUpdateTotal, onUpdateSource])

  const handleShowComment = useCallback((musicInfo: LX.Music.MusicInfoOnline) => {
    // 不再在这里判断「当前平台有没有评论」：没有评论能力的平台会由
    // crossSource 回退到同曲的其他平台；这里直接 return 会让列表永久停在「加载中」
    if (!musicInfo.id) return
    listInfo.current.page = 1
    listInfo.current.total = 0
    listInfo.current.maxPage = 1
    listInfo.current.isEnd = false
    listInfo.current.isLoading = false
    listInfo.current.isLoadError = false
    listRef.current?.setList([])
    listRef.current?.setStatus('loading')
    void handleGetComment(musicInfo, 1).then(({ comments, maxPage, total, source }) => {
      listInfo.current.total = total
      listInfo.current.maxPage = maxPage
      onUpdateTotal(total)
      onUpdateSource?.(source)
      let isEnd = maxPage === 1
      if (listInfo.current.isEnd != isEnd) listInfo.current.isEnd = isEnd
      setTimeout(() => {
        listRef.current?.setList(filterList(comments))
        setTimeout(updateStatus, 300)
      }, 300)
    })
      // 首屏失败原先没有兜底：handleGetComment 内部 catch 后 rethrow，
      // 这里只挂了 then → 状态永远停在 loading。补上 finally 让列表显示「加载失败」。
      .finally(updateStatus)
      .catch(() => { /* 失败状态已由 updateStatus 呈现 */ })
  }, [onUpdateTotal, onUpdateSource])

  useEffect(() => {
    handleShowComment(musicInfo)
  }, [handleShowComment, musicInfo])

  // Force refresh when refreshKey changes (after send/delete)
  const isFirstRender = useRef(true)
  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false
      return
    }
    handleListRefresh()
  }, [refreshKey, handleListRefresh])

  return <List ref={listRef} onLoadMore={handleListLoadMore} onRefresh={handleListRefresh} actions={actions} />
}
