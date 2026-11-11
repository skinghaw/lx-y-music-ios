// screens/Home/Views/Setting/components/LyricColorPicker.tsx
//
// 「未播放歌词颜色」的颜色选择控件（设置页与播放页设置弹层共用）。
//
// 为什么是「选颜色」而不是「加底板」：播放页只有当前唱到的那一行是主题色高亮，
// 其余行（还没唱到的、已经唱过的）统一是灰色。灰字直接压在动态壁纸（整屏模糊封面）上，
// 封面一旦是灰调/暗调就会撞在一起看不清。给歌词区铺底板能解决对比度，但会把整张壁纸
// 糊成一块纯色 —— 观感很差（用户 2026-11-11 明确否掉）。所以改成让用户直接决定
// 这一层灰：
//   · 跟随壁纸：按当前背景平均色的亮度自动选深灰/浅灰，切歌换壁纸时跟着变；
//   · 主题灰：历史外观（竖屏 c-450 / 横屏 c-350）；
//   · 白 / 浅灰 / 深灰 / 黑 / 自定义色：壁纸复杂时手动钉死一个。
//
// 控件本身不带标题，由调用方决定用 SubTitle（设置页）还是普通 Text（播放页弹层）。

import { memo, useCallback, useMemo, useState } from 'react'
import { View, TouchableOpacity } from 'react-native'

import Text from '@/components/common/Text'
import Input from '@/components/common/Input'
import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import { updateSetting } from '@/core/common'
import { createStyle } from '@/utils/tools'
import { designRadius, designSpacing, designTypography } from '@/theme/DesignTokens'
import { useI18n } from '@/lang'
import { useLyricInactiveColors } from '@/utils/hooks/useLyricInactiveColors'
import {
  LYRIC_COLOR_AUTO,
  LYRIC_COLOR_THEME,
  normalizeLyricColor,
} from '@/utils/lyricColor'

/** 固定色板：足够覆盖「壁纸太亮 / 太暗 / 太花」三种情况，又不必强制用户记色值 */
const PRESET_COLORS = [
  { id: '#ffffff', labelKey: 'setting_lyric_inactive_white' },
  { id: '#d9d9d9', labelKey: 'setting_lyric_inactive_light_gray' },
  { id: '#4d4d4d', labelKey: 'setting_lyric_inactive_dark_gray' },
  { id: '#141414', labelKey: 'setting_lyric_inactive_black' },
] as const

const Swatch = ({
  color,
  label,
  active,
  onPress,
}: {
  /** null = 「跟随壁纸」，此时圆点用当前算出来的实际颜色 */
  color: string | null
  label: string
  active: boolean
  onPress: () => void
}) => {
  const theme = useTheme()

  return (
    <TouchableOpacity
      activeOpacity={0.6}
      onPress={onPress}
      style={[
        styles.pill,
        {
          borderColor: active ? theme['c-primary'] : theme['c-border-background'],
          backgroundColor: active ? theme['c-primary-light-900-alpha-200'] : 'transparent',
        },
      ]}
    >
      <View
        style={[
          styles.dot,
          {
            backgroundColor: color ?? 'transparent',
            borderColor: color ? 'rgba(128,128,128,0.45)' : theme['c-font-label'],
            // 「跟随壁纸」用虚边框示意它不是固定色
            borderStyle: color ? 'solid' : 'dashed',
          },
        ]}
      />
      <Text size={designTypography.caption} color={active ? theme['c-primary-font'] : theme['c-font']}>
        {label}
      </Text>
    </TouchableOpacity>
  )
}

export default memo(() => {
  const t = useI18n()
  const theme = useTheme()
  const value = useSettingValue('theme.lyricInactiveColor') ?? LYRIC_COLOR_AUTO
  // 当前实际生效的颜色：给「跟随壁纸」的圆点做实时示意
  const effective = useLyricInactiveColors()

  const [customText, setCustomText] = useState(() => (
    value !== LYRIC_COLOR_AUTO && value !== LYRIC_COLOR_THEME ? value : ''
  ))

  const isPreset = useMemo(
    () => PRESET_COLORS.some(item => item.id === value),
    [value],
  )
  const isCustom = value !== LYRIC_COLOR_AUTO && value !== LYRIC_COLOR_THEME && !isPreset

  const setValue = useCallback((next: string) => {
    updateSetting({ 'theme.lyricInactiveColor': next })
  }, [])

  const handleCustomBlur = useCallback(() => {
    const normalized = normalizeLyricColor(customText)
    if (!normalized) {
      // 非法输入：回滚成当前生效值，避免留下一个写不进去的脏状态
      setCustomText(isCustom ? value : '')
      return
    }
    setCustomText(normalized)
    if (normalized !== value) setValue(normalized)
  }, [customText, isCustom, value, setValue])

  return (
    <View>
      <View style={styles.row}>
        <Swatch
          color={effective.color}
          label={t('setting_lyric_inactive_auto')}
          active={value === LYRIC_COLOR_AUTO}
          onPress={() => { setValue(LYRIC_COLOR_AUTO) }}
        />
        <Swatch
          color={theme['c-450']}
          label={t('setting_lyric_inactive_theme')}
          active={value === LYRIC_COLOR_THEME}
          onPress={() => { setValue(LYRIC_COLOR_THEME) }}
        />
        {PRESET_COLORS.map(({ id, labelKey }) => (
          <Swatch
            key={id}
            color={id}
            label={t(labelKey)}
            active={value === id}
            onPress={() => { setValue(id) }}
          />
        ))}
      </View>

      {/* 自定义色：手输十六进制。选中的色值会自动带出来，不用重复输入 */}
      <View style={styles.customRow}>
        <Text size={designTypography.caption} color={theme['c-font-label']}>
          {t('setting_lyric_inactive_custom')}
        </Text>
        <Input
          value={customText}
          placeholder={t('setting_lyric_inactive_custom_placeholder')}
          onChangeText={setCustomText}
          onBlur={handleCustomBlur}
          autoCapitalize="none"
          autoCorrect={false}
          style={{
            ...styles.input,
            backgroundColor: theme['c-primary-input-background'],
            borderColor: isCustom ? theme['c-primary'] : theme['c-border-background'],
          }}
        />
        <View
          style={[
            styles.dot,
            {
              backgroundColor: isCustom ? value : 'transparent',
              borderColor: theme['c-border-background'],
            },
          ]}
        />
      </View>
    </View>
  )
})

const styles = createStyle({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: designSpacing.xs,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 30,
    paddingHorizontal: designSpacing.sm,
    borderRadius: designRadius.pill,
    borderWidth: 1,
  },
  dot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 1,
  },
  customRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: designSpacing.xs,
    marginTop: designSpacing.sm,
  },
  input: {
    flexGrow: 1,
    flexShrink: 1,
    height: 34,
    paddingLeft: designSpacing.sm,
    borderRadius: designRadius.sm,
    borderWidth: 1,
  },
})
