import { memo, useMemo, useEffect, useRef, useState, useCallback } from 'react'
import { View, TouchableOpacity, Alert, KeyboardAvoidingView, Platform } from 'react-native'
import PagerView, { type PagerViewOnPageSelectedEvent } from 'react-native-pager-view'
import { Icon } from '@/components/common/Icon'
import { createStyle, toast } from '@/utils/tools'
import { useTheme } from '@/store/theme/hook'
import Text from '@/components/common/Text'
import { useI18n } from '@/lang'
import { COMPONENT_IDS } from '@/config/constant'
import { setComponentId } from '@/core/common'
import PageContent from '@/components/common/PageContent'
import LandscapeCentered from '@/components/layout/LandscapeCentered'
import { useHorizontalMode } from '@/utils/hooks'
import playerState from '@/store/player/state'
import { scaleSizeH } from '@/utils/pixelRatio'
import { BorderWidths } from '@/theme'
import settingState from '@/store/setting/state'
import userState from '@/store/user/state'
import CommentNew from './CommentNew'
import CommentHot from './CommentHot'
import Header from './components/Header'
import CommentInput, { type CommentInputType, type ReplyInfo } from './components/CommentInput'
import { sendComment, replyComment, deleteComment, type Comment } from './utils'
import { switchNextCommentTarget } from './crossSource'

type ActiveId = 'hot' | 'new'

const BAR_HEIGHT = scaleSizeH(34)

const HeaderItem = ({
  id,
  label,
  isActive,
  onPress,
}: {
  id: ActiveId
  label: string
  isActive: boolean
  onPress: (id: ActiveId) => void
}) => {
  const theme = useTheme()
  // console.log(theme)
  const components = useMemo(
    () => (
      <TouchableOpacity
        style={styles.tabBtn}
        onPress={() => {
          !isActive && onPress(id)
        }}
      >
        <Text color={isActive ? theme['c-primary-font-active'] : theme['c-font']}>{label}</Text>
      </TouchableOpacity>
    ),
    [isActive, theme, label, onPress, id],
  )

  return components
}

const HotCommentPage = memo(
  ({
    activeId,
    forceRender,
    musicInfo,
    onUpdateTotal,
    onUpdateSource,
    actions,
    refreshKey,
  }: {
    activeId: ActiveId
    /** 横屏分栏时两栏同时可见，需强制渲染（不受 activeId 懒加载限制） */
    forceRender?: boolean
    musicInfo: LX.Music.MusicInfoOnline
    onUpdateTotal: (total: number) => void
    onUpdateSource?: (source: LX.OnlineSource) => void
    actions?: any
    refreshKey?: number
  }) => {
    const initedRef = useRef(false)
    const comment = useMemo(
      () => <CommentHot musicInfo={musicInfo} onUpdateTotal={onUpdateTotal} onUpdateSource={onUpdateSource} actions={actions} refreshKey={refreshKey} />,
      [musicInfo, onUpdateTotal, onUpdateSource, actions, refreshKey],
    )
    switch (activeId) {
      case 'hot':
        if (!initedRef.current) initedRef.current = true
        return comment
      default:
        return forceRender || initedRef.current ? comment : null
    }
  },
)

const NewCommentPage = memo(
  ({
    activeId,
    forceRender,
    musicInfo,
    onUpdateTotal,
    onUpdateSource,
    actions,
    refreshKey,
  }: {
    activeId: ActiveId
    /** 横屏分栏时两栏同时可见，需强制渲染（不受 activeId 懒加载限制） */
    forceRender?: boolean
    musicInfo: LX.Music.MusicInfoOnline
    onUpdateTotal: (total: number) => void
    onUpdateSource?: (source: LX.OnlineSource) => void
    actions?: any
    refreshKey?: number
  }) => {
    const initedRef = useRef(false)
    const comment = useMemo(
      () => <CommentNew musicInfo={musicInfo} onUpdateTotal={onUpdateTotal} onUpdateSource={onUpdateSource} actions={actions} refreshKey={refreshKey} />,
      [musicInfo, onUpdateTotal, onUpdateSource, actions, refreshKey],
    )
    switch (activeId) {
      case 'new':
        if (!initedRef.current) initedRef.current = true
        return comment
      default:
        return forceRender || initedRef.current ? comment : null
    }
  },
)

