import { memo, useEffect, useState } from 'react'
import { View } from 'react-native'

import Text from '@/components/common/Text'
import { useI18n } from '@/lang'
import { useTheme } from '@/store/theme/hook'
import { createStyle } from '@/utils/tools'
import { designSpacing } from '@/theme/DesignTokens'
import { isCarPlayConnected, isCarPlaySupported } from '@/utils/nativeModules/carPlay'
import { isWidgetSupported } from '@/utils/nativeModules/widget'
import SubTitle from '../../components/SubTitle'
import Section from '../../components/Section'

/**
 * 车机（CarPlay）与桌面小组件的说明页。
 *
 * 这两项都**没有**开关：CarPlay 由系统在插上车机时自动建立场景，
 * 小组件由用户在桌面上自行添加。把它们集中在这里，是为了让用户
 * 至少能在 App 内确认「这个包到底带没带这功能、现在连没连上」。
 */
export default memo(() => {
  const t = useI18n()
  const theme = useTheme()
  const [connected, setConnected] = useState(false)

  useEffect(() => {
    if (!isCarPlaySupported) return
    let alive = true
    const refresh = () => {
      void isCarPlayConnected().then((value) => { if (alive) setConnected(value) })
    }
    refresh()
    const timer = setInterval(refresh, 5000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])

  return (
    <Section>
      <SubTitle title={t('setting_device_carplay_title')}>
        <View style={styles.block}>
          <Text size={13} color={theme['c-font-label']}>{t('setting_device_carplay_desc')}</Text>
          <Text size={13} color={isCarPlaySupported ? theme['c-primary'] : theme['c-font-label']} style={styles.status}>
            {!isCarPlaySupported
              ? t('setting_device_carplay_status_unsupported')
              : connected
                ? t('setting_device_carplay_status_connected')
                : t('setting_device_carplay_status_supported')}
          </Text>
        </View>
      </SubTitle>

      <SubTitle title={t('setting_device_widget_title')}>
        <View style={styles.block}>
          <Text size={13} color={theme['c-font-label']}>{t('setting_device_widget_desc')}</Text>
          <Text size={13} color={isWidgetSupported ? theme['c-primary'] : theme['c-font-label']} style={styles.status}>
            {isWidgetSupported
              ? t('setting_device_widget_status_supported')
              : t('setting_device_widget_status_unsupported')}
          </Text>
        </View>
      </SubTitle>
    </Section>
  )
})

const styles = createStyle({
  block: {
    paddingHorizontal: designSpacing.md,
    paddingBottom: designSpacing.sm,
  },
  status: {
    marginTop: designSpacing.xs,
  },
})
