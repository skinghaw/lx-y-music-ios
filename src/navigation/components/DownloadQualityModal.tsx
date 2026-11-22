/**
 * 下载音质选择弹窗（RNN overlay）。
 *
 * 触发条件：设置项 `download.askQuality` 为 true 且是**单曲**下载。
 * 批量下载不弹（`batchDownload` 不经过 `downloadMusic`，几十首弹几十次不可接受）。
 *
 * 交互：点音质 → 立即关闭弹窗 → 按所选音质入队。
 * 先关窗再入队是刻意的：`addTask` 里的「已加入下载」toast 延迟 350ms 等 RN Modal 退场，
 * overlay 同样会盖住 Toast，先关掉才能让用户看到那条提示与顶部进度条。
 *
 * 主题：overlay 在主题 Context 之外，直接读模块级 `themeState.theme`（与 Toast 同理）。
 */

import { useMemo, useState } from 'react'
import { View, Text, StyleSheet, TouchableOpacity, ScrollView } from 'react-native'

import themeState from '@/store/theme/state'
import settingState from '@/store/setting/state'
import { useI18n } from '@/lang'
import { TRY_QUALITYS_LIST } from '@/core/music/utils'
import { downloadMusicWithQuality } from '@/core/download'
import { dismissDownloadQualityModal } from '@/core/downloadQuality'
import { designRadius } from '@/theme/DesignTokens'

interface Props {
  componentId: string
  musicInfo?: LX.Music.MusicInfo
}

export default ({ componentId, musicInfo }: Props) => {
  const theme = themeState.theme
  const t = useI18n()
  const [selected, setSelected] = useState<LX.Quality>(
    (settingState.setting['download.quality'] as LX.Quality) ?? '128k',
  )

  // 与「设置 → 下载音质」保持同一份候选与顺序（高品质在前）
  const qualityList = useMemo(() => ([...TRY_QUALITYS_LIST, '128k'] as LX.Quality[]).reverse(), [])

  const handlePick = (quality: LX.Quality) => {
    setSelected(quality)
    const target = musicInfo
    dismissDownloadQualityModal(componentId)
    if (target) downloadMusicWithQuality(target, quality)
  }

  if (!musicInfo) {
    // 极端情况（passProps 丢失）：不留一个空壳弹窗
    dismissDownloadQualityModal(componentId)
    return null
  }

  return (
    <View style={styles.mask}>
      <TouchableOpacity
        style={StyleSheet.absoluteFill}
        activeOpacity={1}
        onPress={() => { dismissDownloadQualityModal(componentId) }}
      />
      <View style={[styles.card, { backgroundColor: theme['c-content-background'] }]}>
        <Text style={[styles.title, { color: theme['c-350'] }]}>{t('download_quality_modal_title')}</Text>
        <Text style={[styles.subtitle, { color: theme['c-600'] }]} numberOfLines={1}>
          {musicInfo.name}{musicInfo.singer ? ` - ${musicInfo.singer}` : ''}
        </Text>

        <ScrollView style={styles.listWrap} contentContainerStyle={styles.list} showsVerticalScrollIndicator={false}>
          {qualityList.map((quality) => {
            const isActive = quality === selected
            return (
              <TouchableOpacity
                key={quality}
                activeOpacity={0.8}
                onPress={() => { handlePick(quality) }}
                style={[
                  styles.item,
                  {
                    backgroundColor: isActive ? theme['c-primary'] : theme['c-primary-alpha-100'],
                  },
                ]}
              >
                <Text style={[styles.itemText, { color: isActive ? '#fff' : theme['c-350'] }]}>
                  {t(quality)}
                </Text>
              </TouchableOpacity>
            )
          })}
        </ScrollView>

        <TouchableOpacity
          activeOpacity={0.7}
          onPress={() => { dismissDownloadQualityModal(componentId) }}
          style={styles.cancel}
        >
          <Text style={[styles.cancelText, { color: theme['c-600'] }]}>{t('cancel')}</Text>
        </TouchableOpacity>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  mask: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  card: {
    width: '86%',
    maxWidth: 380,
    maxHeight: '72%',
    borderRadius: designRadius.md,
    paddingTop: 16,
    paddingBottom: 8,
    paddingHorizontal: 14,
    shadowColor: '#000',
    shadowOpacity: 0.22,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
  title: {
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 12,
    textAlign: 'center',
    marginTop: 4,
    marginBottom: 12,
  },
  listWrap: {
    flexGrow: 0,
  },
  list: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
  },
  item: {
    minWidth: 76,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: designRadius.pill,
    margin: 5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  itemText: {
    fontSize: 13,
  },
  cancel: {
    alignSelf: 'center',
    paddingVertical: 10,
    paddingHorizontal: 24,
    marginTop: 4,
  },
  cancelText: {
    fontSize: 14,
  },
})
