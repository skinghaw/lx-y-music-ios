import { memo } from 'react'
import { View } from 'react-native'

import CheckBox from '@/components/common/CheckBox'
import Text from '@/components/common/Text'
import { useI18n } from '@/lang'
import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import { updateSetting } from '@/core/common'
import { createStyle } from '@/utils/tools'
import { designSpacing } from '@/theme/DesignTokens'
import SubTitle from '../../components/SubTitle'
import CheckBoxItem from '../../components/CheckBoxItem'

/**
 * 播放失败兜底（2026-11-09 用户需求：播放失败策略要能手动调整）。
 *
 * 三个可调项，对应「能播就播、播不了就下一首、不要停」这条链的各个环节：
 *   1. 连续失败上限：没网时避免把整张歌单跳空（0 = 不限制，一直往下跳）；
 *   2. 单曲取链上限（秒）：一首歌花多久还没拿到播放地址就认定失败、进入换源/降音质；
 *   3. 自动跳下一首：总开关（关掉就停在错误状态，完全手动处理）。
 *
 * 策略本身（换源 / 换平台 / 降音质 / 直接下一首）与音源顺序在上一组设置里。
 */
const SKIP_LIMIT_OPTIONS = [
  { value: 0, labelKey: 'setting_play_failover_skip_limit_off' },
  { value: 3, labelKey: 'setting_play_failover_skip_limit_3' },
  { value: 4, labelKey: 'setting_play_failover_skip_limit_4' },
  { value: 8, labelKey: 'setting_play_failover_skip_limit_8' },
]

const URL_TIMEOUT_OPTIONS = [
  { value: 8, labelKey: 'setting_play_url_timeout_8' },
  { value: 12, labelKey: 'setting_play_url_timeout_12' },
  { value: 15, labelKey: 'setting_play_url_timeout_15' },
  { value: 20, labelKey: 'setting_play_url_timeout_20' },
  { value: 30, labelKey: 'setting_play_url_timeout_30' },
]

// 失败链每一步的等待时长。太短会导致「刚换源就判失败」，太长会让用户觉得卡住。
// 默认 5s（2026-11-19：用户实测 8s 一步就是「点了没反应」的体感来源）；
// 一次换源搜索 + 起播通常 2~4s，5s 留了一点余量；网络慢的用户可以调大。
const STEP_TIMEOUT_OPTIONS = [5, 8, 12, 18]

const OptionRow = ({ label, current, value, onChange }: {
  label: string
  current: number
  value: number
  onChange: (value: number) => void
}) => (
  <CheckBox
    block
    need
    marginBottom={5}
    check={current === value}
    label={label}
    onChange={() => { onChange(value) }}
  />
)

export default memo(() => {
  const t = useI18n()
  const theme = useTheme()
  const autoSkipOnError = useSettingValue('player.autoSkipOnError')
  const skipLimitValue = useSettingValue('player.failoverSkipLimit')
  const urlTimeoutValue = useSettingValue('player.playUrlTimeout')
  const stepTimeoutValue = useSettingValue('player.failoverStepTimeout')
  const skipLimit = Number(skipLimitValue) || 0
  const urlTimeout = Number(urlTimeoutValue) || 20
  const stepTimeout = Number(stepTimeoutValue) || 8

  return (
    <SubTitle title={t('setting_play_failover_title')}>
      <CheckBoxItem
        check={autoSkipOnError}
        onChange={(value) => { updateSetting({ 'player.autoSkipOnError': value }) }}
        helpDesc={t('setting_play_auto_skip_error_tip')}
        label={t('setting_play_auto_skip_error')}
      />

      <Text style={styles.subTitle} size={13} color={theme['c-font']}>
        {t('setting_play_failover_skip_limit')}
      </Text>
      <View style={styles.list}>
        {SKIP_LIMIT_OPTIONS.map(option => (
          <OptionRow
            key={option.value}
            label={t(option.labelKey as any)}
            current={skipLimit}
            value={option.value}
            onChange={(value) => { updateSetting({ 'player.failoverSkipLimit': value }) }}
          />
        ))}
      </View>
      <Text style={styles.tip} size={11} color={theme['c-font-label']}>
        {t('setting_play_failover_skip_limit_tip')}
      </Text>

      <Text style={styles.subTitle} size={13} color={theme['c-font']}>
        {t('setting_play_failover_step_timeout')}
      </Text>
      <View style={styles.list}>
        {STEP_TIMEOUT_OPTIONS.map(value => (
          <OptionRow
            key={value}
            label={t('setting_play_step_timeout_seconds', { num: value })}
            current={stepTimeout}
            value={value}
            onChange={(v) => { updateSetting({ 'player.failoverStepTimeout': v }) }}
          />
        ))}
      </View>
      <Text style={styles.tip} size={11} color={theme['c-font-label']}>
        {t('setting_play_failover_step_timeout_tip')}
      </Text>

      <Text style={styles.subTitle} size={13} color={theme['c-font']}>
        {t('setting_play_url_timeout')}
      </Text>
      <View style={styles.list}>
        {URL_TIMEOUT_OPTIONS.map(option => (
          <OptionRow
            key={option.value}
            label={t(option.labelKey as any)}
            current={urlTimeout}
            value={option.value}
            onChange={(value) => { updateSetting({ 'player.playUrlTimeout': value }) }}
          />
        ))}
      </View>
      <Text style={styles.tip} size={11} color={theme['c-font-label']}>
        {t('setting_play_url_timeout_tip')}
      </Text>
    </SubTitle>
  )
})

const styles = createStyle({
  list: {
    flexDirection: 'column',
  },
  subTitle: {
    marginTop: designSpacing.xs,
    marginBottom: 4,
  },
  tip: {
    marginTop: designSpacing.xs,
    lineHeight: 16,
  },
})