const TABS = ['hot', 'new'] as const
const getMusicInfo = (musicInfo: LX.Player.PlayMusic | null) => {
  if (!musicInfo) return null
  return 'progress' in musicInfo ? musicInfo.metadata.musicInfo : musicInfo
}
export default memo(({ componentId }: { componentId: string }) => {
  const pagerViewRef = useRef<PagerView>(null)
  // 横屏（iPad / 手机横屏）下热门与最新评论并排分栏，避免只在中间条带滑动切换
  const isHorizontal = useHorizontalMode()
  const [activeId, setActiveId] = useState<ActiveId>('hot')
  const [musicInfo, setMusicInfo] = useState<LX.Music.MusicInfo | null>(
    getMusicInfo(playerState.playMusicInfo.musicInfo),
  )
  const t = useI18n()
  const theme = useTheme()
  const [total, setTotal] = useState({ hot: 0, new: 0 })
  const commentInputRef = useRef<CommentInputType>(null)
  const [isSending, setIsSending] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  /** 实际取到评论的平台：跨平台回退后可能不同于歌曲所在平台 */
  const [actualSource, setActualSource] = useState<LX.OnlineSource | null>(null)
  const [isSwitching, setIsSwitching] = useState(false)

  // 发送 / 回复 / 删除只实现了网易云；若当前显示的确实是其他平台的评论，
  // 输入框没有意义（发出去的评论也归不到那首歌上）
  const isWyLoggedIn = useMemo(() => {
    const cookie = settingState.setting['common.wy_cookie']
    const source = actualSource ?? musicInfo?.source
    return !!(cookie && musicInfo && source === 'wy')
  }, [musicInfo, actualSource])

  const currentUid = useMemo(() => {
    return userState.wy_uid
  }, [])

  useEffect(() => {
    setComponentId(COMPONENT_IDS.comment, componentId)
  }, [componentId])

  const tabs = useMemo(() => {
    return [
      { id: TABS[0], label: t('comment_tab_hot', { total: total.hot ? `(${total.hot})` : '' }) },
      { id: TABS[1], label: t('comment_tab_new', { total: total.new ? `(${total.new})` : '' }) },
    ] as const
  }, [total, t])

  const toggleTab = useCallback((id: ActiveId) => {
    setActiveId(id)
    pagerViewRef.current?.setPage(TABS.findIndex((tab) => tab == id))
  }, [])

  const onPageSelected = useCallback(({ nativeEvent }: PagerViewOnPageSelectedEvent) => {
    setActiveId(TABS[nativeEvent.position])
  }, [])

  const refreshComment = useCallback(() => {
    if (!playerState.playMusicInfo.musicInfo) return
    let playerMusicInfo = playerState.playMusicInfo.musicInfo
    if ('progress' in playerMusicInfo) playerMusicInfo = playerMusicInfo.metadata.musicInfo

    if (musicInfo && musicInfo.id == playerMusicInfo.id) {
      toast(t('comment_refresh', { name: musicInfo.name }))
      return
    }
    setMusicInfo(playerMusicInfo)
  }, [musicInfo, t])

  const setHotTotal = useCallback((total: number) => {
    setTotal((totalInfo) => ({ ...totalInfo, hot: total }))
  }, [])
  const setNewTotal = useCallback((total: number) => {
    setTotal((totalInfo) => ({ ...totalInfo, new: total }))
  }, [])

  /** 列表上报实际平台（自动回退或手动切换后会变化） */
  const handleUpdateSource = useCallback((source: LX.OnlineSource) => {
    setActualSource((prev) => (prev === source ? prev : source))
  }, [])

  /**
   * 手动换平台：按「平台优先级」在候选链里轮换。
   * 首次调用会触发一次同曲搜索（耗时不定），所以先提示再异步进行。
   */
  const handleSwitchSource = useCallback(() => {
    if (!musicInfo || isSwitching) return
    setIsSwitching(true)
    toast(t('comment_switch_source_loading'))
    void switchNextCommentTarget(musicInfo as LX.Music.MusicInfoOnline)
      .then((target) => {
        if (!target) {
          toast(t('comment_switch_source_none'))
          return
        }
        setActualSource(target.source)
        setRefreshKey((key) => key + 1)
        toast(t('comment_source_switched', {
          source: t(`source_alias_${target.source}` as any),
        }))
      })
      .catch(() => {
        toast(t('comment_switch_source_failed'))
      })
      .finally(() => {
        setIsSwitching(false)
      })
  }, [musicInfo, isSwitching, t])

  // Comment action handlers
  const handleReply = useCallback((comment: Comment) => {
    commentInputRef.current?.setReplyInfo({
      commentId: String(comment.id),
      userName: comment.userName,
    })
  }, [])

  const handleDelete = useCallback((comment: Comment) => {
    if (!musicInfo || musicInfo.source !== 'wy') return
    const songmid = String(musicInfo.meta.songId)
    Alert.alert(
      t('comment_delete_confirm_title' as any),
      t('comment_delete_confirm_msg' as any),
      [
        { text: t('cancel'), style: 'cancel' },
        {
          text: t('confirm'),
          style: 'destructive',
          onPress: () => {
            deleteComment(songmid, String(comment.id))
              .then(() => {
                toast(t('comment_delete_success' as any))
                // Delay refresh to allow server to propagate the deletion
                setTimeout(() => { setRefreshKey(k => k + 1) }, 1500)
              })
              .catch((err: any) => {
                console.error('Delete comment failed:', err)
                toast(t('comment_delete_failed' as any))
              })
          },
        },
      ],
    )
  }, [musicInfo, t])

  const canDeleteComment = useCallback((comment: Comment) => {
    if (!currentUid) return false
    return String(comment.userId) === String(currentUid)
  }, [currentUid])

  const handleSendComment = useCallback((content: string, replyInfo: ReplyInfo | null) => {
    if (!musicInfo || musicInfo.source !== 'wy') return
    const songmid = String(musicInfo.meta.songId)
    setIsSending(true)

    const promise = replyInfo
      ? replyComment(songmid, content, replyInfo.commentId)
      : sendComment(songmid, content)

    promise
      .then(() => {
        toast(t((replyInfo ? 'comment_reply_success' : 'comment_send_success') as any))
        // Delay refresh to allow server to propagate the new comment
        setTimeout(() => { setRefreshKey(k => k + 1) }, 1500)
      })
      .catch((err: any) => {
        console.error('Send comment failed:', err)
        toast(t((replyInfo ? 'comment_reply_failed' : 'comment_send_failed') as any))
      })
      .finally(() => {
        setIsSending(false)
      })
  }, [musicInfo, t])

  const commentActions = useMemo(() => {
    if (!isWyLoggedIn) return undefined
    return {
      showActions: true,
      onReply: handleReply,
      onDelete: handleDelete,
      canDelete: canDeleteComment,
    }
  }, [isWyLoggedIn, handleReply, handleDelete, canDeleteComment])

  const commentComponent = useMemo(() => {
    return (
      // 键盘规避：输入框固定在页面底部，不规避时软键盘会完全盖住输入框与发送按钮
      <KeyboardAvoidingView
        style={styles.container}
        behavior={Platform.OS == 'ios' ? 'padding' : undefined}
      >
        <View
          style={{
            ...styles.tabHeader,
            borderBottomColor: theme['c-border-background'],
            height: BAR_HEIGHT,
          }}
        >
          <View style={styles.left}>
            {isHorizontal
              // 横屏：两栏同时可见，标题各占一半替代 Tab 切换
              ? (
                <>
                  <View style={styles.paneTitle}>
                    <Text color={theme['c-primary-font-active']}>{tabs[0].label}</Text>
                  </View>
                  <View style={styles.paneTitle}>
                    <Text color={theme['c-primary-font-active']}>{tabs[1].label}</Text>
                  </View>
                </>
                )
              : tabs.map(({ id, label }) => (
                <HeaderItem
                  id={id}
                  label={label}
                  key={id}
                  isActive={activeId == id}
                  onPress={toggleTab}
                />
              ))}
          </View>
          <View style={styles.rightBar}>
            {actualSource
              ? (
                <TouchableOpacity
                  onPress={handleSwitchSource}
                  disabled={isSwitching}
                  style={styles.sourceBtn}
                >
                  <Text size={12} color={theme['c-600']} numberOfLines={1}>
                    {isSwitching
                      ? t('comment_switch_source_short')
                      : t(`source_alias_${actualSource}` as any)}
                  </Text>
                </TouchableOpacity>
                )
              : null}
            <TouchableOpacity onPress={refreshComment} style={{ ...styles.btn, width: BAR_HEIGHT }}>
              <Icon name="available_updates" size={20} color={theme['c-600']} />
            </TouchableOpacity>
          </View>
        </View>
        {actualSource && musicInfo && musicInfo.source !== actualSource
          ? (
            <View style={[styles.fallbackBar, { backgroundColor: theme['c-primary-light-100-alpha-300'] }]}>
              <Text size={11} color={theme['c-600']} numberOfLines={1}>
                {t('comment_source_fallback', {
                  source: t(`source_alias_${actualSource}` as any),
                })}
              </Text>
            </View>
            )
          : null}
        {isHorizontal
          // 横屏分栏：热门 / 最新并排，充分利用 iPad 横向空间
          ? (
            <View style={styles.splitContainer}>
              <View style={styles.splitPane}>
                <HotCommentPage
                  activeId="hot"
                  forceRender
                  musicInfo={musicInfo as LX.Music.MusicInfoOnline}
                  onUpdateTotal={setHotTotal}
                  onUpdateSource={handleUpdateSource}
                  actions={commentActions}
                  refreshKey={refreshKey}
                />
              </View>
              <View style={{ ...styles.splitDivider, backgroundColor: theme['c-border-background'] }} />
              <View style={styles.splitPane}>
                <NewCommentPage
                  activeId="new"
                  forceRender
                  musicInfo={musicInfo as LX.Music.MusicInfoOnline}
                  onUpdateTotal={setNewTotal}
                  onUpdateSource={handleUpdateSource}
                  actions={commentActions}
                  refreshKey={refreshKey}
                />
              </View>
            </View>
            )
          : (
            <PagerView
              ref={pagerViewRef}
              onPageSelected={onPageSelected}
              // onPageScrollStateChanged={onPageScrollStateChanged}
              style={styles.pagerView}
            >
              <View collapsable={false} style={styles.pageStyle}>
                <HotCommentPage
                  activeId={activeId}
                  musicInfo={musicInfo as LX.Music.MusicInfoOnline}
                  onUpdateTotal={setHotTotal}
                  onUpdateSource={handleUpdateSource}
                  actions={commentActions}
                  refreshKey={refreshKey}
                />
              </View>
              <View collapsable={false} style={styles.pageStyle}>
                <NewCommentPage
                  activeId={activeId}
                  musicInfo={musicInfo as LX.Music.MusicInfoOnline}
                  onUpdateTotal={setNewTotal}
                  onUpdateSource={handleUpdateSource}
                  actions={commentActions}
                  refreshKey={refreshKey}
                />
              </View>
            </PagerView>
            )}
        {isWyLoggedIn ? (
          <CommentInput
            ref={commentInputRef}
            onSend={handleSendComment}
            disabled={isSending}
          />
        ) : null}
      </KeyboardAvoidingView>
    )
  }, [
    activeId,
    musicInfo,
    onPageSelected,
    refreshComment,
    refreshKey,
    setHotTotal,
    setNewTotal,
    tabs,
    theme,
    toggleTab,
    isWyLoggedIn,
    handleSendComment,
    isSending,
    commentActions,
    isHorizontal,
    actualSource,
    isSwitching,
    handleUpdateSource,
    handleSwitchSource,
    t,
  ])

  return (
    <PageContent>
      {musicInfo == null ? null : (
        <LandscapeCentered>
          <Header musicInfo={musicInfo} />
          {musicInfo.source == 'local' ? (
            <View style={{ ...styles.container, alignItems: 'center', justifyContent: 'center' }}>
              <Text>{t('comment_not support')}</Text>
            </View>
          ) : (
            commentComponent
          )}
        </LandscapeCentered>
      )}
    </PageContent>
  )
})

