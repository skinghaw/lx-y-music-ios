import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { TouchableOpacity, View } from 'react-native'

import Text from '@/components/common/Text'
import { Icon } from '@/components/common/Icon'
import { useI18n } from '@/lang'
import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import { updateSetting } from '@/core/common'
import { createStyle } from '@/utils/tools'
import { designRadius, designSpacing } from '@/theme/DesignTokens'
import { normalizeDisabledPlatforms, normalizePlatformOrder } from '@/config/playStrategy'
import SubTitle from '../../components/SubTitle'

type OrderSettingKey = 'player.platformOrder'

interface Props {
  titleKey: string
  tipKey: string
  orderSettingKey: OrderSettingKey
  /**
   * 传入时该列表额外提供勾选框（勾选 = 参与换平台；未勾选 = 不参与）。
   */
  disabledSettingKey?: 'player.platformDisabled'
}

/**
 * 有序**平台**列表：上移 / 下移 / 勾选。
 *
 * 这里排的是音乐平台（kw/kg/tx/wy/mg…），不是「自定义源管理」里的音源脚本。
 * 音源脚本由 `common.apiSource` 决定、一次只有一个生效，不存在「排序」这回事。
 *
 * 关键点（历史 bug）：旧实现只调用 updateSetting 写设置，再靠 useSettingValue 回读
 * 驱动重渲染。设置值如果因为写入路径、数组引用比较、订阅时机等原因没有触发重渲染，
 * 点击后 UI 就一动不动 —— 也就是用户反馈的「按钮没有生效」。
 * 这里改成**组件内 local state 立即更新**，同时写回设置持久化；回读只作为
 * 外部变化（如 WebDAV 同步下来新的顺序）的兜底同步。
 */
export default memo(({ titleKey, tipKey, orderSettingKey, disabledSettingKey }: Props) => {
  const t = useI18n()
  const theme = useTheme()
  const sourceNameType = useSettingValue('common.sourceNameType')

  const settingOrder = useSettingValue(orderSettingKey)
  const settingDisabled = useSettingValue(
    (disabledSettingKey ?? 'player.platformDisabled') as 'player.platformDisabled',
  )

  const [order, setOrder] = useState<string[]>(() => normalizePlatformOrder(settingOrder))
  const [disabled, setDisabled] = useState<string[]>(() => normalizeDisabledPlatforms(settingDisabled))

  // 外部变化（同步 / 其它页面修改）回灌本地状态；只在真正不同的时候 setState，
  // 避免「本地写 → 设置回读 → 覆盖本地」的抖动
  useEffect(() => {
    const next = normalizePlatformOrder(settingOrder)
    setOrder(prev => prev.join('|') === next.join('|') ? prev : next)
  }, [settingOrder])

  useEffect(() => {
    if (!disabledSettingKey) return
    const next = normalizeDisabledPlatforms(settingDisabled)
    setDisabled(prev => prev.join('|') === next.join('|') ? prev : next)
  }, [settingDisabled, disabledSettingKey])

  const move = useCallback((index: number, delta: number) => {
    const target = index + delta
    if (target < 0 || target >= order.length) return
    const next = [...order]
    next[index] = order[target]
    next[target] = order[index]
    // 先更新本地状态（点击立即生效），再写回设置持久化；
    // 不依赖 useSettingValue 回读来驱动重渲染，避免「点了没反应」
    setOrder(next)
    updateSetting({ [orderSettingKey]: next } as Partial<LX.AppSetting>)
  }, [order, orderSettingKey])

  const toggleDisabled = useCallback((source: string) => {
    if (!disabledSettingKey) return
    const next = disabled.includes(source)
      ? disabled.filter(id => id !== source)
      : [...disabled, source]
    setDisabled(next)
    updateSetting({ [disabledSettingKey]: next } as Partial<LX.AppSetting>)
  }, [disabled, disabledSettingKey])

  const rows = useMemo(() => order.map((source, index) => {
    const enabled = !disabled.includes(source)
    const isFirst = index === 0
    const isLast = index === order.length - 1
    return (
      <View key={source} style={[styles.row, { borderColor: theme['c-primary-alpha-100'] }]}>
        {disabledSettingKey
          ? (
            <TouchableOpacity
              style={styles.checkArea}
              activeOpacity={0.7}
              onPress={() => { toggleDisabled(source) }}
            >
              <View style={[
                styles.checkbox,
                { borderColor: enabled ? theme['c-primary'] : theme['c-550'] },
                enabled ? { backgroundColor: theme['c-primary'] } : null,
              ]}>
                {enabled ? <Icon name="checkbox-marked" size={10} color={theme['c-primary-font']} /> : null}
              </View>
              <Text
                numberOfLines={1}
                size={14}
                color={enabled ? theme['c-font'] : theme['c-font-label']}
                style={styles.rowLabel}
              >
                {t(`source_${sourceNameType}_${source}` as any)}
              </Text>
            </TouchableOpacity>
            )
          : (
            <Text numberOfLines={1} size={14} style={styles.rowLabel}>
              {t(`source_${sourceNameType}_${source}` as any)}
            </Text>
            )}
        <Text size={12} color={theme['c-font-label']} style={styles.indexText}>{index + 1}</Text>
        <TouchableOpacity
          activeOpacity={0.6}
          disabled={isFirst}
          onPress={() => { move(index, -1) }}
          style={styles.arrowBtn}
          hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
        >
          <Icon
            name="chevron-left"
            size={14}
            color={isFirst ? theme['c-450'] : theme['c-primary']}
            style={styles.arrowUp}
          />
        </TouchableOpacity>
        <TouchableOpacity
          activeOpacity={0.6}
          disabled={isLast}
          onPress={() => { move(index, 1) }}
          style={styles.arrowBtn}
          hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
        >
          <Icon
            name="chevron-left"
            size={14}
            color={isLast ? theme['c-450'] : theme['c-primary']}
            style={styles.arrowDown}
          />
        </TouchableOpacity>
      </View>
    )
  }), [order, disabled, disabledSettingKey, theme, sourceNameType, t, move, toggleDisabled])

  return (
    <SubTitle title={t(titleKey as any)}>
      <View style={styles.list}>{rows}</View>
      <Text style={styles.tip} size={11} color={theme['c-font-label']}>{t(tipKey as any)}</Text>
    </SubTitle>
  )
})

const styles = createStyle({
  list: {
    flexDirection: 'column',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: designRadius.md,
    paddingLeft: designSpacing.sm,
    paddingRight: designSpacing.xs,
    paddingVertical: 6,
    marginBottom: 6,
  },
  checkArea: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
  },
  checkbox: {
    width: 16,
    height: 16,
    borderRadius: 4,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: designSpacing.xs,
  },
  rowLabel: {
    flex: 1,
  },
  indexText: {
    minWidth: 16,
    textAlign: 'right',
    marginRight: 2,
  },
  arrowBtn: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  arrowUp: {
    transform: [{ rotate: '90deg' }],
  },
  arrowDown: {
    transform: [{ rotate: '-90deg' }],
  },
  tip: {
    marginTop: designSpacing.xs,
    lineHeight: 16,
  },
})
