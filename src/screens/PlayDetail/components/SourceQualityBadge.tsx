import { memo, useMemo } from 'react'
import { TouchableOpacity, View } from 'react-native'
import { usePlayMusicInfo, useStreamQuality } from '@/store/player/hook'
import { useSettingValue } from '@/store/setting/hook'
import { useI18n } from '@/lang'
import { getPlayQuality } from '@/core/music/utils'
import { getQualityOverride } from '@/core/player/qualityOverride'
import { getPlayedQuality } from '@/core/player/playQualityMemory'
import { openPlayQualityPanel, openPlaySourcePanel } from '@/core/player/playPanels'
import Badge, { type BadgeType } from '@/components/common/Badge'
import { createStyle } from '@/utils/tools'

// 平台英文缩写映射（用户指定：酷狗=KG，网易=WY，企鹅=QQ，酷我=KW，咪咕=MG）
// key 必须与 musicSdk 里的音源 id 一致（kw/kg/tx/wy/mg/bilibili/git/qs）。
// 注意：Gitcode 的音源 id 是 `git`（musicSdk/index.js 里 id: 'git'），
// 曾误写成 `gitee` —— 那是个永远匹配不上的死键，只能靠 fallback 显示，等于映射失效。
const SOURCE_ABBR: Record<string, string> = {
  kg: 'KG',
  wy: 'WY',
  tx: 'QQ',
  kw: 'KW',
  mg: 'MG',
  qs: 'QS',
  local: '本地',
  bilibili: 'BILI',
  git: 'GIT',
}

function getQualityBadge(quality: string, t: (k: string) => string): { label: string, type: BadgeType } {
  switch (quality) {
    case 'master':
      return { label: t('quality_lossless_master'), type: 'vip' }
    case 'atmos_plus':
      return { label: t('quality_lossless_atmos_plus'), type: 'secondary' }
    case 'atmos':
      return { label: t('quality_lossless_atmos'), type: 'secondary' }
    case 'hires':
      return { label: t('quality_hires'), type: 'secondary' }
    case 'flac24bit':
      return { label: t('quality_lossless_24bit'), type: 'secondary' }
    case 'flac':
      return { label: t('quality_lossless'), type: 'sq' }
    case '320k':
      return { label: t('quality_high_quality'), type: 'hq' }
    case '192k':
      return { label: '192K', type: 'hq' }
    case '128k':
      return { label: '128K', type: 'tertiary' }
    default:
      return { label: quality.toUpperCase(), type: 'tertiary' }
  }
}

/** 可点击的平台 / 音质徽标（2026-11-09 用户需求：点平台换源、点音质换音质）。
 *
 * 显示规则（音质）—— 2026-11-11 按用户反馈调整顺序：
 *   1. **真实档位优先**：这次流实际取到的档位 > 这首歌上次播过记住的档位。
 *      用户实测「设置里锁了某档位，徽标就一直是那一档，看不到真实匹配到的」——
 *      旧顺序把「单曲覆盖」放在最前，且流音质缺失时直接退回「按设置算」，
 *      两者都会把设置值伪装成真值。
 *   2. 还没取到链时，才用「单曲覆盖（播放页手动选过）> 按设置算出来的档位」兜底。
 *   3. 平台徽标始终显示当前播放这首歌**实际所在平台**（换源后会变成新平台）。
 */
export default memo(({ inline = false, vertical = false }: { inline?: boolean, vertical?: boolean }) => {
  const t = useI18n()
  const playMusicInfo = usePlayMusicInfo()
  const playQuality = useSettingValue('player.playQuality')
  const streamQuality = useStreamQuality()

  const musicInfo = playMusicInfo.musicInfo
    ? 'progress' in playMusicInfo.musicInfo
      ? playMusicInfo.musicInfo.metadata.musicInfo
      : playMusicInfo.musicInfo
    : null

  // 实际出声的平台：换过源（自动或手动）的歌曲 meta 里带着 toggleMusicInfo，
  // 那时音频来自新平台，徽标必须跟着变 —— 否则用户切到 QQ 了还显示 KG。
  const effectiveSource = (musicInfo?.meta as any)?.toggleMusicInfo?.source ?? musicInfo?.source ?? ''
  const abbr = effectiveSource ? (SOURCE_ABBR[effectiveSource] ?? effectiveSource.toUpperCase()) : ''
  // 本地文件没有「换源」「换音质」概念，徽标只做展示、不可点
  const canToggle = !!musicInfo && musicInfo.source !== 'local'

  const qualityBadge = useMemo(() => {
    if (!musicInfo || musicInfo.source === 'local') return null
    // ① 真实档位（这次流 / 这首歌上次播过的）
    const actualQuality = (streamQuality.musicId === musicInfo.id ? streamQuality.quality : null) ??
      getPlayedQuality(musicInfo.id)
    if (actualQuality) return getQualityBadge(actualQuality, t)
    // ② 还没取到链：单曲覆盖 > 设置
    const override = getQualityOverride(musicInfo.id)
    if (override) return getQualityBadge(override, t)
    try {
      const quality = getPlayQuality(playQuality as LX.Quality, musicInfo as LX.Music.MusicInfoOnline)
      return getQualityBadge(quality, t)
    } catch {
      return null
    }
  }, [musicInfo, playQuality, t, streamQuality])

  if (!musicInfo) return null

  return (
    <View style={vertical ? styles.col : inline ? styles.rowInline : styles.row}>
      <TouchableOpacity
        activeOpacity={0.6}
        disabled={!canToggle}
        onPress={openPlaySourcePanel}
        style={styles.touch}
        hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
      >
        <Badge type="tertiary">{abbr}</Badge>
      </TouchableOpacity>
      {qualityBadge
        ? (
          <TouchableOpacity
            activeOpacity={0.6}
            disabled={!canToggle}
            onPress={openPlayQualityPanel}
            hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
            style={vertical ? styles.qualityTouchCol : styles.qualityTouch}
          >
            <Badge type={qualityBadge.type}>{qualityBadge.label}</Badge>
          </TouchableOpacity>
          )
        : null}
    </View>
  )
})

const styles = createStyle({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 4,
  },
  rowInline: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
    marginLeft: 6,
  },
  // 竖向排列（iPad 横屏：贴在播放按钮左侧）。两个徽标**居中对齐**——
  // 右对齐时 QQ 与 SQ 宽度不同会显得参差（用户反馈「不美观」）。
  col: {
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
  },
  qualityTouch: {
    marginLeft: 2,
  },
  qualityTouchCol: {
    marginTop: 5,
  },
  // 徽标本身只有 9pt 字高，可点区域靠内边距 + hitSlop 撑到 ~24pt，
  // 否则在播放页想点中它得瞄半天（用户实测反馈的典型小控件问题）。
  touch: {
    paddingVertical: 3,
    paddingHorizontal: 2,
  },
})
