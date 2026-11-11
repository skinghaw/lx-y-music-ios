import { useMemo } from 'react'

import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import { useBgPic } from '@/store/common/hook'
import { getCachedBgPicColor } from '@/utils/nativeModules/utils'
import { resolveLyricInactiveColors, pickVerticalThemeLyricColors, type LyricInactiveColors } from '@/utils/lyricColor'

/**
 * 播放页非激活歌词（未唱到 / 已唱过）的颜色。
 *
 * 「跟随壁纸」模式要读当前背景图平均色：`commonState.bgPic` 随切歌更新，
 * 平均色由原生按「图片地址 + 模糊半径」缓存（页面背景渲染时已算好，这里同步取缓存）。
 * 若尚未算出（首帧）则回退主题灰，算出后本 hook 会重渲染、颜色自动跟上。
 *
 * 只应在**歌词列表的父组件**调用一次，再把结果作为 props 传给每一行：
 * 每行各调一次会给上百行各挂一个 `bgPicUpdated` 监听。
 *
 * @param pickThemeColors 「主题」模式下取哪一组灰。传模块级函数常量（竖屏
 *   `pickVerticalThemeLyricColors` / 横屏 `pickHorizontalThemeLyricColors`），
 *   不要传内联箭头函数，否则每次渲染都是新引用、memo 失效。
 */
export const useLyricInactiveColors = (
  pickThemeColors: (theme: LX.ActiveTheme) => { color: string, translationColor: string } = pickVerticalThemeLyricColors,
): LyricInactiveColors => {
  const theme = useTheme()
  const value = useSettingValue('theme.lyricInactiveColor')
  const bgPic = useBgPic()
  const blur = useSettingValue('theme.blur')

  return useMemo(() => {
    const bgColor = bgPic ? getCachedBgPicColor(bgPic, Number(blur) || 0) : null
    return resolveLyricInactiveColors(value, theme, bgColor, pickThemeColors)
  }, [value, theme, bgPic, blur, pickThemeColors])
}
