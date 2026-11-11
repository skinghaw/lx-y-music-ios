// 播放页「设置」弹层 →「未播放歌词颜色」
//
// 与 设置 → 主题 里的是同一个设置项（theme.lyricInactiveColor），控件也共用同一个
// LyricColorPicker。播放页齿轮里已经有歌词字号/对齐，用户发现歌词看不清时第一反应
// 就是在这里找，所以两处都放；主题页那份是「全局外观」视角的入口。

import { View } from 'react-native'

import Text from '@/components/common/Text'
import { useI18n } from '@/lang'
import LyricColorPicker from '@/screens/Home/Views/Setting/components/LyricColorPicker'
import styles from './style'

export default () => {
  const t = useI18n()

  return (
    <View style={styles.container}>
      <Text>{t('play_detail_setting_lrc_color')}</Text>
      <View style={{ width: '100%', marginTop: 8 }}>
        <LyricColorPicker />
      </View>
    </View>
  )
}
