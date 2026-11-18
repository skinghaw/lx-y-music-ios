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
import {
  DEFAULT_FAILOVER_CHAIN,
  FAILOVER_STEP_IDS,
  normalizeFailoverChain,
  type FailoverStep,
} from '@/config/playStrategy'
import SubTitle from '../../components/SubTitle'

/**
 * 播放失败处理顺序（可自行调整）。
 *
 * 2026-11-09 用户第 3 次反馈「顺序调不动」。前两次都以为是持久化问题（DEEP_KEYS
 * 白名单 / 先更新本地 state），真正的根因在这里：**列表一直按 FAILOVER_STEP_IDS 的
 * 固定顺序渲染**，上下箭头只改了存下来的顺序和一个小序号，界面上行序纹丝不动，
 * 看起来就是「点了没反应、像写死的」。
 *
 * 现在渲染顺序 = 实际执行顺序：已启用的步骤按链顺序排在上面，未启用的排在下面并变灰。
 *
 * 「切换音源」与「切换平台」是两个**不同**的步骤（2026-11-18 用户纠正）：
 *   - 切换音源：换「自定义源管理」里的音源脚本（澜音音源、墨澜聚合音源…），
 *     歌和平台都不变，只是换个脚本实现去取链；
 *   - 切换平台：换到别的音乐平台（酷我/酷狗/QQ…），会去搜索同名歌。
 * 改文案时别再写成同一个东西 —— 之前的实现里这两步做的是同一件事，
 * 而真正的音源脚本从来没被失败链考虑过。
 */

const STEP_LABEL_KEY: Record<FailoverStep, string> = {
  switchSource: 'setting_play_failover_step_source',
  switchPlatform: 'setting_play_failover_step_platform',
  lowerQuality: 'setting_play_failover_step_quality',
  refreshUrl: 'setting_play_failover_step_refresh',
  playNext: 'setting_play_failover_step_next',
}

const STEP_DESC_KEY: Record<FailoverStep, string> = {
  switchSource: 'setting_play_failover_step_source_desc',
  switchPlatform: 'setting_play_failover_step_platform_desc',
  lowerQuality: 'setting_play_failover_step_quality_desc',
  refreshUrl: 'setting_play_failover_step_refresh_desc',
  playNext: 'setting_play_failover_step_next_desc',
}

export default memo(() => {
  const t = useI18n()
  const theme = useTheme()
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
    if (index < 0 || target < 0 || target >= chain.length) return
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

  // 渲染顺序 = 执行顺序：先已启用（按链顺序），再未启用（按步骤定义顺序）
  const orderedSteps = useMemo(() => [
    ...chain,
    ...FAILOVER_STEP_IDS.filter(step => !chain.includes(step)),
  ], [chain])

  const rows = orderedSteps.map((step) => {
    const enabled = chain.includes(step)
    const index = chain.indexOf(step)
    const locked = step === 'playNext'
    const isFirst = !enabled || index === 0
    const isLast = !enabled || index === chain.length - 1
    return (
      <View
        key={step}
        style={[
          styles.row,
          { borderColor: theme['c-primary-alpha-100'] },
          enabled ? null : styles.rowDisabled,
        ]}
      >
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
          <View style={styles.labelCol}>
            <Text
              numberOfLines={1}
              size={14}
              color={enabled ? theme['c-font'] : theme['c-font-label']}
            >
              {t(STEP_LABEL_KEY[step] as any)}
            </Text>
            <Text numberOfLines={1} size={11} color={theme['c-font-label']} style={styles.desc}>
              {t(STEP_DESC_KEY[step] as any)}
            </Text>
          </View>
        </TouchableOpacity>
        <Text size={12} color={theme['c-font-label']} style={styles.indexText}>
          {enabled ? String(index + 1) : '-'}
        </Text>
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
  })

  return (
    <SubTitle title={t('setting_play_strategy')}>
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
  rowDisabled: {
    opacity: 0.55,
  },
  checkArea: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
  },
  labelCol: {
    flex: 1,
  },
  desc: {
    marginTop: 2,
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
