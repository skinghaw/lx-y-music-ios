import { memo, useCallback, useMemo } from 'react'

import { View, TouchableOpacity } from 'react-native'

import Text from '@/components/common/Text'
import Checkbox from '@/components/common/CheckBox/Checkbox'
import SubTitle from '../../components/SubTitle'
import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import { useI18n } from '@/lang'
import { createStyle } from '@/utils/tools'
import { updateSetting } from '@/core/common'
import {
  PLAYBACK_STRATEGY_OPTIONS,
  strategyIdFromFailureStrategy,
  type PlaybackStrategyId,
} from '@/config/autoSwitchStrategy'

// 「播放策略」4 选 1（复刻 KMusic 截图 IMG_1679 的「播放策略」分组）。
//
// 用 LX-Y 自带的 Checkbox 控件画勾选（而不是自己画 ✓ 字符），
// 保证和设置里其它单选项（如「音质」选择）视觉完全一致。
// 缩进由 SubTitle 提供（paddingLeft: 25），这里不再加左内边距，避免双重缩进。
const PlaybackStrategySelector = memo(() => {
  const t = useI18n()
  const theme = useTheme()
  const failureStrategy = useSettingValue('player.failureStrategy')
  const currentId = useMemo(
    () => strategyIdFromFailureStrategy(failureStrategy),
    [failureStrategy]
  )

  const handleSelect = useCallback((id: PlaybackStrategyId) => {
    const option = PLAYBACK_STRATEGY_OPTIONS.find((o) => o.id === id)
    if (!option) return
    // 同时写入播放策略 id（用于显示）与对应的失败策略顺序（用于实际执行）
    updateSetting({
      'player.playbackStrategy': id,
      'player.failureStrategy': option.failureStrategy,
    })
  }, [])

  return (
    <SubTitle
      title={t('auto_switch_strategy_playback_strategy')}
      collapsible
      sectionId="setting_play_playback_strategy"
    >
      <Text style={styles.hint} color={theme['c-font-label']} size={12}>
        {t('auto_switch_strategy_playback_strategy_tip')}
      </Text>
      <View style={styles.list}>
        {PLAYBACK_STRATEGY_OPTIONS.map((option) => {
          const active = option.id === currentId
          return (
            <TouchableOpacity
              key={option.id}
              style={[styles.item, active && { backgroundColor: theme['c-primary-light-100-alpha-900'] }]}
              activeOpacity={0.6}
              onPress={() => handleSelect(option.id)}
            >
              <Checkbox
                status={active ? 'checked' : 'unchecked'}
                tintColors={{ true: theme['c-primary'], false: theme['c-600'] }}
              />
              <View style={styles.texts}>
                <Text size={15}>{t(option.titleKey)}</Text>
                <Text style={styles.desc} size={12} color={theme['c-font-label']}>
                  {t(option.descKey)}
                </Text>
              </View>
            </TouchableOpacity>
          )
        })}
      </View>
    </SubTitle>
  )
})

const styles = createStyle({
  hint: {
    marginBottom: 8,
    lineHeight: 17,
  },
  list: {
    flexDirection: 'column',
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    paddingRight: 12,
    borderRadius: 8,
  },
  texts: {
    flexGrow: 1,
    flexShrink: 1,
    marginLeft: 4,
  },
  desc: {
    marginTop: 3,
    lineHeight: 16,
  },
})

export default PlaybackStrategySelector
