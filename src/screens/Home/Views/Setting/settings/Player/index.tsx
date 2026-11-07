import { memo } from 'react'

import Section from '../../components/Section'
import IsSavePlayTime from './IsSavePlayTime'
import IsSwipeToShowPlaylist from './IsSwipeToShowPlaylist'
import PlayHighQuality from './PlayHighQuality'
import IsHandleAudioFocus from './IsHandleAudioFocus'
import IsEnableAudioPreload from './IsEnableAudioPreload'
import IsAutoCleanPlayedList from './IsAutoCleanPlayedList'
import IsShowBluetoothLyric from './IsShowBluetoothLyric'
import IsShowNotificationImage from './IsShowNotificationImage'
import IsShowLyricTranslation from './IsShowLyricTranslation'
import IsShowLyricRoma from './IsShowLyricRoma'
import IsS2T from './IsS2T'
import ClearCache from './ClearCache'
import IsEnableAutoToggleSource from './IsEnableAutoToggleSource'
import ToggleSourceMaxRetry from './ToggleSourceMaxRetry'
import IsEnableFailureStrategy from './IsEnableFailureStrategy'
import FailureStrategy from './FailureStrategy'
import PlaybackStrategySelector from './PlaybackStrategySelector'
import AutoTogglePlatform from './AutoTogglePlatform'
import ParticipatingSources from './ParticipatingSources'
import IsAutoPlayOnReturn from './IsAutoPlayOnReturn'
import { useI18n } from '@/lang'

export default memo(() => {
  const t = useI18n()

  return (
    <Section title={t('setting_player')} sectionId="setting_player">
      <IsSavePlayTime />
      <IsAutoPlayOnReturn />
      <IsSwipeToShowPlaylist />
      <IsAutoCleanPlayedList />
      <IsHandleAudioFocus />
      <IsEnableAudioPreload />
      <IsShowBluetoothLyric />
      <IsShowLyricTranslation />
      <IsShowLyricRoma />
      <IsS2T />
      <ClearCache />
      {/* 自动切换策略（复刻 KMusic 设置，按截图分组顺序排列） */}
      <PlaybackStrategySelector />
      <IsEnableAutoToggleSource />
      <ToggleSourceMaxRetry />
      <ParticipatingSources />
      <AutoTogglePlatform />
      <IsEnableFailureStrategy />
      <FailureStrategy />
      <PlayHighQuality />
    </Section>
  )
})
