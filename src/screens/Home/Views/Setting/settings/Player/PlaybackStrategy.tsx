import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { TouchableOpacity, View } from 'react-native'

import CheckBox from '@/components/common/CheckBox'
import Text from '@/components/common/Text'
import { Icon } from '@/components/common/Icon'
import { useI18n } from '@/lang'
import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import { updateSetting } from '@/core/common'
import { createStyle } from '@/utils/tools'
import { designRadius, designSpacing } from '@/theme/DesignTokens'
import {
  DEFAULT_FAILOVER_CHAIN,
  FAILOVER_STEP_IDS,
  normalizeFailoverChain,
  type FailoverStep,
  type PlayStrategy,
} from '@/config/playStrategy'
import SubTitle from '../../components/SubTitle'

/**
 * 播放失败处理（2026-11-09 用户需求：顺序要能自己调）。
 *
 * 两层：
 *   1) 换源方式：决定「切换音源」这一步按哪张顺序表排候选（参与音源 / 平台优先级）；
 *   2) 失败处理顺序：三步（换源 / 降音质 / 下一首）可上移、下移、取消勾选。
 *
 * 交互与样式**沿用「参与自动换源的音源」那张表**（SourceOrderEditor）：
 * 勾选框 + 名称 + 序号 + 左右箭头。之前自创的步骤卡片风格与设置页其它项不一致，
 * 用户明确要求保持原版风格。
 *
 * 写设置的教训：必须**先更新本地 state 再写设置**。只靠 useSettingValue 回读驱动
 * 重渲染，一旦写入路径没触发订阅（例如键不在 DEEP_KEYS 白名单里被静默丢弃），
 * 点按钮就完全没反应 —— 用户说的「好像写死的逻辑」正是这种情况。
 */

const STEP_LABEL_KEY: Record<FailoverStep, string> = {
  switchSource: 'setting_play_failover_step_source',
  lowerQuality: 'setting_play_failover_step_quality',
  playNext: 'setting_play_failover_step_next',
}

const SWITCH_MODE_OPTIONS: Array<{ id: PlayStrategy, nameKey: string }> = [
  { id: 'toggleSource', nameKey: 'setting_play_failure_toggle_source' },
  { id: 'togglePlatform', nameKey: 'setting_play_failure_toggle_platform' },
]

export default memo(() => {
  const t = useI18n()
  const theme = useTheme()
  const strategy = useSettingValue('player.playStrategy') as PlayStrategy
  const settingChain = useSettingValue('player.failoverChain')

  const [chain, setChain] = useState<FailoverStep[]>(() => normalizeFailoverChain(settingChain))

  // 外部变化（同步 / 其它入口）回灌；只有真的不同才覆盖，避免抖动
  useEffect(() => {
    const next = normalizeFailoverChain(settingChain)
    setChain(prev => prev.join('|') === next.join('|') ? prev : next)
  }, [settingChain])

  const writeChain = useCallback((next: FailoverStep[]) => {
    setChain(next)
    updateSetting({ 'player.failoverChain': next })
  }, [])

  const move = useCallback((index: number, delta: number) => {
    const target = index + delta
    if (target < 0 || target >= chain.length) return
    const next = [...chain]
    next[index] = chain[target]
    next[target] = chain[index]
    writeChain(next)
  }, [chain, writeChain])

  // 勾掉 = 这一步不参与（playNext 是保底，不允许取消）
  const toggleStep = useCallback((step: FailoverStep) => {
    if (step === 'playNext') return
    if (chain.includes(step)) {
      writeChain(chain.filter(item => item !== step))
    } else {
      const nextIndex = chain.indexOf('playNext')
      const next = [...chain]
      if (nextIndex < 0) next.push(step)
      else next.splice(nextIndex, 0, step)
      writeChain(next)
    }
  }, [chain, writeChain])

  // 列表展示全部三步（含未启用的），与「参与音源」那张表一致：
  // 勾掉的行仍在列表里、只是变灰 —— 用户能看到「有这一步但没启用」。
  const rows = useMemo(() => FAILOVER_STEP_IDS.map((step) => {
    const enabled = chain.includes(step)
    const index = chain.indexOf(step)
    // 序号只对已启用的有意义；未启用显示为「-」
    const label = enabled ? String(index + 1) : '-'
    const isFirst = !enabled || index === 0
    const isLast = !enabled || index === chain.length - 1
    const locked = step === 'playNext'
    return (
      <View key={step} style={[styles.row, { borderColor: theme['c-primary-alpha-100'] }]}>
        <TouchableOpacity
          style={styles.checkArea}
          activeOpacity={locked ? 1 : 0.7}
          disabled={locked}
          onPress={() => { toggleStep(step) }}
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
            {t(STEP_LABEL_KEY[step] as any)}
          </Text>
        </TouchableOpacity>
        <Text size={12} color={theme['c-font-label']} style={styles.indexText}>{label}</Text>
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
  }), [chain, theme, t, move, toggleStep])

  return (
    <SubTitle title={t('setting_play_strategy')}>
      <Text style={styles.groupTitle} size={13} color={theme['c-font']}>
        {t('setting_play_switch_mode')}
      </Text>
      <View style={styles.list}>
        {SWITCH_MODE_OPTIONS.map(option => (
          <CheckBox
            key={option.id}
            block
            need
            marginBottom={5}
            check={strategy === option.id}
            label={t(option.nameKey as any)}
            onChange={() => { updateSetting({ 'player.playStrategy': option.id }) }}
          />
        ))}
      </View>

      <Text style={styles.groupTitle} size={13} color={theme['c-font']}>
        {t('setting_play_failover_chain')}
      </Text>
      <View style={styles.list}>{rows}</View>

      <TouchableOpacity
        onPress={() => { writeChain([...DEFAULT_FAILOVER_CHAIN]) }}
        style={styles.resetBtn}
      >
        <Text size={12} color={theme['c-primary']}>{t('setting_play_failover_chain_reset')}</Text>
      </TouchableOpacity>

      <Text style={styles.tip} size={11} color={theme['c-font-label']}>
        {t('setting_play_strategy_tip')}
      </Text>
    </SubTitle>
  )
})

const styles = createStyle({
  list: {
    flexDirection: 'column',
  },
  groupTitle: {
    marginTop: designSpacing.xs,
    marginBottom: 6,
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
  resetBtn: {
    alignSelf: 'flex-start',
    marginTop: 2,
    paddingVertical: 6,
  },
  tip: {
    marginTop: designSpacing.xs,
    lineHeight: 16,
  },
})
