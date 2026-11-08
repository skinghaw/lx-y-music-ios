import { memo, useCallback, useEffect, useState } from 'react'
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
  type WidgetDiagnosis,
} from '@/utils/nativeModules/widget'
import SubTitle from '../../components/SubTitle'
import Section from '../../components/Section'
import Button from '../../components/Button'

/**
 * 车机（CarPlay）与桌面小组件的说明 / 诊断页。
 *
 * 这两项都**没有**开关：CarPlay 由系统在插上车机时自动建立场景，
 * 小组件由用户在桌面上自行添加。这里提供的是「到底通不通」的检查：
 * 尤其小组件，最常见的问题不是代码而是签名没带 App Group 授权
 * （主 App 与扩展必须都签同一个 group），诊断会直接把授权列表摊出来。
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
    reloadWidgetTimelines()
    void diagnoseWidget()
      .then((result) => { setDiag(result) })
      .finally(() => { setChecking(false) })
  }, [checking])

  const groupOk = diag ? diag.entitledGroups.includes(diag.appGroupId) : false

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
                <Text size={12} color={groupOk ? theme['c-primary'] : theme['c-font-label']}>
                  App Group 授权：{groupOk ? '已带上' : '缺失'}（{diag.entitledGroups.length ? diag.entitledGroups.join(', ') : '空'}）
                </Text>
                <Text size={12} color={theme['c-font-label']}>
                  共享容器：{diag.hasContainer ? '可访问' : '不可访问'}
                </Text>
                <Text size={12} color={diag.writeOk ? theme['c-primary'] : theme['c-font-label']}>
                  写入回读：{diag.writeOk ? '成功' : '失败'}
                </Text>
                <Text size={12} color={theme['c-font-label']}>
                  当前快照：{diag.title || '(空)'} / {diag.artist || '(空)'}
                </Text>
                <Text size={12} color={theme['c-font-label']}>
                  播放状态：{diag.isPlaying ? '播放中' : '暂停'} · 进度 {Math.round(diag.position)}s / {Math.round(diag.duration)}s
                </Text>
                <Text size={12} color={theme['c-font-label']}>
                  封面文件：{diag.coverFile || '(无)'}{diag.coverFile ? (diag.coverExists ? '，已存在' : '，文件缺失') : ''}
                </Text>
                <Text size={11} color={theme['c-font-label']} style={styles.diagTip}>
                  {groupOk
                    ? '授权正常：若桌面仍不更新，把小组件删掉重新添加一次（旧组件缓存了 timeline）。'
                    : '签名里没有这个 App Group：需要在签名（或越狱注入）时给主 App 和小组件扩展都开同一个 App Group，否则数据永远传不过去。'}
                </Text>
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
})