const styles = createStyle({
  container: {
    flex: 1,
  },
  tabHeader: {
    flexDirection: 'row',
    // paddingLeft: 10,
    paddingRight: 10,
    // justifyContent: 'center',
    borderBottomWidth: BorderWidths.normal,
  },
  left: {
    flex: 1,
    flexDirection: 'row',
    paddingLeft: 5,
  },
  rightBar: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  // 当前评论平台 / 换平台按钮：宽限制避免长平台名把刷新按钮挤掉
  sourceBtn: {
    maxWidth: 96,
    paddingLeft: 8,
    paddingRight: 8,
    height: '100%',
    justifyContent: 'center',
  },
  // 跨平台回退提示条
  fallbackBar: {
    paddingVertical: 3,
    paddingHorizontal: 12,
  },
  tabBtn: {
    // flex: 1,
    paddingLeft: 10,
    paddingRight: 10,
    alignItems: 'center',
    justifyContent: 'center',
    height: '100%',
  },
  btn: {
    // flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    height: '100%',
  },
  pagerView: {
    flex: 1,
  },
  pageStyle: {
    overflow: 'hidden',
  },
  // 横屏分栏（热门 / 最新并排）
  splitContainer: {
    flex: 1,
    flexDirection: 'row',
  },
  splitPane: {
    flex: 1,
    overflow: 'hidden',
  },
  splitDivider: {
    width: 1,
  },
  paneTitle: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    height: '100%',
  },
})
