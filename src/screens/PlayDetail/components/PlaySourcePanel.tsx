import { memo, useCallback, useRef, useState, useEffect } from 'react'
import { ScrollView, TouchableOpacity, View } from 'react-native'

import AnimatedSlideUpPanel, { type AnimatedSlideUpPanelType } from '@/components/common/AnimatedSlideUpPanel'
import Text from '@/components/common/Text'
import { Icon } from '@/components/common/Icon'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
import { usePlayMusicInfo } from '@/store/player/hook'
import { createStyle, toast } from '@/utils/tools'
import { designRadius, designSpacing } from '@/theme/DesignTokens'
import { searchMusic } from '@/utils/musicSdk'
import { toNewMusicInfo } from '@/utils'
import { switchCurrentMusicSource } from '@/core/player/player'
import { onOpenPlayPanel } from '@/core/player/playPanels'

/**
 * 播放页「歌曲换源」底部面板（2026-11-09 用户需求：点平台徽标手动换源）。
 *
 * 与列表页的换源弹窗（Mylist/MusicList/MusicToggleModal）的区别：
 *   - 这里只服务「正在播放的这一首」，选中即**立即播放**（不需要先加进稍后播放再跳）；
 *   - 搜索结果按平台分页签，用户能看到每个平台匹配到的具体版本（歌名/歌手/专辑/时长）
 *     再决定，避免自动匹配选到翻唱/伴奏；
 *   - 选中后由 core/player/player.ts 的 switchCurrentMusicSource 写回歌单
 *     （下次直接从新平台取链），并保留当前播放进度。
 */

// 页签顺序。汽水（qs）排在最后：它的搜索结果来自汽水 PC 搜索接口，
// 命中数通常少于主流平台，放在末尾不会把常用平台挤到右边需要横滑才能看到。
const SOURCE_ORDER: LX.OnlineSource[] = ['tx', 'wy', 'kg', 'kw', 'mg', 'bilibili', 'qs']

interface SearchState {
  loading: boolean
  error: boolean
  sources: LX.OnlineSource[]
  lists: Partial<Record<LX.OnlineSource, LX.Music.MusicInfoOnline[]>>
}

const emptyState: SearchState = { loading: false, error: false, sources: [], lists: {} }

const getSourceLabel = (t: (key: string) => string, source: string) =>
  t(`source_alias_${source}`) || source.toUpperCase()

