import { forwardRef, useImperativeHandle, useRef, useState } from 'react'
import { ScrollView, View } from 'react-native'
import Popup, { type PopupType, type PopupProps } from '@/components/common/Popup'
import { useI18n } from '@/lang'

import SettingVolume from './settings/SettingVolume'
import SettingPlaybackRate from './settings/SettingPlaybackRate'
import SettingLrcFontSize from './settings/SettingLrcFontSize'
import SettingLrcColor from './settings/SettingLrcColor'
import SettingLrcAlign from './settings/SettingLrcAlign'
import SettingMiniLyricAlign from './settings/SettingMiniLyricAlign'
import SettingCoverSpin from '@/screens/PlayDetail/components/SettingPopup/settings/SettingCoverSpin.tsx'
import SettingCoverShape from './settings/SettingCoverShape'
import SettingCoverSize from './settings/SettingCoverSize'
import SettingSoundEffect from './settings/SettingSoundEffect'

export interface SettingPopupProps extends Omit<PopupProps, 'children'> {
  direction: 'vertical' | 'horizontal'
}

export interface SettingPopupType {
  show: () => void
}

export default forwardRef<SettingPopupType, SettingPopupProps>(({ direction, ...props }, ref) => {
  const [visible, setVisible] = useState(false)
  const popupRef = useRef<PopupType>(null)
  // console.log('render import export')
  const t = useI18n()

  useImperativeHandle(ref, () => ({
    show() {
      if (visible) popupRef.current?.setVisible(true)
      else {
        setVisible(true)
        requestAnimationFrame(() => {
          popupRef.current?.setVisible(true)
        })
      }
    },
  }))

  return visible ? (
    <Popup ref={popupRef} title={t('play_detail_setting_title')} {...props}>
      <ScrollView>
        <View onStartShouldSetResponder={() => true}>
          <SettingVolume />
          <SettingPlaybackRate />
          <SettingSoundEffect />
          <SettingLrcFontSize direction={direction} />
          {/* 歌词颜色紧跟在字号之后：这两项都是「歌词怎么显示」，用户调完字号就会顺手调颜色 */}
          <SettingLrcColor />
          <SettingCoverSize />
          <SettingLrcAlign />
          <SettingMiniLyricAlign />
          <SettingCoverSpin />
          {/* 方形封面置于旋转开关之后：两者互斥，紧邻便于用户对照（方形时旋转被忽略） */}
          <SettingCoverShape />
        </View>
      </ScrollView>
    </Popup>
  ) : null
})
