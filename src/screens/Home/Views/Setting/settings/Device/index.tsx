import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { View } from 'react-native'

import Text from '@/components/common/Text'
import { useI18n } from '@/lang'
import { useTheme } from '@/store/theme/hook'
import { createStyle } from '@/utils/tools'
import { designSpacing } from '@/theme/DesignTokens'
import { isCarPlayConnected, isCarPlaySupported } from '@/utils/nativeModules/carPlay'
import {
  diagnoseWidget,
  isWidgetSupported,
  reloadWidgetTimelines,
  resetWidgetContainerCache,
  type WidgetChannel,
  type WidgetDiagnosis,
} from '@/utils/nativeModules/widget'
import SubTitle from '../../components/SubTitle'
import Section from '../../components/Section'
import Button from '../../components/Button'

/**
 * 车机（CarPlay）与桌面小组件的说明 / 诊断页。
 *
 * 这两项都**没有**开关：CarPlay 由系统在插上车机时自动建立场景，
 * 小组件由用户在桌面上自行添加。这里提供的是「到底通不通」的检查。
 *
 * 小组件数据有两条通道，原生侧自动选择：
 *   appgroup  正版/付费签名（主 App 与扩展都签同一个 App Group）
 *   pluginkit 巨魔 / 越狱下主 App 直接写扩展的 PluginKit 容器，不需要任何 entitlement
 */
export default memo(() => {
  const t = useI18n()
  const theme = useTheme()
  const [connected, setConnected] = useState(false)
  const [diag, setDiag] = useState<WidgetDiagnosis | null>(null)
  const [checking, setChecking] = useState(false)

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

  const handleCheck = useCallback(() => {
    if (checking) return
    setChecking(true)
    // 每次都重新探测容器：重装 / 重新签名后缓存会过期
    resetWidgetContainerCache()
    reloadWidgetTimelines()
    void diagnoseWidget()
      .then((result) => { setDiag(result) })
      .finally(() => { setChecking(false) })
  }, [checking])

  useEffect(() => {
    if (!isWidgetSupported) return
    void diagnoseWidget().then((result) => { setDiag(result) })
  }, [])

  const channelLabel = useCallback((channel: WidgetChannel | undefined) => {
    switch (channel) {
      case 'appgroup': return t('setting_device_channel_appgroup')
      case 'pluginkit': return t('setting_device_channel_pluginkit')
      default: return t('setting_device_channel_none')
    }
  }, [t])

  // 通道可用 = 容器能写 + 快照已经落盘（回读成功不能作为依据，见原生注释）
  const channelOk = !!diag && diag.channel !== 'none' && diag.containerWritable && diag.hasSnapshot

  const tip = useMemo(() => {
    if (!diag) return ''
    if (diag.channel === 'appgroup') return t('setting_device_tip_appgroup')
    if (diag.channel === 'pluginkit') return t('setting_device_tip_pluginkit')
    if (diag.jailbreak) return t('setting_device_tip_jailbreak_failed')
    return t('setting_device_tip_no_channel')
  }, [diag, t])

  const snapshot = diag?.snapshot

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
          {isWidgetSupported
            ? (
              <View style={styles.actionRow}>
                <Button onPress={handleCheck} disabled={checking}>
                  {checking ? t('setting_device_checking') : t('setting_device_check')}
                </Button>
                <Button onPress={reloadWidgetTimelines}>{t('setting_device_force_reload')}</Button>
              </View>
              )
            : null}
          {diag
            ? (
              <View style={[styles.diagBox, { borderColor: theme['c-primary-alpha-100'] }]}>
                <Text size={12} color={channelOk ? theme['c-primary'] : theme['c-font-label']}>
                  {t('setting_device_channel_label')}：{channelLabel(diag.channel)}
                </Text>
                <Text size={12} color={diag.hasAppGroupContainer ? theme['c-primary'] : theme['c-font-label']}>
                  {t('setting_device_appgroup_container')}：{diag.hasAppGroupContainer
                    ? t('setting_device_reachable')
                    : t('setting_device_unreachable')}
                </Text>
                <Text size={12} color={diag.hasPluginKitContainer ? theme['c-primary'] : theme['c-font-label']}>
                  {t('setting_device_pluginkit_container')}：{diag.hasPluginKitContainer
                    ? t('setting_device_reachable')
                    : t('setting_device_unreachable')}
                </Text>
                <Text size={12} color={diag.hasSnapshot ? theme['c-primary'] : theme['c-font-label']}>
                  {t('setting_device_snapshot_file')}：{diag.hasSnapshot
                    ? t('setting_device_snapshot_written')
                    : t('setting_device_snapshot_missing')}
                </Text>
                <Text size={12} color={theme['c-font-label']}>
                  {t('setting_device_snapshot_content')}：{snapshot?.title || '(空)'} / {snapshot?.artist || '(空)'}
                </Text>
                <Text size={12} color={theme['c-font-label']}>
                  {t('setting_device_play_state')}：{snapshot?.isPlaying ? t('setting_device_playing') : t('setting_device_paused')}
                  {' · '}
                  {Math.round(snapshot?.position ?? 0)}s / {Math.round(snapshot?.duration ?? 0)}s
                </Text>
                <Text size={12} color={theme['c-font-label']}>
                  {t('setting_device_cover_file')}：{snapshot?.cover || '(无)'}
                </Text>
                {diag.containerPath
                  ? (
                    <Text size={10} color={theme['c-font-label']} style={styles.pathText} numberOfLines={3}>
                      {diag.containerPath}
                    </Text>
                    )
                  : null}
                <Text size={11} color={theme['c-font-label']} style={styles.diagTip}>{tip}</Text>
              </View>
              )
            : null}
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
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: designSpacing.sm,
  },
  diagBox: {
    marginTop: designSpacing.sm,
    padding: designSpacing.sm,
    borderWidth: 1,
    borderRadius: designSpacing.xs,
  },
  diagTip: {
    marginTop: designSpacing.xs,
  },
  pathText: {
    marginTop: 2,
  },
})