export default memo(() => {
  const panelRef = useRef<AnimatedSlideUpPanelType>(null)
  const t = useI18n()
  const theme = useTheme()
  const playMusicInfo = usePlayMusicInfo()
  const [searchState, setSearchState] = useState<SearchState>(emptyState)
  const [activeSource, setActiveSource] = useState<LX.OnlineSource | ''>('')

  const musicInfo = playMusicInfo.musicInfo
    ? 'progress' in playMusicInfo.musicInfo
      ? playMusicInfo.musicInfo.metadata.musicInfo
      : playMusicInfo.musicInfo
    : null

  // 面板监听只注册一次（[] 依赖），当前歌曲通过 ref 取最新值，避免闭包拿到旧歌
  const infoRef = useRef<LX.Music.MusicInfo | null>(null)
  infoRef.current = musicInfo
  // 已经为哪首歌搜过：同一首歌重复开关面板不重复打接口
  const searchedRef = useRef<string>('')

  const runSearch = useCallback((info: LX.Music.MusicInfo) => {
    setSearchState({ ...emptyState, loading: true })
    void searchMusic({ name: info.name, singer: info.singer, source: '' })
      .then((result: Array<{ source: LX.OnlineSource, list: LX.Music.MusicInfoOnline[] }>) => {
        const lists: Partial<Record<LX.OnlineSource, LX.Music.MusicInfoOnline[]>> = {}
        const sources: LX.OnlineSource[] = []
        for (const item of result) {
          const list = (item.list ?? [])
            .map(s => toNewMusicInfo(s) as LX.Music.MusicInfoOnline)
            .filter(s => s != null)
          if (!list.length) continue
          lists[item.source] = list
          sources.push(item.source)
        }
        // 平台按固定顺序排，找不到的排最后（避免每次打开顺序漂移）
        sources.sort((a, b) => {
          const ai = SOURCE_ORDER.indexOf(a)
          const bi = SOURCE_ORDER.indexOf(b)
          return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi)
        })
        setSearchState({ loading: false, error: false, sources, lists })
        // 默认停在「当前实际出声的平台」页签（方便对比同平台的其他版本），没有就选第一个
        const current = ((info.meta as any)?.toggleMusicInfo?.source ?? info.source) as LX.OnlineSource
        setActiveSource(sources.includes(current) ? current : (sources[0] ?? ''))
      })
      .catch(() => {
        searchedRef.current = ''
        setSearchState({ ...emptyState, error: true })
      })
  }, [])

  useEffect(() => {
    return onOpenPlayPanel('source', () => {
      const info = infoRef.current
      panelRef.current?.setVisible(true)
      if (!info || info.source === 'local') return
      if (searchedRef.current === info.id) return
      searchedRef.current = info.id
      runSearch(info)
    })
  }, [runSearch])

  const handleRetry = useCallback(() => {
    const info = infoRef.current
    if (!info) return
    runSearch(info)
  }, [runSearch])

  const handleSelect = useCallback((target: LX.Music.MusicInfoOnline) => {
    switchCurrentMusicSource(target)
    toast(t('play_source_panel_switched', { source: getSourceLabel(t, target.source) }))
    panelRef.current?.setVisible(false)
  }, [t])

  const list = activeSource ? (searchState.lists[activeSource] ?? []) : []
  // 当前实际出声的平台（换过源的歌 meta 里带着 toggleMusicInfo）
  const currentSource = (musicInfo?.meta as any)?.toggleMusicInfo?.source ?? musicInfo?.source ?? ''

  // 四种状态用一个变量表达，避免四层嵌套三元（可读性 + eslint indent 都不友好）
  const body = (() => {
    if (searchState.loading) {
      return (
        <Text size={13} style={styles.hint} color={theme['c-font-label']}>
          {t('play_source_panel_loading')}
        </Text>
      )
    }
    if (searchState.error) {
      return (
        <TouchableOpacity style={styles.hint} onPress={handleRetry}>
          <Text size={13} color={theme['c-primary']}>{t('play_source_panel_failed')}</Text>
        </TouchableOpacity>
      )
    }
    if (!list.length) {
      return (
        <Text size={13} style={styles.hint} color={theme['c-font-label']}>
          {t('play_source_panel_empty')}
        </Text>
      )
    }
    return (
      <ScrollView style={styles.list} contentContainerStyle={styles.listContent} showsVerticalScrollIndicator={false}>
        {list.map((item) => {
          // 「正在播放」判定要用实际出声的那一条：换过源时歌曲本体仍是原平台的 id
          const activeId = (musicInfo?.meta as any)?.toggleMusicInfo?.id ?? musicInfo?.id
          const isCurrent = item.id === activeId
          return (
            <TouchableOpacity
              key={item.id}
              style={styles.row}
              disabled={isCurrent}
              onPress={() => { handleSelect(item) }}
            >
              <View style={styles.rowText}>
                <Text size={14} numberOfLines={1} color={theme['c-font']}>{item.name}</Text>
                <Text size={11} numberOfLines={1} color={theme['c-font-label']} style={styles.rowSub}>
                  {item.singer}
                  {item.meta.albumName ? ` · ${item.meta.albumName}` : ''}
                </Text>
              </View>
              <Text size={11} color={theme['c-font-label']} style={styles.rowInterval}>
                {item.interval}
              </Text>
              {isCurrent
                ? <Icon name="checkbox-marked" size={16} color={theme['c-primary']} />
                : <Icon name="play" size={16} color={theme['c-primary']} />}
            </TouchableOpacity>
          )
        })}
      </ScrollView>
    )
  })()

  return (
    <AnimatedSlideUpPanel ref={panelRef}>
      <View style={{ ...styles.panel, backgroundColor: theme['c-content-background'] }}>
        <View style={styles.header}>
          <View style={styles.headerText}>
            <Text size={16} style={styles.headerTitle} color={theme['c-font']}>
              {t('play_source_panel_title')}
            </Text>
            <Text size={11} numberOfLines={1} color={theme['c-font-label']} style={styles.headerSub}>
              {musicInfo ? t('play_source_panel_current', { source: getSourceLabel(t, currentSource) }) : ''}
            </Text>
          </View>
          <TouchableOpacity
            onPress={() => { panelRef.current?.setVisible(false) }}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            style={styles.closeBtn}
          >
            <Icon name="close" size={18} color={theme['c-font-label']} />
          </TouchableOpacity>
        </View>

        {searchState.sources.length
          ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              // flexGrow: 0 —— 横向 ScrollView 默认会吃掉父容器的剩余高度，
              // 而它的 contentContainer 默认 alignItems 是 stretch，于是每个
              // 平台胶囊被纵向拉成一根「大矩形」（用户实测截图：70×180 的红块）。
              // 这里两层都要收：ScrollView 不参与纵向伸展 + 胶囊自身居中。
              style={styles.sourceScroll}
              contentContainerStyle={styles.sourceRow}
              keyboardShouldPersistTaps="always"
            >
              {searchState.sources.map((source) => {
                const isActive = source === activeSource
                return (
                  <TouchableOpacity
                    key={source}
                    onPress={() => { setActiveSource(source) }}
                    style={[
                      styles.sourceChip,
                      { backgroundColor: isActive ? theme['c-primary'] : theme['c-primary-background'] },
                    ]}
                  >
                    <Text
                      size={13}
                      color={isActive ? theme['c-primary-font'] : theme['c-font-label']}
                      style={styles.sourceChipText}
                    >
                      {getSourceLabel(t, source)}
                    </Text>
                  </TouchableOpacity>
                )
              })}
            </ScrollView>
            )
          : null}

        {body}

        <Text size={10} color={theme['c-font-label']} style={styles.footerTip}>
          {t('play_source_panel_tip')}
        </Text>
      </View>
    </AnimatedSlideUpPanel>
  )
})

