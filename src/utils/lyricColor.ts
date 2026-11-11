/**
 * 播放页「非激活歌词」的颜色解析。
 *
 * 背景：播放页歌词里只有**当前唱到的那一行**用主题色高亮，其余行（还没唱到的、以及
 * 已经唱过的）统一是灰色。灰色是主题给的（`c-450`），而歌词直接压在动态壁纸
 * （整屏模糊封面）上 —— 一旦封面本身是灰调/暗调，灰字就和背景撞在一起看不清。
 * 这不是某首歌的特例，而是「灰字 + 任意壁纸」的固有冲突，所以颜色要能被用户改。
 *
 * 三种取值（设置项 `theme.lyricInactiveColor`）：
 * - `'auto'`    跟随动态壁纸：取当前背景图平均色的亮度，亮底给深灰、暗底给浅灰。
 *               壁纸换（切歌）时自动跟着变，不用手工调；
 * - `'theme'`   用主题自带的灰（`c-450` / `c-400`），即历史外观；
 * - `'#rrggbb'` 自定义颜色。
 *
 * 注意这里只改**文字颜色**，不给歌词区铺底板：铺底板会把整张动态壁纸糊掉，
 * 观感上很突兀（用户 2026-11-11 明确否掉过这种方案）。
 */

import { applyOpacity } from '@/utils/colorOpacity'

/** 跟随壁纸明暗 */
export const LYRIC_COLOR_AUTO = 'auto'
/** 主题自带的灰（历史外观） */
export const LYRIC_COLOR_THEME = 'theme'

export interface LyricInactiveColors {
  /** 歌词正文（非激活行：未唱到 / 已唱过）颜色 */
  color: string
  /** 非激活行的翻译 */
  translationColor: string
  /** 非激活行整行不透明度。主题灰沿用历史的 0.8；用户显式选的颜色按 0.92 呈现 */
  opacity: number
  /**
   * 激活行（当前唱到那行）的文字颜色。
   *
   * `null` = 沿用主题高亮（主题色 / 深色主题下的 `c-font`），也就是历史外观；
   * 非 null = 用户选了具体配色或「跟随壁纸」，此时**整块歌词统一用同一色系**，
   * 当前行只靠「更实 + 逐字进度」区分 —— 否则一半是所选颜色、一半还是主题色，
   * 割裂感很强（用户 2026-11-11 反馈「只改半个歌词会很奇怪」）。
   */
  activeColor: string | null
  /** 激活行翻译（仅 activeColor 非 null 时有意义） */
  activeTranslationColor: string | null
  /** 激活行里「还没唱到的那几个字」的颜色（逐字卡拉OK） */
  activeWordColor: string | null
}

/** 自动模式在亮/暗壁纸上的两个端点色 */
const AUTO_ON_LIGHT = 'rgb(38, 38, 38)'
const AUTO_ON_DARK = 'rgb(240, 240, 240)'
/** 背景平均色亮度分界：0~1，越大越亮 */
const AUTO_LUMINANCE_THRESHOLD = 0.55
/** 自动/自定义色的整体不透明度（低于 1 会削弱用户选色的观感，只在层级上略收） */
const EXPLICIT_OPACITY = 0.92
/** 非激活行的翻译相对正文的浓度 */
const TRANSLATION_RATIO = 72
/** 激活行翻译的浓度（激活行正文是满色，翻译要压一档） */
const ACTIVE_TRANSLATION_RATIO = 62
/** 激活行里「尚未唱到的字」相对正文的浓度：靠这一档做逐字卡拉OK进度 */
const ACTIVE_WORD_RATIO = 42

/**
 * 把任意常见写法的颜色解析成 RGB。
 * 支持 `#rgb` / `#rrggbb` / `rgb(...)` / `rgba(...)`，其余返回 null。
 * （主题色是 `rgb()` 字符串，而自定义色是十六进制，两种都要能算亮度。）
 */
export const parseColorToRgb = (color: string | null | undefined): [number, number, number] | null => {
  if (!color) return null
  const value = color.trim()

  const hexMatch = value.match(/^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/)
  if (hexMatch) {
    let hex = hexMatch[1]
    if (hex.length === 3) hex = hex.split('').map(c => c + c).join('')
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
    ]
  }

  const rgbaMatch = value.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i)
  if (rgbaMatch) {
    return [Number(rgbaMatch[1]), Number(rgbaMatch[2]), Number(rgbaMatch[3])]
  }

  return null
}

