import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { ScrollView, TouchableOpacity, View } from 'react-native'

import Text from '@/components/common/Text'
import { Icon } from '@/components/common/Icon'
import { SvgIcon } from '@/components/common/SvgIcon'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
import { setNavActiveId } from '@/core/common'
import { createStyle } from '@/utils/tools'
import userState from '@/store/user/state'
import { buildPlayStatsReport } from '@/core/playStats'
import type { NAV_ID_Type } from '@/config/constant'

/**
 * 「我的」聚合页（复刻 KMusic 的个人中心）。
 *
 * 定位：底栏第 4 个 tab 的落地页。它本身不承载业务，
 * 只把散落在页面 / 抽屉里的个人相关入口聚到一处，
 * 点击后统一走 setNavActiveId，与抽屉、底栏完全同一套切换逻辑。
 *
 * 之所以做成全屏浮层而不是 PagerView 的一页：
 * 新增 PagerView 页面要改 NAV_MENUS / navOrder / navStatus 三处配置，
 * 老用户持久化的 navOrder 里没有这个新 id，容易出现「点击跳错页」的兼容问题。
 * 浮层零侵入，删掉也不影响任何现有导航。
 */

interface EntryItem {
  key: string
  labelKey: string
  icon: string
  /** 目标页面；为 null 表示仅展示不跳转 */
  target: NAV_ID_Type | null
  /** 右侧统计数值（可选） */
  count?: number
}

export default memo(({ visible, onClose }: { visible: boolean, onClose: () => void }) => {
  const theme = useTheme()
  const t = useI18n()
  const [totalSeconds, setTotalSeconds] = useState(0)

  // 浮层打开时才读统计（避免每次渲染都跑一遍聚合）
  useEffect(() => {
    if (!visible) return
    let alive = true
    void buildPlayStatsReport().then((report) => {
      if (alive) setTotalSeconds(report.totalListenSeconds)
    }).catch(() => {})
    return () => { alive = false }
  }, [visible])

  const likedCount = userState.wy_liked_song_ids.size
    + userState.tx_liked_song_ids.size
    + userState.kg_liked_song_ids.size
  const playlistCount = userState.wy_subscribed_playlists.length
    + userState.tx_subscribed_playlists.length
    + userState.kg_subscribed_playlists.length
  const artistCount = userState.wy_followed_artists.length
  const isWyLogin = !!userState.wy_uid

  const entries: EntryItem[] = useMemo(() => [
    { key: 'love', labelKey: 'nav_love', icon: 'love', target: 'nav_love', count: likedCount },
    { key: 'history', labelKey: 'nav_play_history', icon: 'music_time', target: 'nav_play_history' },
    { key: 'stats', labelKey: 'nav_play_stats', icon: 'svg:heartbeat', target: 'nav_play_stats' },
    { key: 'download', labelKey: 'nav_local_download', icon: 'download-2', target: 'nav_local_download' },
    { key: 'webdav', labelKey: 'nav_webdav', icon: 'svg:onedrive', target: 'nav_webdav' },
    { key: 'setting', labelKey: 'nav_setting', icon: 'setting', target: 'nav_setting' },
  ], [likedCount])

  const handlePress = useCallback((target: NAV_ID_Type | null) => {
    if (!target) return
    onClose()
    setNavActiveId(target)
  }, [onClose])

  const hours = Math.floor(totalSeconds / 3600)
  // 数值与单位分开：大数值配「小时」，不足 1 小时才退到「分钟」，避免四列统计被挤断
  const listenValue = hours >= 1 ? hours : Math.floor(totalSeconds / 60)
  const listenUnit = hours >= 1 ? t('mine_hour') : t('mine_minute')

  if (!visible) return null

  return (
    <View style={[styles.container, { backgroundColor: theme['c-content-background'] }]}>
      {/* 标题栏 */}
      <View style={styles.header}>
        <Text size={18} style={styles.headerTitle}>{t('nav_mine')}</Text>
        <TouchableOpacity style={styles.closeBtn} activeOpacity={0.6} onPress={onClose}>
          <Icon name="close" size={20} color={theme['c-font']} />
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* 账号概览 */}
        <View style={[styles.card, { backgroundColor: theme['c-primary-light-100-alpha-900'] }]}>
          <View style={styles.cardRow}>
            <Icon name="love-filled" size={18} color={theme['c-primary']} />
            <Text size={14} style={styles.cardTitle}>
              {isWyLogin ? t('mine_wy_logged_in') : t('mine_not_logged_in')}
            </Text>
          </View>
          <View style={styles.statRow}>
            <View style={styles.statItem}>
              <Text size={20} style={styles.statNumber}>{likedCount}</Text>
              <Text size={11} color={theme['c-font-label']}>{t('mine_stat_liked')}</Text>
            </View>
            <View style={styles.statItem}>
              <Text size={20} style={styles.statNumber}>{playlistCount}</Text>
              <Text size={11} color={theme['c-font-label']}>{t('mine_stat_playlist')}</Text>
            </View>
            <View style={styles.statItem}>
              <Text size={20} style={styles.statNumber}>{artistCount}</Text>
              <Text size={11} color={theme['c-font-label']}>{t('mine_stat_artist')}</Text>
            </View>
            <View style={styles.statItem}>
              <Text size={20} style={styles.statNumber}>{listenValue}</Text>
              <Text size={11} color={theme['c-font-label']}>{listenUnit}</Text>
            </View>
          </View>
        </View>

        {/* 入口列表 */}
        <View style={[styles.list, { backgroundColor: theme['c-primary-light-100-alpha-900'] }]}>
          {entries.map((item, index) => (
            <TouchableOpacity
              key={item.key}
              style={[
                styles.line,
                index > 0 && { borderTopWidth: 0.5, borderTopColor: theme['c-border-background'] },
              ]}
              activeOpacity={0.6}
              onPress={() => handlePress(item.target)}
            >
              <View style={styles.lineLeft}>
                {item.icon.startsWith('svg:')
                  ? <SvgIcon name={item.icon.slice(4)} size={18} color={theme['c-primary']} />
                  : <Icon name={item.icon} size={18} color={theme['c-primary']} />}
                <Text size={14} style={styles.lineLabel}>{t(item.labelKey)}</Text>
              </View>
              <View style={styles.lineRight}>
                {item.count != null ? (
                  <Text size={12} color={theme['c-font-label']}>{item.count}</Text>
                ) : null}
                <Icon name="chevron-right" size={14} color={theme['c-font-label']} />
              </View>
            </TouchableOpacity>
          ))}
        </View>
      </ScrollView>
    </View>
  )
})

const styles = createStyle({
  container: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 20,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  headerTitle: {
    fontWeight: '600',
  },
  closeBtn: {
    position: 'absolute',
    right: 12,
    top: 10,
    padding: 4,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingBottom: 24,
  },
  card: {
    borderRadius: 14,
    padding: 16,
    marginBottom: 14,
  },
  cardRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  cardTitle: {
    marginLeft: 6,
    fontWeight: '600',
  },
  statRow: {
    flexDirection: 'row',
    marginTop: 14,
  },
  statItem: {
    flex: 1,
    alignItems: 'center',
  },
  statNumber: {
    fontWeight: '600',
  },
  list: {
    borderRadius: 14,
    overflow: 'hidden',
  },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    paddingHorizontal: 16,
  },
  lineLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  lineLabel: {
    marginLeft: 10,
  },
  lineRight: {
    flexDirection: 'row',
    alignItems: 'center',
  },
})
