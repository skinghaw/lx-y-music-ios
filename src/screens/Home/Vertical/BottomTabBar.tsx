import { memo, useCallback, useMemo } from 'react'

import { View, TouchableOpacity, StyleSheet } from 'react-native'

import Text from '@/components/common/Text'
import { Icon } from '@/components/common/Icon'
import { SvgIcon } from '@/components/common/SvgIcon'
import { useTheme } from '@/store/theme/hook'
import { useNavActiveId } from '@/store/common/hook'
import { useI18n } from '@/lang'
import { setNavActiveId } from '@/core/common'
import { createStyle } from '@/utils/tools'
import type { NAV_ID_Type } from '@/config/constant'

/**
 * 底部 Tab 栏（复刻 KMusic 的底栏：推荐 / 歌单 / 搜索 / 我的 / 设置）。
 *
 * 只做导航入口，不改变任何页面的渲染方式：
 * 点击后调用 setNavActiveId，与左侧抽屉走的是同一套切换逻辑，
 * 现有 Main.tsx 里的 pageComponents 会自动切到对应页面。
 *
 * 左侧抽屉仍然保留（可访问每日推荐、排行榜、WebDAV、听歌报告、下载等全部入口），
 * 底栏只放 5 个最常用的入口。
 */

interface TabItem {
  id: NAV_ID_Type
  /** i18n key（底栏用的是短文案，与抽屉里的完整名称不同） */
  labelKey: string
  icon: string
}

const TABS: TabItem[] = [
  { id: 'nav_daily_rec', labelKey: 'tab_recommend', icon: 'svg:calendar' },
  { id: 'nav_songlist', labelKey: 'tab_playlist', icon: 'album' },
  { id: 'nav_search', labelKey: 'tab_search', icon: 'search-2' },
  { id: 'nav_love', labelKey: 'tab_mine', icon: 'love' },
  { id: 'nav_setting', labelKey: 'tab_setting', icon: 'setting' },
]

// 图标名带 svg: 前缀走 SvgIcon，否则走 iconfont 的 Icon
const TabIcon = ({ icon, size, color }: { icon: string, size: number, color: string }) => {
  if (icon.startsWith('svg:')) return <SvgIcon name={icon.slice(4)} size={size} color={color} />
  return <Icon name={icon} size={size} color={color} />
}

export default memo(() => {
  const theme = useTheme()
  const t = useI18n()
  const activeId = useNavActiveId()

  const handlePress = useCallback((id: NAV_ID_Type) => {
    setNavActiveId(id)
  }, [])

  // Home 背景是用户自定义壁纸，用半透明底透出一点更有整体感；
  // 深色主题改用暗底，否则白色蒙层会明显发亮。
  const barBg = useMemo(
    () => (theme.isDark ? 'rgba(0, 0, 0, 0.45)' : 'rgba(255, 255, 255, 0.55)'),
    [theme]
  )

  return (
    <View style={[styles.bar, { borderTopColor: theme['c-border-background'], backgroundColor: barBg }]}>
      {TABS.map((tab) => {
        const active = activeId === tab.id
        const color = active ? theme['c-primary'] : theme['c-font-label']
        return (
          <TouchableOpacity
            key={tab.id}
            style={styles.tab}
            activeOpacity={0.6}
            onPress={() => handlePress(tab.id)}
          >
            <TabIcon icon={tab.icon} size={22} color={color} />
            <Text style={styles.label} size={10} color={color} numberOfLines={1}>
              {t(tab.labelKey)}
            </Text>
          </TouchableOpacity>
        )
      })}
    </View>
  )
})

const styles = createStyle({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 6,
    paddingBottom: 2,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 4,
  },
  label: {
    marginTop: 2,
  },
})
