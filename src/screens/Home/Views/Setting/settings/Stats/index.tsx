import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { Pressable, View } from 'react-native'

import Text from '@/components/common/Text'
import { useI18n } from '@/lang'
import { useTheme } from '@/store/theme/hook'
import { createStyle, toast } from '@/utils/tools'
import { designRadius, designSpacing } from '@/theme/DesignTokens'
import { getPlayStatsSummary, type PlayStatsSummary } from '@/core/playStats'
import { captureLongImage, isSnapshotSupported } from '@/utils/nativeModules/snapshot'
import { shareFile } from '@/utils/fs'
import { log } from '@/utils/log'
import SubTitle from '../../components/SubTitle'
import Section from '../../components/Section'
import Button from '../../components/Button'

type Range = 'all' | 'year' | 'month'

const formatDuration = (seconds: number): string => {
  const total = Math.max(0, Math.round(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  if (hours > 0) return `${hours} 小时 ${minutes} 分`
  if (minutes > 0) return `${minutes} 分 ${total % 60} 秒`
  return `${total} 秒`
}

const getRangePrefix = (range: Range): string | null => {
  const now = new Date()
  const year = now.getFullYear()
  if (range === 'year') return `${year}`
  if (range === 'month') return `${year}-${String(now.getMonth() + 1).padStart(2, '0')}`
  return null
}

/**
 * 听歌报告。
 *
 * 数据来自 core/playStats.ts：按 (日期/歌曲, 设备) 落库，跨设备汇总后展示，
 * 因此 WebDAV 同步过的 iPhone + iPad 数据、以及从 KMusic 备份导入的数据
 * 都会合并成一份总报告。
 */
export default memo(() => {
  const t = useI18n()
  const theme = useTheme()
  const [range, setRange] = useState<Range>('all')
  const [summary, setSummary] = useState<PlayStatsSummary>(() => getPlayStatsSummary())
  const [exporting, setExporting] = useState(false)

  useEffect(() => {
    // 进入页面 / 切换范围时刷新（统计是内存态 + 防抖落盘，首帧可能读不到最新）
    const timer = setTimeout(() => {
      setSummary(getPlayStatsSummary(getRangePrefix(range)))
    }, 120)
    return () => { clearTimeout(timer) }
  }, [range])

  const dayRows = useMemo(() => {
    if (range === 'year') return [] as Array<{ id: string, listenedSeconds: number }>
    return (range === 'month' ? summary.days : summary.days.slice(0, 14))
  }, [range, summary.days])

  const monthRows = useMemo(
    () => (range === 'year' ? summary.months : []),
    [range, summary.months],
  )

  const maxSeconds = useMemo(() => {
    const rows = range === 'year' ? monthRows : dayRows
    return rows.reduce((max, item) => Math.max(max, item.listenedSeconds), 1)
  }, [range, dayRows, monthRows])

  const topSongs = useMemo(() => summary.songs.slice(0, 10), [summary.songs])
  const topArtists = useMemo(() => summary.artists.slice(0, 10), [summary.artists])

  const handleExport = useCallback(() => {
    if (exporting) return
    setExporting(true)
    toast(t('setting_stats_exporting'))
    void (async() => {
      // 让 toast 先消失，否则会被截进图里
      await new Promise(resolve => setTimeout(resolve, 350))
      const path = await captureLongImage('lx-play-stats.png')
      if (!path) {
        toast(t('setting_stats_export_failed'), 'long')
        return
      }
      await shareFile(path)
      toast(t('setting_stats_export_success'))
    })().catch((err: any) => {
      if (err?.code === 'picker_cancelled') return
      log.error(err)
      toast(`${t('setting_stats_export_failed')}: ${err?.message ?? ''}`, 'long')
    }).finally(() => { setExporting(false) })
  }, [exporting, t])

  const renderBar = (id: string, seconds: number, label: string) => {
    const ratio = Math.min(1, seconds / maxSeconds)
    return (
      <View key={id} style={styles.dayRow}>
        <Text size={11} color={theme['c-font-label']} style={styles.dayLabel}>{label}</Text>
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
          {seconds >= 3600
            ? `${(seconds / 3600).toFixed(1)} 时`
            : `${Math.round(seconds / 60)} 分`}
        </Text>
      </View>
    )
  }

  return (
    <Section>
      <View style={styles.rangeRow}>
        {(['all', 'year', 'month'] as Range[]).map((item) => {
          const active = range === item
          return (
            <Pressable
              key={item}
              onPress={() => { setRange(item) }}
              style={[
                styles.rangeChip,
                {
                  borderColor: active ? theme['c-primary'] : theme['c-primary-alpha-100'],
                  backgroundColor: active ? theme['c-primary-light-100-alpha-900'] : 'transparent',
                },
              ]}
            >
              <Text size={12} color={active ? theme['c-primary-font'] : theme['c-font-label']}>
                {t(`setting_stats_range_${item}` as any)}
              </Text>
            </Pressable>
          )
        })}
      </View>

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

      <SubTitle title={range === 'year' ? t('setting_stats_months') : t('setting_stats_recent_days')}>
        {range === 'year'
          ? (
              monthRows.length
                ? <View style={styles.dayList}>{monthRows.map(item => renderBar(item.id, item.listenedSeconds, item.id.slice(5)))}</View>
                : <Text size={12} color={theme['c-font-label']}>{t('setting_stats_empty')}</Text>
            )
          : (
              dayRows.length
                ? <View style={styles.dayList}>{dayRows.map(item => renderBar(item.id, item.listenedSeconds, item.id.slice(5)))}</View>
                : <Text size={12} color={theme['c-font-label']}>{t('setting_stats_empty')}</Text>
            )}
      </SubTitle>

      <SubTitle title={t('setting_stats_top_songs')}>
        <Text size={11} color={theme['c-font-label']} style={styles.note}>
          {t('setting_stats_top_songs_note')}
        </Text>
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

      <SubTitle title={t('setting_stats_top_artists')}>
        <Text size={11} color={theme['c-font-label']} style={styles.note}>
          {t('setting_stats_top_songs_note')}
        </Text>
        {topArtists.length
          ? topArtists.map((item, index) => (
            <View key={item.name} style={styles.songRow}>
              <Text size={13} color={theme['c-font-label']} style={styles.rank}>{index + 1}</Text>
              <View style={styles.songInfo}>
                <Text size={14} numberOfLines={1}>{item.name}</Text>
                <Text size={11} color={theme['c-font-label']} numberOfLines={1}>
                  {t('setting_stats_song_meta', {
                    count: item.playCount,
                    duration: formatDuration(item.listenedSeconds),
                  })}
                </Text>
              </View>
            </View>
          ))
          : <Text size={12} color={theme['c-font-label']}>{t('setting_stats_empty')}</Text>}
      </SubTitle>

      {isSnapshotSupported
        ? (
          <View style={styles.exportRow}>
            <Button onPress={handleExport} disabled={exporting}>
              {t('setting_stats_export')}
            </Button>
          </View>
          )
        : null}
    </Section>
  )
})

const styles = createStyle({
  rangeRow: {
    flexDirection: 'row',
    paddingHorizontal: designSpacing.md,
    paddingTop: designSpacing.sm,
    gap: designSpacing.xs,
  },
  rangeChip: {
    paddingHorizontal: designSpacing.sm,
    paddingVertical: 4,
    borderRadius: designRadius.sm,
    borderWidth: 1,
  },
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
    width: 46,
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
    width: 52,
    textAlign: 'right',
  },
  note: {
    paddingLeft: designSpacing.md,
    paddingBottom: 2,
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
  exportRow: {
    paddingHorizontal: designSpacing.md,
    paddingTop: designSpacing.sm,
    paddingBottom: designSpacing.md,
  },
})
