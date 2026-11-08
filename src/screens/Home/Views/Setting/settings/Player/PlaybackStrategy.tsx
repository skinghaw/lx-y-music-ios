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
import { PLAY_STRATEGY_OPTIONS, type PlayStrategy } from '@/config/playStrategy'
import SubTitle from '../../components/SubTitle'

export default memo(() => {
  const t = useI18n()
  const theme = useTheme()
  const strategy = useSettingValue('player.playStrategy') as PlayStrategy

  return (
    <SubTitle title={t('setting_play_strategy')}>
      <View style={styles.list}>
        {PLAY_STRATEGY_OPTIONS.map(option => (
          <CheckBox
            key={option.id}
            block
            need
            marginBottom={5}
            check={strategy === option.id}
            label={t(option.nameKey as any)}
            onChange={() => {
              // 立即写设置；选中态由 useSettingValue 回读，同时下面的两份顺序表
              // 只在对应策略下展示，因此切换策略后界面会跟着变
              updateSetting({ 'player.playStrategy': option.id })
            }}
          />
        ))}
      </View>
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
  tip: {
    marginTop: designSpacing.xs,
    lineHeight: 16,
  },
})
