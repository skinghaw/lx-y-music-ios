import { memo, useMemo } from 'react'

import { StyleSheet, View } from 'react-native'

import SubTitle from '../../components/SubTitle'
import CheckBox from '@/components/common/CheckBox'
import { useSettingValue } from '@/store/setting/hook'
import { useI18n } from '@/lang'
import { updateSetting } from '@/core/common'
import type { NAV_ID_Type } from '@/config/constant'

const LIST = [
  { page: 'nav_discovery', name: 'setting_basic_startup_page_nav_discovery' },
  { page: 'nav_songlist', name: 'setting_basic_startup_page_nav_songlist' },
  { page: 'nav_search', name: 'setting_basic_startup_page_nav_search' },
  { page: 'nav_love', name: 'setting_basic_startup_page_nav_love' },
  { page: 'nav_setting', name: 'setting_basic_startup_page_nav_setting' },
] as const

const Item = ({ page, label }: { page: NAV_ID_Type, label: string }) => {
  const startupPage = useSettingValue('common.startupPage')
  const isActive = useMemo(() => startupPage == page, [startupPage, page])
  return (
    <CheckBox
      marginRight={8}
      check={isActive}
      label={label}
      onChange={() => {
        updateSetting({ 'common.startupPage': page })
      }}
      need
    />
  )
}

export default memo(() => {
  const t = useI18n()

  return (
    <SubTitle title={t('setting_basic_startup_page')}>
      <View style={styles.list}>
        {LIST.map((item) => (
          <Item key={item.page} page={item.page} label={t(item.name)} />
        ))}
      </View>
    </SubTitle>
  )
})

const styles = StyleSheet.create({
  list: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
})
