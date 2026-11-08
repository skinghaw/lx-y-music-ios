import { memo, useCallback, useMemo } from 'react'

import { View, TouchableOpacity, StyleSheet } from 'react-native'

import Text from '@/components/common/Text'
import { Icon } from '@/components/common/Icon'
import SubTitle from '../../components/SubTitle'
import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import { useI18n } from '@/lang'
import { updateSetting } from '@/core/common'
import { useUserApiList } from '@/store/userApi'

// 「参与音源与顺序」（复刻 KMusic 截图 IMG_1679 的「自动换音源」分组子项）。
// 管理用户导入的自定义音源脚本（user_api_*）是否参与自动换音源及尝试顺序。
// 设置值 null = 未自定义（全部参与，沿用原有行为）；数组 = 按顺序参与。
const ParticipatingSources = memo(() => {
  const t = useI18n()
  const theme = useTheme()
  const userApiList = useUserApiList()
  const enableAutoToggleSource = useSettingValue('player.enableAutoToggleSource')
  const participating = useSettingValue('player.participatingApiSources') as string[] | null | undefined

  // 全部可参与的自定义音源（只统计 user_api_*）
  const allSources = useMemo(
    () =>
      userApiList
        .filter((api) => /^user_api/.test(api.id))
        .map((api) => ({ id: api.id, name: api.name || api.id })),
    [userApiList]
  )

  // 当前实际参与的顺序：null 时等于全部（保持与运行时一致）
  const effectiveIds = useMemo(() => {
    if (Array.isArray(participating)) {
      const allIds = new Set(allSources.map((s) => s.id))
      // 严格按用户保存的顺序，只剔除已被删除（脚本已不存在）的 id。
      // 新导入的音源由 importUserApi 负责追加到列表，这里不做「补全」，
      // 否则用户点移除后会被下一次渲染立刻加回来。
      return participating.filter((id) => allIds.has(id))
    }
    return allSources.map((s) => s.id)
  }, [participating, allSources])

  const orderedList = useMemo(() => {
    const map = new Map(allSources.map((s) => [s.id, s]))
    return effectiveIds.map((id) => map.get(id)).filter(Boolean) as Array<{ id: string; name: string }>
  }, [effectiveIds, allSources])

  const commit = useCallback((ids: string[]) => {
    updateSetting({ 'player.participatingApiSources': ids })
  }, [])

  const move = useCallback(
    (index: number, delta: number) => {
      const next = [...effectiveIds]
      const target = index + delta
      if (target < 0 || target >= next.length) return
      const [item] = next.splice(index, 1)
      next.splice(target, 0, item)
      commit(next)
    },
    [effectiveIds, commit]
  )

  const removeSource = useCallback(
    (id: string) => {
      commit(effectiveIds.filter((item) => item !== id))
    },
    [effectiveIds, commit]
  )

  const addSource = useCallback(
    (id: string) => {
      commit([...effectiveIds, id])
    },
    [effectiveIds, commit]
  )

  const inactiveSources = useMemo(
    () => allSources.filter((s) => !effectiveIds.includes(s.id)),
    [allSources, effectiveIds]
  )

  // 仅在开启「自动换音源」时展示本组设置
  if (!enableAutoToggleSource) return null

  return (
    <SubTitle
      title={t('auto_switch_strategy_participating_source')}
      collapsible
      sectionId="setting_play_participating_sources"
    >
      <Text style={styles.summary} color={theme['c-font-label']} size={12}>
        {t('auto_switch_strategy_participating_count', {
          count: effectiveIds.length,
        })}
      </Text>

      {orderedList.length ? (
        <View style={styles.list}>
          {orderedList.map((item, index) => (
            <View key={item.id} style={styles.row}>
              <Text style={styles.rowIndex} color={theme['c-font-label']} size={13}>
                {index + 1}.
              </Text>
              <Text style={styles.rowLabel} numberOfLines={1}>
                {item.name}
              </Text>
              <TouchableOpacity
                style={styles.iconBtn}
                disabled={index === 0}
                onPress={() => move(index, -1)}
              >
                {/* chevron-left 旋转 90° 作上移箭头，与项目自带图标同一套字形 */}
                <View style={{ transform: [{ rotate: '90deg' }] }}>
                  <Icon
                    name="chevron-left"
                    size={17}
                    color={index === 0 ? theme['c-400'] : theme['c-primary']}
                  />
                </View>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.iconBtn}
                disabled={index === orderedList.length - 1}
                onPress={() => move(index, 1)}
              >
                <View style={{ transform: [{ rotate: '-90deg' }] }}>
                  <Icon
                    name="chevron-left"
                    size={17}
                    color={index === orderedList.length - 1 ? theme['c-400'] : theme['c-primary']}
                  />
                </View>
              </TouchableOpacity>
              <TouchableOpacity style={styles.iconBtn} onPress={() => removeSource(item.id)}>
                <Icon name="close" size={15} color={theme['c-500']} />
              </TouchableOpacity>
            </View>
          ))}
        </View>
      ) : null}

      {inactiveSources.length ? (
        <>
          <Text style={styles.sectionLabel} color={theme['c-font-label']} size={12}>
            {t('auto_switch_strategy_participating_add')}
          </Text>
          <View style={styles.list}>
            {inactiveSources.map((item) => (
              <View key={item.id} style={styles.row}>
                <Text style={styles.rowLabel} numberOfLines={1} color={theme['c-600']}>
                  {item.name}
                </Text>
                <TouchableOpacity style={styles.iconBtn} onPress={() => addSource(item.id)}>
                  <Text color={theme['c-primary']} size={15}>
                    ＋
                  </Text>
                </TouchableOpacity>
              </View>
            ))}
          </View>
        </>
      ) : null}

      {!allSources.length ? (
        <Text style={styles.emptyTip} color={theme['c-font-label']} size={12}>
          {t('auto_switch_strategy_participating_empty')}
        </Text>
      ) : null}
    </SubTitle>
  )
})

const styles = StyleSheet.create({
  summary: {
    marginBottom: 8,
    lineHeight: 16,
  },
  sectionLabel: {
    marginTop: 10,
    marginBottom: 6,
  },
  list: {
    borderRadius: 8,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(128, 128, 128, 0.2)',
  },
  rowIndex: {
    width: 22,
  },
  rowLabel: {
    flex: 1,
    fontSize: 14,
    paddingRight: 6,
  },
  iconBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  emptyTip: {
    marginTop: 6,
    lineHeight: 16,
  },
})

export default ParticipatingSources
