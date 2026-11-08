import { forwardRef, useImperativeHandle, useRef } from 'react'
import { View } from 'react-native'

import { createStyle } from '@/utils/tools'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
import Text from '@/components/common/Text'
import PageBackButton from '@/components/common/PageBackButton'
import { designSpacing } from '@/theme/DesignTokens'
import ActiveListName, { type ActiveListNameType } from './ActiveListName'

export interface HeaderBarType {
  setBound: (source: LX.OnlineSource, id: string, name: string) => void
}

interface HeaderBarProps {
  onBack: () => void
  /** 点击当前榜单名 → 打开「切换榜单」面板 */
  onSwitchBoard?: () => void
}

// 页头：接管「排行榜」大标题（Home 共享页头已对 nav_top 隐藏），
// 当前榜单名以黑色字体与大标题同行展示，点击可切换榜单。
export default forwardRef<HeaderBarType, HeaderBarProps>(({ onBack, onSwitchBoard }, ref) => {
  const activeListNameRef = useRef<ActiveListNameType>(null)
  const theme = useTheme()
  const t = useI18n()

  useImperativeHandle(
    ref,
    () => ({
      setBound(source, id, name) {
        activeListNameRef.current?.setBound(id, name)
      },
    }),
    [],
  )

  return (
    <View style={styles.titleRow}>
      <PageBackButton onPress={onBack} />
      <Text style={styles.title} size={34} color={theme['c-font']}>{t('nav_top')}</Text>
      <ActiveListName ref={activeListNameRef} onPress={onSwitchBoard} />
    </View>
  )
})

const styles = createStyle({
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: designSpacing.lg,
    marginBottom: designSpacing.sm,
  },
  title: {
    fontWeight: '800',
    // 同平台歌单页：不写死 lineHeight，避免放大后的字形上缘被裁
    marginLeft: designSpacing.sm,
  },
})
