import { memo, useCallback, useMemo } from 'react'

import { View, TouchableOpacity, StyleSheet } from 'react-native'

import Text from '@/components/common/Text'
import SubTitle from '../../components/SubTitle'
import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import { useI18n } from '@/lang'
import { updateSetting } from '@/core/common'
import {
  PLAYBACK_STRATEGY_OPTIONS,
  strategyIdFromFailureStrategy,
  type PlaybackStrategyId,
} from '@/config/autoSwitchStrategy'

// 「播放策略」4 选 1（复刻 KMusic 截图 IMG_1679 的「播放策略」分组）。
// 每个选项带标题 + 副标题说明，选中的打勾。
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
    <SubTitle title={t('auto_switch_strategy_playback_strategy')}>
      <Text style={styles.hint} color={theme['c-font-label']} size={12}>
        {t('auto_switch_strategy_playback_strategy_tip')}
      </Text>
      <View style={styles.list}>
        {PLAYBACK_STRATEGY_OPTIONS.map((option) => {
          const active = option.id === currentId
          return (
            <TouchableOpacity
              key={option.id}
              style={[
                styles.item,
                // 选中态用低透明度主色底（alpha 0.1），避免深底 + 同色文字看不清
                active && { backgroundColor: theme['c-primary-light-100-alpha-900'] },
              ]}
              activeOpacity={0.6}
              onPress={() => handleSelect(option.id)}
            >
              <View style={styles.itemLeft}>
                <Text style={styles.itemTitle} color={active ? theme['c-primary'] : undefined}>
                  {t(option.titleKey)}
                </Text>
                <Text style={styles.itemDesc} color={theme['c-600']} size={12}>
                  {t(option.descKey)}
                </Text>
              </View>
              {active ? (
                <Text style={styles.check} color={theme['c-primary']} size={18}>
                  ✓
                </Text>
              ) : null}
            </TouchableOpacity>
          )
        })}
      </View>
    </SubTitle>
  )
})

const styles = StyleSheet.create({
  hint: {
    marginBottom: 8,
    lineHeight: 17,
  },
  list: {
    borderRadius: 8,
    overflow: 'hidden',
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(128, 128, 128, 0.2)',
  },
  itemLeft: {
    flex: 1,
    paddingRight: 10,
  },
  itemTitle: {
    fontSize: 15,
    marginBottom: 3,
  },
  itemDesc: {
    lineHeight: 17,
  },
  check: {
    fontWeight: 'bold',
  },
})

export default PlaybackStrategySelector
