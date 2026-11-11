// screens/Home/Views/Setting/settings/Theme/Blur.tsx

import { memo } from 'react'

import SliderRow from '../../components/SliderRow'
import { useSettingValue } from '@/store/setting/hook'

/**
 * 背景模糊度。
 *
 * 2026-11-11 用户需求：动态封面壁纸很好看，但封面是歌手大头照时「看着很诡异」，
 * 希望靠这一个滑块把背景糊成只剩色调。原生侧（AppDelegate.mm 的
 * LXBlurredBackgroundImage）已改成「降采样 + 按图像尺寸比例的高斯模糊」，
 * 同一个数值比旧版强得多 ——
 *   0      : 不模糊，直接显示封面原图
 *   20 左右 : 看得出构图与配色，五官已经糊掉
 *   50 以上 : 基本只剩色块（相当于取封面主色调做渐变）
 */
export default memo(() => {
  const blur = useSettingValue('theme.blur')

  return (
    <SliderRow
      settingKey="theme.blur"
      title={'背景模糊度'}
      value={blur}
      desc={'越往右越接近「只有色调」：0 显示原图，30 左右看不出人脸，60 以上基本是纯色块'}
    />
  )
})
