import { useEffect, useMemo, useState } from 'react'

import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import { useBgPic } from '@/store/common/hook'
import { getBgPicColor, getCachedBgPicColor } from '@/utils/nativeModules/utils'
import {
  resolveLyricInactiveColors,
  pickVerticalThemeLyricColors,
  blendColors,
  LYRIC_COLOR_AUTO,
  type LyricInactiveColors,
} from '@/utils/lyricColor'

/**
 * 播放页非激活歌词（未唱到 / 已唱过）的颜色。
 *
 * 「跟随壁纸」要读当前背景图的平均色，这里有两个坑（都踩过）：
 *
 * 1. **背景图到底用哪张**：页面背景（`PageContent`）的顺序是「自定义背景图优先，
 *    其次动态封面」，所以这里必须同序取 `theme.customBgPicPath || commonState.bgPic`。
 *    只读 `bgPic` 的话，设了自定义背景的用户永远拿到 null → 一直回退主题灰，
 *    表现就是「跟随壁纸没生效」。
 * 2. **平均色是异步算出来的**：原生按「图片地址 + 模糊半径」算一次并落盘缓存，
 *    歌词往往比背景层先挂载，首次读缓存是空的。只读缓存会让「跟随壁纸」在切歌那一刻
 *    退回主题灰、过一会儿才跳成深/浅色。这里在缓存未命中时**补一次异步请求**
 *    （原生侧已有去重与缓存，重复调用代价很小），拿到后重渲染。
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
  const dynamicBgPic = useBgPic()
  const customBgPicPath = useSettingValue('theme.customBgPicPath')
  const blur = useSettingValue('theme.blur')
  const picOpacity = useSettingValue('theme.picOpacity')

  // 与 PageContent 同序：自定义背景图优先
  const bgUri = customBgPicPath || dynamicBgPic
  const blurRadius = Number(blur) || 0
  // 缓存未命中时异步补算出来的平均色
  const [asyncColor, setAsyncColor] = useState<string | null>(null)

  useEffect(() => {
    setAsyncColor(null)
    if (value !== LYRIC_COLOR_AUTO || !bgUri || blurRadius <= 0) return
    if (getCachedBgPicColor(bgUri, blurRadius)) return

    let cancelled = false
    void getBgPicColor(bgUri, blurRadius)
      .then((color) => {
        if (!cancelled) setAsyncColor(color)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [value, bgUri, blurRadius])

  return useMemo(() => {
    const cachedColor = bgUri ? getCachedBgPicColor(bgUri, blurRadius) : null
    const avgColor = cachedColor ?? asyncColor
    // 壁纸实际是「以 picOpacity 浓度压在页面底色上」的结果，按合成后的亮度判断明暗，
    // 否则深色主题里会把一张被压暗的壁纸误判成亮底、给深灰字。
    const bgColor = avgColor && picOpacity < 100
      ? blendColors(avgColor, theme['c-content-background'], (Number(picOpacity) || 0) / 100)
      : avgColor
    return resolveLyricInactiveColors(value, theme, bgColor, pickThemeColors)
  }, [value, theme, bgUri, blurRadius, asyncColor, picOpacity, pickThemeColors])
}
