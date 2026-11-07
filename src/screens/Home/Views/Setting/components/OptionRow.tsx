import { memo } from 'react'

import { View, TouchableOpacity } from 'react-native'

import Text from '@/components/common/Text'
import { useTheme } from '@/store/theme/hook'
import { createStyle } from '@/utils/tools'

export interface OptionRowItem<T extends string> {
  value: T
  label: string
}

interface Props<T extends string> {
  label: string
  value: T
  options: Array<OptionRowItem<T>>
  onChange: (value: T) => void
  /** 说明文字（可选） */
  desc?: string
}

// 「设置项 + 右侧选项胶囊」的通用行。
// 复刻 KMusic 主题设置里「海报形状 / 播放页样式」这类可切换项的交互。
function OptionRow<T extends string>({ label, value, options, onChange, desc }: Props<T>) {
  const theme = useTheme()

  return (
    <View style={styles.container}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.options}>
        {options.map((option) => {
          const active = option.value === value
          return (
            <TouchableOpacity
              key={option.value}
              style={[
                styles.pill,
                {
                  backgroundColor: active ? theme['c-primary-background-hover'] : 'transparent',
                  borderColor: active ? theme['c-primary'] : theme['c-border-background'],
                },
              ]}
              activeOpacity={0.6}
              onPress={() => {
                if (active) return
                onChange(option.value)
              }}
            >
              <Text
                size={12}
                color={active ? theme['c-primary-font'] : theme['c-font-label']}
              >
                {option.label}
              </Text>
            </TouchableOpacity>
          )
        })}
      </View>
      {desc ? (
        <Text style={styles.desc} size={11} color={theme['c-font-label']}>
          {desc}
        </Text>
      ) : null}
    </View>
  )
}

const styles = createStyle({
  container: {
    paddingVertical: 8,
    paddingRight: 15,
  },
  label: {
    fontSize: 15,
    marginBottom: 8,
  },
  options: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  pill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
    borderWidth: 1,
    marginRight: 8,
    marginBottom: 4,
  },
  desc: {
    marginTop: 4,
    lineHeight: 15,
  },
})

export default memo(OptionRow) as typeof OptionRow
