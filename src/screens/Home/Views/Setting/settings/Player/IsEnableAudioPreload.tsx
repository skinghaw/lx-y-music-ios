import { updateSetting } from '@/core/common'
import { useI18n } from '@/lang'
import { createStyle, toast } from '@/utils/tools'
import { memo } from 'react'
import { View } from 'react-native'
import { useSettingValue } from '@/store/setting/hook'

import CheckBoxItem from '../../components/CheckBoxItem'

export default memo(() => {
  const t = useI18n()
  const isEnableAudioPreload = useSettingValue('player.isEnableAudioPreload')
  const wifiOnly = useSettingValue('player.audioPreloadWifiOnly')
  const setIsEnableAudioPreload = (isEnableAudioPreload: boolean) => {
    updateSetting({ 'player.isEnableAudioPreload': isEnableAudioPreload })
    toast(t('setting_play_audio_preload_tip'))
  }

  return (
    <View style={styles.content}>
      <CheckBoxItem
        check={isEnableAudioPreload}
        onChange={setIsEnableAudioPreload}
        helpDesc={t('setting_play_audio_preload_desc')}
        label={t('setting_play_audio_preload')}
      />
      {/* 只有开了预加载，「仅 WiFi」才有意义（关着时整条链路都不跑）。
          默认开启：移动网络下预取下一首只省零点几秒，白烧流量不划算。 */}
      {isEnableAudioPreload
        ? (
          <CheckBoxItem
            check={wifiOnly}
            onChange={(value: boolean) => { updateSetting({ 'player.audioPreloadWifiOnly': value }) }}
            helpDesc={t('setting_play_audio_preload_wifi_only_desc')}
            label={t('setting_play_audio_preload_wifi_only')}
          />
          )
        : null}
    </View>
  )
})

const styles = createStyle({
  content: {
    marginTop: 5,
  },
})
