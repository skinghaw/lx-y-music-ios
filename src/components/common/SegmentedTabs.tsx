import type { ReactNode } from 'react'
import { ScrollView, TouchableOpacity, View, type StyleProp, type ViewStyle } from 'react-native'

import { useTheme } from '@/store/theme/hook'
import { createStyle } from '@/utils/tools'
import { BorderWidths } from '@/theme'
import Text from './Text'

export interface SegmentedTabItem<K extends string = string> {
  key: K
  label: string
}

interface SegmentedTabsProps<K extends string> {
  items: Array<SegmentedTabItem<K>>
  value: K
  onChange: (key: K) => void
  /**
   * underline：文字下方细下划线（页面主 tab，平台歌单页 / 每日推荐页在用）
   * pill：胶囊描边（次级模式切换，如每日推荐的「默认推荐 / 风格化推荐」）
   */
  variant?: 'underline' | 'pill'
  /** true = 等分整行（平台歌单页）；false = 内容宽度、放不下时横向滚动（每日推荐页） */
  fill?: boolean
  /** 非 fill 模式下追加在最后一个 tab 之后的内容（如每日推荐的次级模式按钮） */
  children?: ReactNode
  style?: StyleProp<ViewStyle>
}

/**
 * 统一的「一行互斥按钮」组件（Segmented Tabs）。
 *
 * 之前这一行按钮在四个地方各写了一遍：QQ / 酷狗 / 网易歌单页的「自建 / 收藏》，
 * 以及三个平台的每日推荐页。样式各写各的（paddingBottom 3 vs 5、borderWidth 2 vs 1.4），
 * 改一处得改四遍，还容易改漏。抽出来后：
 *   - 平台歌单页：`fill` 等分 + underline
 *   - 每日推荐页：非 `fill`（内容宽 + 横向滚动兜底）+ underline
 *   - 子模式（默认推荐 / 风格化推荐）：`variant="pill"`
 *
 * 高亮统一使用主题的 `c-primary-font-active`（下划线）与 `c-primary-font`（胶囊文字）。
 */
export default function SegmentedTabs<K extends string>({
  items,
  value,
  onChange,
  variant = 'underline',
  fill = false,
  children,
  style,
}: SegmentedTabsProps<K>) {
  const theme = useTheme()
  const isPill = variant === 'pill'

  const renderItem = (item: SegmentedTabItem<K>) => {
    const isActive = item.key === value
    if (isPill) {
      return (
        <TouchableOpacity
          key={item.key}
          onPress={() => { onChange(item.key) }}
          style={[
            styles.pillItem,
            { borderColor: isActive ? theme['c-primary-font'] : 'transparent' },
          ]}
        >
          <Text size={13} color={isActive ? theme['c-primary-font'] : theme['c-font']} numberOfLines={1}>
            {item.label}
          </Text>
        </TouchableOpacity>
      )
    }
    return (
      <TouchableOpacity
        key={item.key}
        onPress={() => { onChange(item.key) }}
        style={fill ? styles.fillItem : styles.item}
      >
        <Text
          style={[
            styles.underlineText,
            { borderBottomColor: isActive ? theme['c-primary-font-active'] : 'transparent' },
          ]}
          color={theme['c-font']}
          numberOfLines={1}
        >
          {item.label}
        </Text>
      </TouchableOpacity>
    )
  }

  if (fill) {
    return <View style={[styles.fillRow, style]}>{items.map(renderItem)}</View>
  }

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      // flexGrow:0 / flexShrink:1：作为标题块里的第二行时不撑高、也不被挤掉，
      // 字号放大或窄屏放不下时还能左右滑
      style={[styles.scroll, style]}
      contentContainerStyle={styles.row}
      keyboardShouldPersistTaps="always"
    >
      {items.map(renderItem)}
      {children}
    </ScrollView>
  )
}

const styles = createStyle({
  scroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  fillRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  item: {
    paddingVertical: 5,
    paddingHorizontal: 10,
  },
  fillItem: {
    flex: 1,
    paddingVertical: 8,
    alignItems: 'center',
  },
  underlineText: {
    paddingBottom: 4,
    borderBottomWidth: BorderWidths.normal3,
  },
  pillItem: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    marginRight: 8,
    borderRadius: 999,
    borderWidth: BorderWidths.normal3,
  },
})
