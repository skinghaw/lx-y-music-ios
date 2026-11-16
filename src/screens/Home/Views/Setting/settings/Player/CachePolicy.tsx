import { memo } from 'react'
import { View } from 'react-native'

import { updateSetting } from '@/core/common'
import { useI18n } from '@/lang'
import { createStyle } from '@/utils/tools'
import { useSettingValue } from '@/store/setting/hook'

import CheckBoxItem from '../../components/CheckBoxItem'

/**
 * 缓存策略开关。
 *
 * 2026-11-16 起「缓存播放地址」**默认开**（记住匹配到的地址，点一下秒播），
 * 带 30 分钟 TTL + 800 条上限 + 过期清理（见 utils/musicUrlCache.ts）；
 * 歌词仍然默认不落盘（每次现取）。两项都可以在这里关掉。
 *
 * 已有的旧缓存可以在「播放设置 → 资源管理器」里单独清。
 */
export default memo(() => {
  const t = useI18n()
  const cacheMusicUrl = useSettingValue('player.cacheMusicUrl')
  const cacheLyric = useSettingValue('player.cacheLyric')

  return (
    <View style={styles.content}>
      <CheckBoxItem
        check={cacheMusicUrl}
        onChange={(value) => { updateSetting({ 'player.cacheMusicUrl': value }) }}
        helpDesc={t('setting_play_cache_music_url_tip')}
        label={t('setting_play_cache_music_url')}
      />
      <CheckBoxItem
        check={cacheLyric}
        onChange={(value) => { updateSetting({ 'player.cacheLyric': value }) }}
        helpDesc={t('setting_play_cache_lyric_tip')}
        label={t('setting_play_cache_lyric')}
      />
    </View>
  )
})

const styles = createStyle({
  content: {
    flexDirection: 'column',
  },
})
