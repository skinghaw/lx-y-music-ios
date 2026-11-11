import { memo, useCallback, useRef, useState, useEffect } from 'react'
import { ScrollView, TouchableOpacity, View } from 'react-native'

import AnimatedSlideUpPanel, { type AnimatedSlideUpPanelType } from '@/components/common/AnimatedSlideUpPanel'
import Text from '@/components/common/Text'
import { Icon } from '@/components/common/Icon'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
import { usePlayMusicInfo, useStreamQuality } from '@/store/player/hook'
import { useSettingValue } from '@/store/setting/hook'
import { createStyle, toast } from '@/utils/tools'
import { designRadius, designSpacing } from '@/theme/DesignTokens'
import { QUALITY_RANK, getPlayQuality } from '@/core/music/utils'
import { applyPlayQualityToCurrent } from '@/core/player/player'
import { getQualityOverride, setQualityOverride } from '@/core/player/qualityOverride'
import { getPlayedQuality } from '@/core/player/playQualityMemory'
import { onOpenPlayPanel } from '@/core/player/playPanels'
import { updateSetting } from '@/core/common'

/**
 * 播放页「切换音质」底部面板（2026-11-09 用户需求）。
 *
 * 交互约定：
 *   - 点音质徽标打开，列出全部档位，标出当前这首在用的那一档；
 *   - **默认只改当前这首歌**（写单曲覆盖表，见 core/player/qualityOverride.ts）。
 *     旧行为是只能改设置里的全局音质 = 听一首歌把所有歌一起换掉，用户明确要求改掉；
 *   - 这首歌不支持所选档位时**不报错**，自动落到「不超过它的最高可用档位」并提示 ——
 *     即「没有匹配音质就触发降级策略」，而不是让播放失败；
 *   - 底部「对之后所有歌曲生效」勾上才写全局设置（用户主动选择全局才全局）。
 */

const QUALITY_ORDER = [...QUALITY_RANK] as LX.Quality[]

/** 从高到低排好的候选（只保留 LX.Quality 里认识的档位） */
const getAvailableQualities = (musicInfo: LX.Music.MusicInfo | null): LX.Quality[] => {
  if (!musicInfo) return []
  const qualitys = (musicInfo.meta as LX.Music.MusicInfoMeta_online)?._qualitys ?? {}
  return QUALITY_ORDER.filter(q => qualitys[q])
}

/**
 * 把用户点的档位校正成「这首歌真能拿到」的档位。
 *  - 档位表为空（平台歌单/备份导入常见）：不可信 → 原样请求，让平台接口自己降级；
 *  - 表里有但不含目标档：取「不超过目标的最高可用」；都没有比它低的，就取最高可用。
 */
export const resolveSupportedQuality = (
  target: LX.Quality,
  available: LX.Quality[],
): { quality: LX.Quality, fallback: boolean } => {
  if (!available.length) return { quality: target, fallback: false }
  if (available.includes(target)) return { quality: target, fallback: false }
  const targetRank = QUALITY_ORDER.indexOf(target)
  // QUALITY_RANK 索引越大音质越低：先找比目标低的里最高的
  const lower = available
    .filter(q => QUALITY_ORDER.indexOf(q) > targetRank)
    .sort((a, b) => QUALITY_ORDER.indexOf(a) - QUALITY_ORDER.indexOf(b))[0]
  return { quality: lower ?? available[0], fallback: true }
}

