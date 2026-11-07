import { memo, useCallback, useEffect, useMemo, useState } from 'react'

import { View, ScrollView, RefreshControl, TouchableOpacity } from 'react-native'

import Text from '@/components/common/Text'
import { useTheme } from '@/store/theme/hook'
import { createStyle } from '@/utils/tools'
import {
  buildPlayStatsReport,
  formatDuration,
  type PlayStatsReport,
} from '@/core/playStats'

// 简单的横向柱状趋势图（用 View 高度实现，避免引入图表库导致卡顿）
const TrendChart = memo(({ trend }: { trend: Array<{ date: string; seconds: number }> }) => {
  const theme = useTheme()
  const max = useMemo(() => Math.max(1, ...trend.map((t) => t.seconds)), [trend])
  const [chartHeight, setChartHeight] = useState(90)

  return (
    <View
      style={styles.chart}
      onLayout={(e) => setChartHeight(e.nativeEvent.layout.height)}
    >
      {trend.map((t) => {
        const ratio = t.seconds > 0 ? Math.max(0.04, t.seconds / max) : 0.02
        return (
          <View key={t.date} style={styles.barSlot}>
            <View
              style={{
                width: '70%',
                height: Math.max(2, chartHeight * ratio),
                borderRadius: 2,
                backgroundColor: t.seconds > 0 ? theme['c-primary'] : theme['c-300'],
                opacity: t.seconds > 0 ? 1 : 0.4,
              }}
            />
          </View>
        )
      })}
    </View>
  )
})

// 统计卡片
const StatCard = memo(
  ({ label, value, sub }: { label: string; value: string; sub?: string }) => {
    const theme = useTheme()
    return (
      <View style={[styles.card, { backgroundColor: theme['c-primary-light-100-alpha-900'] }]}>
        <Text style={styles.cardValue} color={theme['c-primary']} size={20}>
          {value}
        </Text>
        <Text style={styles.cardLabel} color={theme['c-font-label']} size={12}>
          {label}
        </Text>
        {sub ? (
          <Text style={styles.cardSub} color={theme['c-font-label']} size={11}>
            {sub}
          </Text>
        ) : null}
      </View>
    )
  }
)

// 排行行
const RankRow = memo(
  ({ index, title, sub, right }: { index: number; title: string; sub: string; right: string }) => {
    const theme = useTheme()
    return (
      <View style={styles.rankRow}>
        <Text
          style={styles.rankIndex}
          color={index < 3 ? theme['c-primary'] : theme['c-font-label']}
          size={14}
        >
          {index + 1}
        </Text>
        <View style={styles.rankInfo}>
          <Text numberOfLines={1} style={styles.rankTitle}>
            {title}
          </Text>
          <Text numberOfLines={1} color={theme['c-font-label']} size={11}>
            {sub}
          </Text>
        </View>
        <Text color={theme['c-font-label']} size={12}>
          {right}
        </Text>
      </View>
    )
  }
)

export default memo(() => {
  const theme = useTheme()
  const [report, setReport] = useState<PlayStatsReport | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const load = useCallback(() => {
    return buildPlayStatsReport().then(setReport)
  }, [])

  useEffect(() => {
    void load()
    const handleUpdate = () => { void load() }
    global.app_event.on('playHistoryUpdated', handleUpdate)
    return () => {
      global.app_event.off('playHistoryUpdated', handleUpdate)
    }
  }, [load])

  const handleRefresh = useCallback(() => {
    setRefreshing(true)
    void load().finally(() => setRefreshing(false))
  }, [load])

  if (!report) {
    return (
      <View style={styles.empty}>
        <Text color={theme['c-font-label']}>统计中…</Text>
      </View>
    )
  }

  if (report.source === 'none') {
    return (
      <View style={styles.empty}>
        <Text color={theme['c-font-label']} style={styles.emptyText}>
          暂无听歌数据
        </Text>
        <Text color={theme['c-font-label']} size={12} style={styles.emptyText}>
          可在「设置 → 数据与备份 → 导入」中导入 KMusic 备份，恢复听歌统计
        </Text>
      </View>
    )
  }

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={theme['c-primary']} />
      }
    >
      {/* 数据来源 */}
      <Text style={styles.sourceTip} color={theme['c-font-label']} size={11}>
        {report.source === 'kmusic'
          ? `数据来源：KMusic 备份导入${report.mergedLocal ? ' + 本机新增记录' : ''}`
          : '数据来源：本机播放记录'}
      </Text>

      {/* 总览 */}
      <View style={styles.cardRow}>
        <StatCard label="累计听歌" value={formatDuration(report.totalListenSeconds)} />
        <StatCard label="播放次数" value={`${report.totalPlayStarts}`} />
      </View>
      <View style={styles.cardRow}>
        <StatCard label="今日" value={formatDuration(report.todaySeconds)} />
        <StatCard label="近 7 天" value={formatDuration(report.weekSeconds)} />
      </View>
      <View style={styles.cardRow}>
        <StatCard label="近 30 天" value={formatDuration(report.monthSeconds)} />
        <StatCard
          label="听歌天数"
          value={`${report.activeDays} 天`}
          sub={report.bestDay ? `单日最高 ${formatDuration(report.bestDay.seconds)}` : undefined}
        />
      </View>

      {/* 趋势 */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>近 30 天</Text>
        <TrendChart trend={report.trend} />
        <View style={styles.chartAxis}>
          <Text color={theme['c-font-label']} size={10}>
            {report.trend[0]?.date.slice(5)}
          </Text>
          <Text color={theme['c-font-label']} size={10}>
            今天
          </Text>
        </View>
      </View>

      {/* 最爱歌曲 */}
      {report.topSongs.length ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>最爱歌曲</Text>
          {report.topSongs.slice(0, 10).map((song, index) => (
            <RankRow
              key={song.id}
              index={index}
              title={song.name || '未知歌曲'}
              sub={song.artist || '未知歌手'}
              right={`${song.playCount} 次`}
            />
          ))}
        </View>
      ) : null}

      {/* 最爱歌手 */}
      {report.topArtists.length ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>最爱歌手</Text>
          {report.topArtists.slice(0, 5).map((artist, index) => (
            <RankRow
              key={artist.name}
              index={index}
              title={artist.name}
              sub={formatDuration(artist.listenedSeconds)}
              right={`${artist.playCount} 次`}
            />
          ))}
        </View>
      ) : null}
    </ScrollView>
  )
})

const styles = createStyle({
  container: {
    flex: 1,
  },
  content: {
    padding: 12,
    paddingBottom: 32,
  },
  empty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  emptyText: {
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 6,
  },
  sourceTip: {
    marginBottom: 10,
  },
  cardRow: {
    flexDirection: 'row',
    marginBottom: 8,
  },
  card: {
    flex: 1,
    borderRadius: 10,
    paddingVertical: 14,
    paddingHorizontal: 12,
    marginRight: 8,
  },
  cardValue: {
    fontWeight: '600',
    marginBottom: 4,
  },
  cardLabel: {
    marginTop: 2,
  },
  cardSub: {
    marginTop: 3,
    opacity: 0.8,
  },
  section: {
    marginTop: 16,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '600',
    marginBottom: 10,
  },
  chart: {
    height: 90,
    flexDirection: 'row',
    alignItems: 'flex-end',
  },
  barSlot: {
    flex: 1,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  chartAxis: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  rankRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 9,
  },
  rankIndex: {
    width: 24,
    fontWeight: '600',
  },
  rankInfo: {
    flex: 1,
    paddingRight: 8,
  },
  rankTitle: {
    fontSize: 14,
    marginBottom: 2,
  },
})
