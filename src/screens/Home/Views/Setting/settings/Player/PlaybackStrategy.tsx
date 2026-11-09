import { memo, useCallback, useMemo } from 'react'
import { View, TouchableOpacity } from 'react-native'

import CheckBox from '@/components/common/CheckBox'
import Text from '@/components/common/Text'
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
 * 播放失败处理（2026-11-09 用户需求：策略顺序要能自己调）。
 *
 * 旧版是「4 选 1」，用户只能挑一条路；实际听歌想要的是「先换平台 → 再降音质 →
 * 最后下一首」这种**顺序**。所以这里拆成两层：
 *   1) 换源方式：决定「换源」这一步按哪张顺序表排候选（参与音源 / 平台优先级）；
 *   2) 失败处理顺序：三步（换源 / 降音质 / 下一首）可上移、下移、删掉、加回。
 *
 * 「播放下一首」不允许删除 —— 它是保底动作，删了会让播放器停在错误态。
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
  const chainValue = useSettingValue('player.failoverChain')
  const chain = useMemo(() => normalizeFailoverChain(chainValue), [chainValue])
  const disabledSteps = useMemo(
    () => FAILOVER_STEP_IDS.filter(step => !chain.includes(step)),
    [chain],
  )

  const writeChain = useCallback((next: FailoverStep[]) => {
    updateSetting({ 'player.failoverChain': next })
  }, [])

  const handleMove = useCallback((index: number, dir: -1 | 1) => {
    const target = index + dir
    if (target < 0 || target >= chain.length) return
    const next = [...chain]
    const [moved] = next.splice(index, 1)
    if (!moved) return
    next.splice(target, 0, moved)
    writeChain(next)
  }, [chain, writeChain])

  const handleRemove = useCallback((index: number) => {
    const step = chain[index]
    // playNext 是保底动作，不允许删
    if (!step || step === 'playNext') return
    writeChain(chain.filter((_, i) => i !== index))
  }, [chain, writeChain])

  const handleAdd = useCallback((step: FailoverStep) => {
    if (chain.includes(step)) return
    // 插到「下一首」之前：恢复动作应该在放弃之前执行
    const nextIndex = chain.indexOf('playNext')
    const next = [...chain]
    if (nextIndex < 0) next.push(step)
    else next.splice(nextIndex, 0, step)
    writeChain(next)
  }, [chain, writeChain])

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
      <View style={styles.list}>
        {chain.map((step, index) => (
          <View
            key={step}
            style={[styles.stepRow, { backgroundColor: theme['c-primary-light-900-alpha-200'] }]}
          >
            <Text style={styles.stepIndex} size={12} color={theme['c-font-label']}>
              {index + 1}
            </Text>
            <Text style={styles.stepLabel} size={14} color={theme['c-font']} numberOfLines={1}>
              {t(STEP_LABEL_KEY[step] as any)}
            </Text>
            <TouchableOpacity
              onPress={() => { handleMove(index, -1) }}
              disabled={index === 0}
              style={[styles.iconBtn, index === 0 ? styles.iconBtnDisabled : null]}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            >
              <Text size={15} color={index === 0 ? theme['c-350'] : theme['c-primary']}>↑</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => { handleMove(index, 1) }}
              disabled={index === chain.length - 1}
              style={[styles.iconBtn, index === chain.length - 1 ? styles.iconBtnDisabled : null]}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            >
              <Text size={15} color={index === chain.length - 1 ? theme['c-350'] : theme['c-primary']}>↓</Text>
            </TouchableOpacity>
            {step === 'playNext'
              ? <View style={styles.iconBtn} />
              : (
                <TouchableOpacity
                  onPress={() => { handleRemove(index) }}
                  style={styles.iconBtn}
                  hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                >
                  <Text size={15} color={theme['c-350']}>×</Text>
                </TouchableOpacity>
                )}
          </View>
        ))}
      </View>

      {disabledSteps.length
        ? (
          <View style={styles.disabledBlock}>
            <Text size={11} color={theme['c-font-label']}>
              {t('setting_play_failover_disabled')}
            </Text>
            <View style={styles.disabledRow}>
              {disabledSteps.map(step => (
                <TouchableOpacity
                  key={step}
                  onPress={() => { handleAdd(step) }}
                  style={[styles.addChip, { backgroundColor: theme['c-primary-background'] }]}
                >
                  <Text size={12} color={theme['c-primary']}>
                    {`＋ ${t(STEP_LABEL_KEY[step] as any)}`}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>
          )
        : null}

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
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 44,
    paddingLeft: designSpacing.sm,
    paddingRight: designSpacing.xs,
    marginBottom: 5,
    borderRadius: designRadius.sm,
  },
  stepIndex: {
    width: 18,
  },
  stepLabel: {
    flex: 1,
    flexShrink: 1,
  },
  iconBtn: {
    width: 30,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnDisabled: {
    opacity: 0.4,
  },
  disabledBlock: {
    marginTop: designSpacing.xs,
  },
  disabledRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 6,
    gap: designSpacing.xs,
  },
  addChip: {
    paddingHorizontal: designSpacing.sm,
    paddingVertical: 6,
    borderRadius: designRadius.pill,
  },
  resetBtn: {
    alignSelf: 'flex-start',
    marginTop: designSpacing.sm,
    paddingVertical: 6,
  },
  tip: {
    marginTop: designSpacing.xs,
    lineHeight: 16,
  },
})