export default memo(() => {
  const panelRef = useRef<AnimatedSlideUpPanelType>(null)
  const t = useI18n()
  const theme = useTheme()
  const playMusicInfo = usePlayMusicInfo()
  const streamQuality = useStreamQuality()
  const playQuality = useSettingValue('player.playQuality')
  // 只有用户主动勾选才影响全局，默认关（这就是「默认不再换全部歌曲」的实现）
  const [applyToAll, setApplyToAll] = useState(false)

  useEffect(() => {
    return onOpenPlayPanel('quality', () => {
      setApplyToAll(false)
      panelRef.current?.setVisible(true)
    })
  }, [])

  const musicInfo = playMusicInfo.musicInfo
    ? 'progress' in playMusicInfo.musicInfo
      ? playMusicInfo.musicInfo.metadata.musicInfo
      : playMusicInfo.musicInfo
    : null

  const available = getAvailableQualities(musicInfo)
  const knownAvailability = available.length > 0

  const currentQuality = (() => {
    if (!musicInfo) return null
    // 与播放页徽标同一套取值顺序：真实档位优先，避免面板高亮的档位
    // 与徽标显示的不一致（用户实测「设置锁了哪一档就永远显示哪一档」）。
    const actualQuality = (streamQuality.musicId === musicInfo.id ? streamQuality.quality : null) ??
      getPlayedQuality(musicInfo.id)
    if (actualQuality) return actualQuality
    const override = getQualityOverride(musicInfo.id)
    if (override) return override
    if (musicInfo.source === 'local') return null
    try {
      return getPlayQuality(playQuality as LX.Quality, musicInfo as LX.Music.MusicInfoOnline)
    } catch {
      return null
    }
  })()

  const handleSelect = useCallback((target: LX.Quality) => {
    if (!musicInfo) return
    const resolved = resolveSupportedQuality(target, available)
    if (applyToAll) {
      // 全局偏好写用户真正选的那一档：这首歌放不了是这首歌的事，
      // 不该顺手把「所有歌都用 X 音质」改成降级后的档位。
      updateSetting({ 'player.playQuality': resolved.quality })
      setQualityOverride(musicInfo.id, null)
    }
    applyPlayQualityToCurrent(resolved.quality)
    if (resolved.fallback) {
      toast(t('play_quality_panel_fallback', { quality: t(target as any), fallback: t(resolved.quality as any) }))
    } else {
      toast(t('play_quality_panel_switched', { quality: t(resolved.quality as any) }))
    }
    panelRef.current?.setVisible(false)
  }, [applyToAll, available, musicInfo, t])

  return (
    <AnimatedSlideUpPanel ref={panelRef}>
      <View style={{ ...styles.panel, backgroundColor: theme['c-content-background'] }}>
        <View style={styles.header}>
          <View style={styles.headerText}>
            <Text size={16} style={styles.headerTitle} color={theme['c-font']}>
              {t('play_quality_panel_title')}
            </Text>
            <Text size={11} numberOfLines={1} color={theme['c-font-label']} style={styles.headerSub}>
              {musicInfo ? musicInfo.name : ''}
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

        <ScrollView style={styles.list} contentContainerStyle={styles.listContent} showsVerticalScrollIndicator={false}>
          {QUALITY_ORDER.map((quality) => {
            const supported = !knownAvailability || available.includes(quality)
            const isActive = currentQuality === quality
            // t('192k') 没有词条（会返回空串），兜底用原始标识，避免出现空白行
            const label = t(quality as any) || quality.toUpperCase()
            return (
              <TouchableOpacity
                key={quality}
                style={[styles.row, { backgroundColor: isActive ? theme['c-primary-background'] : 'transparent' }]}
                onPress={() => { handleSelect(quality) }}
              >
                <View style={styles.rowText}>
                  <Text
                    size={15}
                    numberOfLines={1}
                    color={isActive ? theme['c-primary'] : supported ? theme['c-font'] : theme['c-font-label']}
                  >
                    {label}
                  </Text>
                  {!supported
                    ? (
                      <Text size={10} color={theme['c-font-label']} style={styles.unsupported}>
                        {t('play_quality_panel_unsupported')}
                      </Text>
                      )
                    : null}
                </View>
                {isActive ? <Icon name="checkbox-marked" size={16} color={theme['c-primary']} /> : null}
              </TouchableOpacity>
            )
          })}
        </ScrollView>

        <TouchableOpacity
          style={styles.footer}
          activeOpacity={0.7}
          onPress={() => { setApplyToAll(v => !v) }}
        >
          <Icon
            name={applyToAll ? 'checkbox-marked' : 'checkbox-blank-outline'}
            size={18}
            color={applyToAll ? theme['c-primary'] : theme['c-font-label']}
          />
          <View style={styles.footerText}>
            <Text size={13} color={theme['c-font']}>{t('play_quality_panel_apply_all')}</Text>
            <Text size={10} color={theme['c-font-label']} style={styles.footerTip}>
              {t('play_quality_panel_apply_all_tip')}
            </Text>
          </View>
        </TouchableOpacity>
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
    justifyContent: 'space-between',
    paddingHorizontal: designSpacing.sm,
    paddingVertical: 11,
    borderRadius: designRadius.sm,
  },
  rowText: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    flexShrink: 1,
  },
  unsupported: {
    marginLeft: designSpacing.xs,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: designSpacing.md,
    paddingVertical: designSpacing.sm,
  },
  footerText: {
    flex: 1,
    flexShrink: 1,
    marginLeft: designSpacing.xs,
  },
  footerTip: {
    marginTop: 2,
    lineHeight: 15,
  },
})
