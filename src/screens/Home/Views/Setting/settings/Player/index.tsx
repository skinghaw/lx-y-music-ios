import { memo } from 'react'

import { useSettingValue } from '@/store/setting/hook'
import type { PlayStrategy } from '@/config/playStrategy'
import Section from '../../components/Section'
import IsSavePlayTime from './IsSavePlayTime'
import IsAutoPlayOnStartup from './IsAutoPlayOnStartup'
import IsAutoCleanPlayedList from './IsAutoCleanPlayedList'
import FailoverPolicy from './FailoverPolicy'
import IsHandleAudioFocus from './IsHandleAudioFocus'
import IsEnableAudioOffload from './IsEnableAudioOffload'
import IsEnableAudioPreload from './IsEnableAudioPreload'
import UseNativeFlacPlayer from './UseNativeFlacPlayer'
import IsShowLyricTranslation from './IsShowLyricTranslation'
import IsShowLyricRoma from './IsShowLyricRoma'
import IsShowBluetoothLyric from './IsShowBluetoothLyric'
import IsS2T from './IsS2T'
import CardSelfCheck from './CardSelfCheck'
import ClearCache from './ClearCache'
import CachePolicy from './CachePolicy'
import PlayHighQuality from './PlayHighQuality'
import PlaybackStrategy from './PlaybackStrategy'
import SourceOrderEditor from './SourceOrderEditor'

export default memo(() => {
  const strategy = useSettingValue('player.playStrategy') as PlayStrategy

  return (
    <Section>
      <PlayHighQuality />
      {/* 播放失败处理：换源方式 + 可自行排序的失败步骤链（换源 / 降音质 / 下一首） */}
      <PlaybackStrategy />
      {strategy === 'toggleSource'
        ? (
          <SourceOrderEditor
            titleKey="setting_play_toggle_source_order"
            tipKey="setting_play_toggle_source_order_tip"
            orderSettingKey="player.toggleSourceOrder"
            disabledSettingKey="player.toggleSourceDisabled"
          />
          )
        : null}
      {strategy === 'togglePlatform'
        ? (
          <SourceOrderEditor
            titleKey="setting_play_platform_priority"
            tipKey="setting_play_platform_priority_tip"
            orderSettingKey="player.platformPriority"
          />
          )
        : null}
      {/* 缓存策略：默认不缓存播放地址与歌词，拖进度条才存一次 */}
      <CachePolicy />
      {/* 播放失败兜底：自动跳下一首开关 + 连续失败上限 + 单曲取链超时 */}
      <FailoverPolicy />
      <IsSavePlayTime />
      <IsAutoPlayOnStartup />
      <IsAutoCleanPlayedList />
      <IsHandleAudioFocus />
      <IsEnableAudioOffload />
      <IsEnableAudioPreload />
      <UseNativeFlacPlayer />
      <IsShowLyricTranslation />
      <IsShowLyricRoma />
      <IsShowBluetoothLyric />
      <IsS2T />
      <CardSelfCheck />
      <ClearCache />
    </Section>
  )
})
