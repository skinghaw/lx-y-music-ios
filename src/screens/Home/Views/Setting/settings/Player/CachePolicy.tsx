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
 * 默认两项都关：
 *   - 播放地址不落盘 → 只有拖动进度条（会触发重新取链）时才存一次；
 *   - 歌词不落盘 → 每次播放现取。
 * 目的：不让成千上万条 URL / 歌词条目把存储占满，也和「换源写回歌单」
 * 那份更重要的数据（meta.toggleMusicInfo）彻底分开。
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
