import { useRef, useImperativeHandle, forwardRef, useState } from 'react'
import ConfirmAlert, { type ConfirmAlertType } from '@/components/common/ConfirmAlert'
import Text from '@/components/common/Text'
import { View, TouchableOpacity } from 'react-native'
import Input, { type InputType } from '@/components/common/Input'
import { confirmDialog, createStyle, toast } from '@/utils/tools'
import { useTheme } from '@/store/theme/hook'
import { useI18n } from '@/lang'
// import SourceSelector, { type SourceSelectorProps, type SourceSelectorType } from '../SourceSelector'
import { type Source } from '@/store/songlist/state'
import { selectFile } from '@/utils/fs'
import { LXM_FILE_EXT_RXP } from '@/config/constant'
import { handleImportList } from '@/screens/Home/Views/Setting/settings/Backup/actions'

interface IdInputType {
  setText: (text: string) => void
  getText: () => string
  focus: () => void
}
const IdInput = forwardRef<IdInputType, {}>((props, ref) => {
  const theme = useTheme()
  const t = useI18n()
  const [text, setText] = useState('')
  const inputRef = useRef<InputType>(null)

  useImperativeHandle(ref, () => ({
    getText() {
      return text.trim()
    },
    setText(text) {
      setText(text)
    },
    focus() {
      inputRef.current?.focus()
    },
  }))

  return (
    <Input
      ref={inputRef}
      placeholder={t('songlist_open_input_placeholder')}
      value={text}
      onChangeText={setText}
      style={{ ...styles.input, backgroundColor: theme['c-primary-input-background'] }}
    />
  )
})

export interface ModalProps {
  onOpenId: (id: string) => void
  // onSourceChange: SourceSelectorProps['onSourceChange']
}
export interface ModalType {
  show: (source: Source) => void
}

export default forwardRef<ModalType, ModalProps>(({ onOpenId }, ref) => {
  const alertRef = useRef<ConfirmAlertType>(null)
  const inputRef = useRef<IdInputType>(null)
  const [visible, setVisible] = useState(false)
  const [alertKey, setAlertKey] = useState(0)
  const theme = useTheme()
  const t = useI18n()

  const handleShow = (_source: Source) => {
    setAlertKey(k => k + 1)
    requestAnimationFrame(() => {
      alertRef.current?.setVisible(true)
      setTimeout(() => {
        inputRef.current?.focus()
      }, 300)
    })
  }

  useImperativeHandle(ref, () => ({
    show(source) {
      if (!visible) setVisible(true)
      requestAnimationFrame(() => {
        handleShow(source)
      })
    },
  }))

  const handleConfirm = () => {
    let id = inputRef.current?.getText() ?? ''
    if (!id.length) return
    if (id.length > 500) id = id.substring(0, 500)
    alertRef.current?.setVisible(false)
    onOpenId(id)
  }

  /**
   * 从本地文件导入歌单（2026-11-09 用户需求：「我的」页右上角加号要能导入 lxmc）。
   *
   * 走的是与「设置 → 备份 → 导入」同一条解析链（handleImportList），因此
   * 单歌单（playlist / playListPart_v2）只会新增歌单，整包（allData_v2）仍按
   * 备份语义恢复 —— 两条入口互不影响。
   *
   * 时序：先关掉 ConfirmAlert 再调原生选择器。UIDocumentPicker 覆盖在仍然存在的
   * RN Modal 上时，dismiss 后整页会卡死（项目里已踩过这个坑）。
   */
  const handleImportLocal = () => {
    alertRef.current?.setVisible(false)
    setTimeout(() => {
      void selectFile({ extTypes: LXM_FILE_EXT_RXP })
        .then(async(res) => {
          if (!res?.data) return
          const ok = await confirmDialog({
            message: global.i18n.t('my_list_import_local_confirm'),
          })
          if (ok) handleImportList(res.data)
        })
        .catch((err: any) => {
          if (err?.code === 'picker_cancelled') return
          toast(global.i18n.t('setting_backup_part_import_list_tip_error'))
        })
    }, 320)
  }

  return visible ? (
    <ConfirmAlert key={alertKey} ref={alertRef} onConfirm={handleConfirm}>
      <View style={styles.content}>
        <View style={styles.col}>
          {/* <SourceSelector style={{ ...styles.selector, backgroundColor: theme['c-primary-input-background'] }} ref={sourceSelectorRef} onSourceChange={onSourceChange} /> */}
          <IdInput ref={inputRef} />
        </View>
        <Text style={styles.inputTipText} size={13} color={theme['c-600']}>
          {t('songlist_open_input_tip')}
        </Text>
        <TouchableOpacity style={styles.importBtn} onPress={handleImportLocal} activeOpacity={0.7}>
          <Text size={13} color={theme['c-primary']}>{t('my_list_import_local')}</Text>
        </TouchableOpacity>
      </View>
    </ConfirmAlert>
  ) : null
})

const styles = createStyle({
  content: {
    flexGrow: 1,
    flexShrink: 1,
    flexDirection: 'column',
  },
  col: {
    flexDirection: 'row',
    height: 38,
  },
  // selector: {
  //   borderTopLeftRadius: 4,
  //   borderBottomLeftRadius: 4,
  // },
  input: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 290,
    // borderRadius: 4,
    // borderTopRightRadius: 4,
    // borderBottomRightRadius: 4,
    // paddingTop: 2,
    // paddingBottom: 2,
    height: '100%',
  },
  inputTipText: {
    marginTop: 15,
    // lineHeight: 18,
  },
  importBtn: {
    marginTop: 14,
    alignSelf: 'flex-start',
    paddingVertical: 6,
  },
})
