// screens/Home/Views/Setting/settings/Theme/LyricBgOpacity.tsx
//
// 「歌词底色」（0~100）
//
// 背景来源：播放页歌词区下面是动态背景（整屏模糊封面 / 自定义背景图）。
// 封面偏亮或花色复杂时，歌词与它的对比度完全由封面决定 —— 遇到浅色封面
// （或浅色主题 + 亮封面）就会出现「歌词看不清」。这里给歌词区加一层半透明
// 底衬，浓度可调。
//
// 颜色不单独选：直接取当前主题的 c-content-background（见 utils/colorOpacity 的
// applyOpacity 合 alpha）。理由与用户要求一致 ——「颜色就用上面主题的选」：
//   · 深色主题 → 近黑底衬，亮封面上把歌词衬出来；
//   · 浅色主题 → 近白底衬，深色歌词同样有对比；
// 换主题时底色自动跟着变，不需要再单独维护一份配色。
//
// 0 = 完全不盖（回到纯看壁纸的历史外观）；30 = 默认的轻底衬；100 = 完全盖住壁纸。

import { memo } from 'react'

import SliderRow from '../../components/SliderRow'
import { useSettingValue } from '@/store/setting/hook'
import { useI18n } from '@/lang'

export default memo(() => {
  const t = useI18n()
  const lyricBgOpacity = useSettingValue('theme.lyricBgOpacity')

  return (
    <SliderRow
      settingKey="theme.lyricBgOpacity"
      title={t('setting_basic_theme_lyric_bg')}
      desc={t('setting_basic_theme_lyric_bg_desc')}
      value={lyricBgOpacity}
    />
  )
})
