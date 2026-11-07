import { memo } from 'react'

import SubTitle from '../../components/SubTitle'
import OptionRow from '../../components/OptionRow'
import { useI18n } from '@/lang'
import { useSettingValue } from '@/store/setting/hook'
import { updateSetting } from '@/core/common'

// 「播放界面」设置分组（复刻 KMusic 主题设置截图 IMG_1681 的上半部分）。
// 只包含可在 RN 层真实生效的外观项；需要原生传感器/取色能力的项不在此放置。
const PlayInterface = memo(() => {
  const t = useI18n()
  const coverShape = useSettingValue('playDetail.coverShape') as string
  const nowPlayingStyle = useSettingValue('playDetail.nowPlayingStyle') as string
  const floatingShape = useSettingValue('playDetail.floatingPlayerShape') as string
  const isCoverSpin = useSettingValue('playDetail.isCoverSpin')

  return (
    <SubTitle title={t('setting_theme_play_interface')}>
      <OptionRow
        label={t('setting_theme_cover_shape')}
        value={coverShape}
        options={[
          { value: 'circle', label: t('setting_theme_cover_shape_circle') },
          { value: 'rounded', label: t('setting_theme_cover_shape_rounded') },
          { value: 'square', label: t('setting_theme_cover_shape_square') },
        ]}
        onChange={(value) => updateSetting({ 'playDetail.coverShape': value })}
        desc={t('setting_theme_cover_shape_tip')}
      />

      <OptionRow
        label={t('setting_theme_now_playing_style')}
        value={nowPlayingStyle}
        options={[
          { value: 'plain', label: t('setting_theme_now_playing_style_plain') },
          { value: 'mist', label: t('setting_theme_now_playing_style_mist') },
          { value: 'glass', label: t('setting_theme_now_playing_style_glass') },
        ]}
        onChange={(value) => updateSetting({ 'playDetail.nowPlayingStyle': value })}
        desc={t('setting_theme_now_playing_style_tip')}
      />

      <OptionRow
        label={t('setting_theme_floating_player_shape')}
        value={floatingShape}
        options={[
          { value: 'circle', label: t('setting_theme_floating_player_circle') },
          { value: 'rounded', label: t('setting_theme_floating_player_rounded') },
        ]}
        onChange={(value) => updateSetting({ 'playDetail.floatingPlayerShape': value })}
      />

      <OptionRow
        label={t('setting_theme_cover_spin')}
        value={isCoverSpin ? 'on' : 'off'}
        options={[
          { value: 'on', label: t('setting_theme_cover_spin_on') },
          { value: 'off', label: t('setting_theme_cover_spin_off') },
        ]}
        onChange={(value) => updateSetting({ 'playDetail.isCoverSpin': value === 'on' })}
      />
    </SubTitle>
  )
})

export default PlayInterface
