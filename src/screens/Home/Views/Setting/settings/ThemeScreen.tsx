import { memo } from 'react'
import Section from '../components/Section'
import Theme from './Theme/Theme'
import ThemeMode from './Theme/ThemeMode'
import IsDynamicBg from './Theme/IsDynamicBg'
import IsLandscapeStretch from './Theme/IsLandscapeStretch'
import SonglistColumns from './Theme/SonglistColumns'
import IsFontShadow from './Theme/IsFontShadow'
import Blur from './Theme/Blur'
import LyricTextColor from './Theme/LyricTextColor'
import LiquidGlassToggle from './Theme/LiquidGlassToggle'
import GlassOpacity from './Theme/GlassOpacity'
import CustomBg from './Theme/CustomBg'
import PicOpacity from './Theme/PicOpacity'
import SubContainerOpacity from './Theme/SubContainerOpacity'
import CardOpacity from './Theme/CardOpacity'
import TabBarDistance from './Theme/TabBarDistance'
import { useSettingValue } from '@/store/setting/hook'
import { isIOS26_2OrAbove } from '@/utils/tools'

export default memo(() => {
  const liquidGlass = useSettingValue('theme.liquidGlass')
  // 「玻璃不透明度」只对磨砂形态有意义：
  //   - 液态玻璃开 → 隐藏（液态的浓度由主题染色表达，不暴露滑杆）；
  //   - 关（磨砂）→ 显示。
  // **iOS 26.2+ 常显**（2026-09-30 定案）：26.2+ 已隐藏液态玻璃开关、效果强制
  // 系统磨砂（LiquidGlass 组件内兜底），磨砂浓度滑杆全程有意义，不再跟随残留的
  // 开关值。14~26.1 维持「开关关才显示」。
  const showGlassOpacity = !liquidGlass || isIOS26_2OrAbove

  return (
    <Section>
      <Theme />
      <ThemeMode />
      <IsDynamicBg />
      {/* 「未播放歌词颜色」放在主题页靠前位置：它直接决定歌词在动态壁纸上的可读性，
          用户找它时不应该翻到页面中段（上一版放在模糊度后面，用户反馈「入口看不到」） */}
      <LyricTextColor />
      <IsLandscapeStretch />
      <SonglistColumns />
      <CustomBg />
      <PicOpacity />
      <Blur />
      {/* 液态玻璃开关（仅 iOS 14~26.1，26.2+ 整行隐藏）：开 = vendored Metal 液态玻璃，关 = 系统磨砂 */}
      <LiquidGlassToggle />
      {showGlassOpacity && <GlassOpacity />}
      <SubContainerOpacity />
      <CardOpacity />
      <IsFontShadow />
      <TabBarDistance />
    </Section>
  )
})
