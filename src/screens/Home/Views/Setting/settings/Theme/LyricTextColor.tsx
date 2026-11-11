// screens/Home/Views/Setting/settings/Theme/LyricTextColor.tsx
//
// 设置 → 主题 →「未播放歌词颜色」
//
// 播放页歌词里只有当前这一行用主题色高亮，未唱到的行与已经唱过的行都是灰色。
// 灰色直接压在动态壁纸（整屏模糊封面）上，封面是灰调/暗调时就会撞在一起看不清。
// 这里让用户自己决定这层灰：跟随壁纸（按背景明暗自动取深/浅）、主题灰，
// 或者白/浅灰/深灰/黑/自定义色。
//
// 只改文字颜色，不给歌词区铺底板 —— 底板会把整张壁纸糊掉，观感很突兀。

import { memo } from 'react'

import SubTitle from '../../components/SubTitle'
import LyricColorPicker from '../../components/LyricColorPicker'
import Text from '@/components/common/Text'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
import { createStyle } from '@/utils/tools'
import { designSpacing, designTypography } from '@/theme/DesignTokens'

export default memo(() => {
  const t = useI18n()
  const theme = useTheme()

  return (
    <SubTitle title={t('setting_lyric_inactive_color')}>
      <Text style={styles.desc} size={designTypography.caption} color={theme['c-font-label']}>
        {t('setting_lyric_inactive_color_desc')}
      </Text>
      <LyricColorPicker />
    </SubTitle>
  )
})

const styles = createStyle({
  desc: {
    marginBottom: designSpacing.sm,
    lineHeight: 16,
  },
})
