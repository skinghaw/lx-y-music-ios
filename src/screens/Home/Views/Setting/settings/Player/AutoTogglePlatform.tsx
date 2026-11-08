import { memo, useCallback, useMemo } from 'react'

import { View, TouchableOpacity, StyleSheet } from 'react-native'

import Text from '@/components/common/Text'
import { Icon } from '@/components/common/Icon'
import CheckBoxItem from '../../components/CheckBoxItem'
import SubTitle from '../../components/SubTitle'
import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import { useI18n } from '@/lang'
import { updateSetting } from '@/core/common'
import { AUTO_TOGGLE_SOURCE_IDS } from '@/config/autoSwitchStrategy'

// 「自动换平台」分组（复刻 KMusic 截图 IMG_1679 的「自动换平台」分组）。
// 开关 + 平台优先级列表（上移/下移 + 移除）。
const AutoTogglePlatform = memo(() => {
  const t = useI18n()
  const theme = useTheme()
  const enable = useSettingValue('player.enableAutoTogglePlatform')
  const platformPriority = useSettingValue('player.platformPriority') as string[] | undefined

  // 参与自动换平台的平台列表：
  // - 未自定义（undefined / null）→ 默认全平台（保持原有行为）
  // - 已自定义（数组）→ 严格按保存的顺序；用户点 ✕ 移除的平台不再自动补回
  const platformIds = useMemo(() => {
    if (Array.isArray(platformPriority)) return platformPriority
    return [...AUTO_TOGGLE_SOURCE_IDS]
  }, [platformPriority])

  const sourceLabel = useCallback(
    (id: string) => t(`source_alias_${id}`) || t(`source_${id}`) || id,
    [t]
  )

  const setEnable = useCallback((val: boolean) => {
    updateSetting({ 'player.enableAutoTogglePlatform': val })
  }, [])

  const move = useCallback(
    (index: number, delta: number) => {
      const next = [...platformIds]
      const target = index + delta
      if (target < 0 || target >= next.length) return
      const [item] = next.splice(index, 1)
      next.splice(target, 0, item)
      updateSetting({ 'player.platformPriority': next })
    },
    [platformIds]
  )

  const removePlatform = useCallback(
    (id: string) => {
      const next = platformIds.filter((p) => p !== id)
      updateSetting({ 'player.platformPriority': next })
    },
    [platformIds]
  )

  const addPlatform = useCallback(
    (id: string) => {
      if (platformIds.includes(id)) return
      updateSetting({ 'player.platformPriority': [...platformIds, id] })
    },
    [platformIds]
  )

  // 已被移除、可重新加回的平台
  const inactiveIds = useMemo(
    () => AUTO_TOGGLE_SOURCE_IDS.filter((id) => !platformIds.includes(id)),
    [platformIds]
  )

  return (
    <SubTitle
      title={t('auto_switch_strategy_toggle_platform')}
      collapsible
      sectionId="setting_play_auto_toggle_platform"
    >
      <CheckBoxItem
        check={enable}
        onChange={setEnable}
        label={t('auto_switch_strategy_toggle_platform_enable')}
        helpDesc={t('auto_switch_strategy_toggle_platform_tip')}
      />
      {enable ? (
        <View style={styles.list}>
          {platformIds.map((id, index) => (
            <View key={id} style={styles.row}>
              <View style={styles.rowInfo}>
                <Text style={styles.rowLabel} color={theme['c-font']} numberOfLines={1}>
                  {index + 1}. {sourceLabel(id)}
                </Text>
                <Text style={styles.rowSub} size={11} color={theme['c-font-label']} numberOfLines={1}>
                  {t('auto_switch_strategy_platform_order_tip')}
                </Text>
              </View>
              <View style={styles.rowActions}>
                <TouchableOpacity
                  style={styles.iconBtn}
                  disabled={index === 0}
                  onPress={() => move(index, -1)}
                >
                  {/* chevron-left 旋转 90° 作上移箭头，与项目自带图标保持同一套字形 */}
                  <View style={{ transform: [{ rotate: '90deg' }] }}>
                    <Icon
                      name="chevron-left"
                      size={17}
                      color={index === 0 ? theme['c-400'] : theme['c-primary']}
                    />
                  </View>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.iconBtn}
                  disabled={index === platformIds.length - 1}
                  onPress={() => move(index, 1)}
                >
                  <View style={{ transform: [{ rotate: '-90deg' }] }}>
                    <Icon
                      name="chevron-left"
                      size={17}
                      color={index === platformIds.length - 1 ? theme['c-400'] : theme['c-primary']}
                    />
                  </View>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.iconBtn}
                  disabled={platformIds.length <= 1}
                  onPress={() => removePlatform(id)}
                >
                  <Icon
                    name="close"
                    size={15}
                    color={platformIds.length <= 1 ? theme['c-400'] : theme['c-500']}
                  />
                </TouchableOpacity>
              </View>
            </View>
          ))}
        </View>
      ) : null}
      {enable && inactiveIds.length ? (
        <>
          <Text style={styles.sectionLabel} color={theme['c-font-label']} size={12}>
            {t('auto_switch_strategy_platform_add')}
          </Text>
          <View style={styles.list}>
            {inactiveIds.map((id) => (
              <View key={id} style={styles.row}>
                <Text style={styles.rowLabel} numberOfLines={1} color={theme['c-600']}>
                  {sourceLabel(id)}
                </Text>
                <TouchableOpacity style={styles.iconBtn} onPress={() => addPlatform(id)}>
                  <Text color={theme['c-primary']} size={15}>
                    ＋
                  </Text>
                </TouchableOpacity>
              </View>
            ))}
          </View>
        </>
      ) : null}
    </SubTitle>
  )
})

const styles = StyleSheet.create({
  sectionLabel: {
    marginTop: 10,
    marginBottom: 6,
  },
  list: {
    borderRadius: 8,
    overflow: 'hidden',
    marginTop: 4,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(128, 128, 128, 0.2)',
  },
  rowLabel: {
    flexGrow: 1,
    flexShrink: 1,
    fontSize: 15,
  },
  rowInfo: {
    flexGrow: 1,
    flexShrink: 1,
    paddingRight: 8,
  },
  rowSub: {
    marginTop: 2,
  },
  rowActions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  iconBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
})

export default AutoTogglePlatform
