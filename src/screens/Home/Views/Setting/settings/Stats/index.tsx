import { memo, useEffect, useMemo, useState } from 'react'
import { View } from 'react-native'

import Text from '@/components/common/Text'
import { useI18n } from '@/lang'
import { useTheme } from '@/store/theme/hook'
import { createStyle } from '@/utils/tools'
import { designRadius, designSpacing } from '@/theme/DesignTokens'
import { getPlayStatsSummary, type PlayStatsSummary } from '@/core/playStats'
import SubTitle from '../../components/SubTitle'
import Section from '../../components/Section'

const formatDuration = (seconds: number): string => {
  const total = Math.max(0, Math.round(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  if (hours > 0) return `${hours} 小时 ${minutes} 分`
  if (minutes > 0) return `${minutes} 分 ${total % 60} 秒`
  return `${total} 秒`
}

/**
 * 听歌报告。
 *
 * 数据来自 core/playStats.ts：按 (日期/歌曲, 设备) 落库，跨设备汇总后展示，
 * 因此 WebDAV 同步过的 iPhone + iPad 数据会在此合并成一份总报告。
 */
export default memo(() => {
  const t = useI18n()
  const theme = useTheme()
  const [summary, setSummary] = useState<PlayStatsSummary>(() => getPlayStatsSummary())

  useEffect(() => {
    // 进入页面时刷新一次（统计是内存态 + 防抖落盘，首帧可能还没读到合并结果）
    const timer = setTimeout(() => { setSummary(getPlayStatsSummary()) }, 300)
    return () => { clearTimeout(timer) }
  }, [])

  const maxDaySeconds = useMemo(
    () => summary.days.slice(0, 14).reduce((max, item) => Math.max(max, item.listenedSeconds), 1),
    [summary.days],
  )

  const topSongs = useMemo(() => summary.songs.slice(0, 10), [summary.songs])

  return (
    <Section>
      <SubTitle title={t('setting_stats_overview')}>
        <View style={[styles.card, { borderColor: theme['c-primary-alpha-100'], backgroundColor: theme['c-primary-light-900-alpha-200'] }]}>
          <Text size={13} color={theme['c-font-label']}>{t('setting_stats_total')}</Text>
          <Text size={26} style={styles.bigNumber}>{formatDuration(summary.totalListenSeconds)}</Text>
          <View style={styles.metaRow}>
            <Text size={12} color={theme['c-font-label']}>
              {t('setting_stats_play_starts', { count: summary.totalPlayStarts })}
            </Text>
            <Text size={12} color={theme['c-font-label']}>
              {t('setting_stats_today', { duration: formatDuration(summary.today.listenedSeconds) })}
            </Text>
          </View>
        </View>
      </SubTitle>

      <SubTitle title={t('setting_stats_recent_days')}>
        {summary.days.length
          ? (
            <View style={styles.dayList}>
              {summary.days.slice(0, 14).map((item) => {
                const ratio = Math.min(1, item.listenedSeconds / maxDaySeconds)
                return (
                  <View key={item.id} style={styles.dayRow}>
                    <Text size={11} color={theme['c-font-label']} style={styles.dayLabel}>
                      {item.id.slice(5)}
                    </Text>
                    <View style={[styles.barTrack, { backgroundColor: theme['c-primary-alpha-100'] }]}>
                      <View
                        style={[
                          styles.barFill,
                          {
                            width: `${Math.max(2, Math.round(ratio * 100))}%`,
                            backgroundColor: theme['c-primary'],
                          },
                        ]}
                      />
                    </View>
                    <Text size={11} color={theme['c-font-label']} style={styles.dayValue}>
                      {Math.round(item.listenedSeconds / 60)} 分
                    </Text>
                  </View>
                )
              })}
            </View>
            )
          : <Text size={12} color={theme['c-font-label']}>{t('setting_stats_empty')}</Text>}
      </SubTitle>

      <SubTitle title={t('setting_stats_top_songs')}>
        {topSongs.length
          ? topSongs.map((item, index) => (
            <View key={item.id} style={styles.songRow}>
              <Text size={13} color={theme['c-font-label']} style={styles.rank}>{index + 1}</Text>
              <View style={styles.songInfo}>
                <Text size={14} numberOfLines={1}>{item.name || item.id}</Text>
                <Text size={11} color={theme['c-font-label']} numberOfLines={1}>
                  {item.artist || ''} · {t('setting_stats_song_meta', {
                    count: item.playCount,
                    duration: formatDuration(item.listenedSeconds),
                  })}
                </Text>
              </View>
            </View>
          ))
          : <Text size={12} color={theme['c-font-label']}>{t('setting_stats_empty')}</Text>}
      </SubTitle>
    </Section>
  )
})

const styles = createStyle({
  card: {
    borderWidth: 1,
    borderRadius: designRadius.md,
    padding: designSpacing.md,
  },
  bigNumber: {
    fontWeight: '700',
    marginTop: 4,
    marginBottom: designSpacing.xs,
  },
  metaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
  },
  dayList: {
    flexDirection: 'column',
  },
  dayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 6,
  },
  dayLabel: {
    width: 40,
  },
  barTrack: {
    flex: 1,
    height: 8,
    borderRadius: 4,
    overflow: 'hidden',
    marginHorizontal: designSpacing.xs,
  },
  barFill: {
    height: 8,
    borderRadius: 4,
  },
  dayValue: {
    width: 48,
    textAlign: 'right',
  },
  songRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
  },
  rank: {
    width: 22,
  },
  songInfo: {
    flex: 1,
  },
})
