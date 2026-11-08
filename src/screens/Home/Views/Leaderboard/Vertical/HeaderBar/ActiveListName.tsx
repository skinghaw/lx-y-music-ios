import { forwardRef, useImperativeHandle, useState } from 'react'
import { TouchableOpacity, View } from 'react-native'

import { useTheme } from '@/store/theme/hook'
import { createStyle } from '@/utils/tools'
import Text from '@/components/common/Text'
import { Icon } from '@/components/common/Icon'
import { designSpacing } from '@/theme/DesignTokens'

export interface ActiveListNameType {
  setBound: (id: string, name: string) => void
}

interface ActiveListNameProps {
  /** 点击当前榜单名 → 弹出「切换榜单」面板 */
  onPress?: () => void
}

// 当前榜单名展示。点击（名字或右侧箭头）打开切换榜单面板，
// 不再需要退回推荐页去点卡片换榜。
export default forwardRef<ActiveListNameType, ActiveListNameProps>(({ onPress }, ref) => {
  const theme = useTheme()
  const [currentListName, setCurrentListName] = useState('')

  useImperativeHandle(
    ref,
    () => ({
      setBound(id, name) {
        setCurrentListName(name)
      },
    }),
    [],
  )

  return (
    <TouchableOpacity
      style={styles.currentList}
      onPress={onPress}
      disabled={!onPress}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      accessibilityRole="button"
    >
      <Text numberOfLines={1} style={styles.currentListText} color={theme['c-font']}>
        {currentListName}
      </Text>
      {onPress
        ? (
          <View style={styles.chevron}>
            {/* 图标集里没有 chevron-down，用 chevron-right 旋转 90° 表示「可展开」 */}
            <Icon name="chevron-right" size={14} color={theme['c-font-label']} style={styles.chevronIcon} />
          </View>
          )
        : null}
    </TouchableOpacity>
  )
})

const styles = createStyle({
  currentList: {
    flexShrink: 1,
    flexDirection: 'row',
    paddingLeft: designSpacing.sm,
    paddingRight: designSpacing.xs,
    paddingBottom: 4,
    alignItems: 'center',
  },
  currentListText: {
    flexShrink: 1,
    fontWeight: '600',
  },
  chevron: {
    marginLeft: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chevronIcon: {
    transform: [{ rotate: '90deg' }],
  },
})
