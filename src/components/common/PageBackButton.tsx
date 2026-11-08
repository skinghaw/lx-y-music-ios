import { TouchableOpacity, type StyleProp, type ViewStyle } from 'react-native'

import { Icon } from './Icon'
import { useTheme } from '@/store/theme/hook'
import { createStyle } from '@/utils/tools'

/**
 * 页面级返回按钮。
 *
 * 平台歌单 / 排行榜这类「从首页某个入口钻进来」的页面没有原生导航栏，
 * 之前只靠左缘滑动返回，很多用户根本不知道；这里统一成一个 36pt 圆形按钮，
 * 与设置详情、相似歌曲等页面的返回样式保持一致。
 */
export default ({ onPress, style }: { onPress: () => void, style?: StyleProp<ViewStyle> }) => {
  const theme = useTheme()
  return (
    <TouchableOpacity
      onPress={onPress}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      style={[styles.button, { backgroundColor: theme['c-primary-background'] }, style]}
      accessibilityRole="button"
      accessibilityLabel="返回"
    >
      <Icon name="chevron-left" size={20} color={theme['c-primary']} />
    </TouchableOpacity>
  )
}

const styles = createStyle({
  button: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
})