/**
 * 颜色亮度（0~1）。用 sRGB 相对亮度而不是简单平均：
 * 人眼对绿色最敏感，蓝色几乎不贡献亮度 —— 用平均值会把深蓝判成「亮底」，选错文字色。
 */
export const getColorLuminance = (color: string | null | undefined): number | null => {
  const rgb = parseColorToRgb(color)
  if (!rgb) return null
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/**
 * 把用户输入规整成 `#rrggbb`。
 * 允许省略 `#`、允许三位简写（`abc` → `#aabbcc`）；非法输入返回 null（调用方不写设置）。
 */
export const normalizeLyricColor = (input: string): string | null => {
  const value = input.trim().replace(/^#/, '')
  if (!/^([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(value)) return null
  const hex = value.length === 3 ? value.split('').map(c => c + c).join('') : value
  return `#${hex.toLowerCase()}`
}

/**
 * 主题灰的两个变体：竖屏歌词一直用 `c-450/c-400`，横屏一直用 `c-350/c-300`，
 * 深浅不同（横屏在分栏里更小、需要更高的对比）。切到「主题」模式时保持各自原样，
 * 不能统一成一套，否则横屏会突然变暗/变亮。
 */
export const pickVerticalThemeLyricColors = (theme: LX.ActiveTheme) => ({
  color: theme['c-450'],
  translationColor: theme['c-400'],
})

export const pickHorizontalThemeLyricColors = (theme: LX.ActiveTheme) => ({
  color: theme['c-350'],
  translationColor: theme['c-300'],
})

/**
 * 封面页迷你歌词（三行）历史外观：相邻行用 `c-font-label`，当前行用主题色。
 * 单独一套是为了「主题」模式下迷你歌词保持原样不动。
 */
export const pickMiniLyricThemeLyricColors = (theme: LX.ActiveTheme) => ({
  color: theme['c-font-label'],
  translationColor: theme['c-font-label'],
})

/**
 * 解析设置值为实际要用的颜色。
 *
 * @param value    设置项 `theme.lyricInactiveColor` 的原始值
 * @param theme    当前主题（要取 `c-450` / `c-400`）
 * @param bgColor  当前动态壁纸的平均色（`#rrggbb`，未知时传 null → 自动模式回退主题灰）
 * @param pickThemeColors 「主题」模式下取哪一组灰（竖屏/横屏各一套）
 */
export const resolveLyricInactiveColors = (
  value: string | undefined | null,
  theme: LX.ActiveTheme,
  bgColor: string | null | undefined,
  pickThemeColors: (theme: LX.ActiveTheme) => { color: string, translationColor: string } = pickVerticalThemeLyricColors,
): LyricInactiveColors => {
  const themeColors = pickThemeColors(theme)
  // 「主题」模式：完全沿用历史外观（灰字 + 主题色高亮）
  const themeFallback: LyricInactiveColors = {
    color: themeColors.color,
    translationColor: themeColors.translationColor,
    opacity: 0.8,
    activeColor: null,
    activeTranslationColor: null,
    activeWordColor: null,
  }

  /** 整块歌词统一用 color：当前行 = 该色（更实），其它行 = 该色弱化 */
  const buildUnified = (color: string): LyricInactiveColors => ({
    color,
    translationColor: applyOpacity(color, TRANSLATION_RATIO),
    opacity: EXPLICIT_OPACITY,
    activeColor: color,
    activeTranslationColor: applyOpacity(color, ACTIVE_TRANSLATION_RATIO),
    activeWordColor: applyOpacity(color, ACTIVE_WORD_RATIO),
  })

  if (!value || value === LYRIC_COLOR_THEME) return themeFallback

  if (value === LYRIC_COLOR_AUTO) {
    const luminance = getColorLuminance(bgColor)
    // 壁纸平均色还没算出来（刚进页面 / 关闭动态背景）：先用主题灰，下一帧会跟着更新
    if (luminance == null) return themeFallback
    return buildUnified(luminance >= AUTO_LUMINANCE_THRESHOLD ? AUTO_ON_LIGHT : AUTO_ON_DARK)
  }

  const custom = normalizeLyricColor(value)
  if (!custom) return themeFallback
  return buildUnified(custom)
}
