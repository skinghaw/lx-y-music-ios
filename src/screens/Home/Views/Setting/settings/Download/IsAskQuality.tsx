import { memo } from 'react'
import { View } from 'react-native'
import { updateSetting } from '@/core/common'
import { useI18n } from '@/lang'
import { createStyle } from '@/utils/tools'
import { useSettingValue } from '@/store/setting/hook'

import CheckBoxItem from '../../components/CheckBoxItem'

/**
 * 「下载时选择音质」开关（2026-11-22）。
 *
 * 打开后点单曲下载会先弹音质选择；关闭则直接用上方「下载音质」设置里选定的档位。
 * 批量下载始终不弹窗（几十首会连弹几十次），固定用「下载音质」。
 */
export default memo(() => {
  const t = useI18n()
  const askQuality = useSettingValue('download.askQuality')
  const handleUpdate = (value: boolean) => {
    updateSetting({ 'download.askQuality': value })
  }

  return (
    <View style={styles.content}>
      <CheckBoxItem
        check={askQuality}
        onChange={handleUpdate}
        label={t('setting_download_ask_quality')}
        helpDesc={t('setting_download_ask_quality_tip')}
      />
    </View>
  )
})

const styles = createStyle({
  content: {
    marginTop: 5,
  },
})