const styles = createStyle({
  panel: {
    flex: 1,
    borderTopLeftRadius: designRadius.lg,
    borderTopRightRadius: designRadius.lg,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: designSpacing.md,
    paddingTop: designSpacing.md,
    paddingBottom: designSpacing.sm,
  },
  headerText: {
    flex: 1,
    flexShrink: 1,
  },
  headerTitle: {
    fontWeight: '700',
  },
  headerSub: {
    marginTop: 2,
  },
  closeBtn: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sourceScroll: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: 'auto',
  },
  sourceRow: {
    paddingHorizontal: designSpacing.md,
    paddingBottom: designSpacing.sm,
    alignItems: 'center',
  },
  sourceChip: {
    height: 32,
    paddingHorizontal: designSpacing.sm,
    justifyContent: 'center',
    borderRadius: designRadius.pill,
    marginRight: designSpacing.xs,
  },
  sourceChipText: {
    fontWeight: '500',
  },
  list: {
    flex: 1,
  },
  listContent: {
    paddingHorizontal: designSpacing.sm,
    paddingBottom: designSpacing.sm,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: designSpacing.sm,
    paddingVertical: 10,
    borderRadius: designRadius.sm,
  },
  rowText: {
    flex: 1,
    flexShrink: 1,
  },
  rowSub: {
    marginTop: 2,
  },
  rowInterval: {
    marginHorizontal: designSpacing.xs,
  },
  hint: {
    flex: 1,
    textAlign: 'center',
    paddingTop: designSpacing.lg,
  },
  footerTip: {
    paddingHorizontal: designSpacing.md,
    paddingTop: designSpacing.xs,
    paddingBottom: designSpacing.sm,
    lineHeight: 15,
  },
})
