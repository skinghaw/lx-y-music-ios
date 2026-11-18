import { memo } from 'react'

import { useSettingValue } from '@/store/setting/hook'
import type { PlayStrategy } from '@/config/playStrategy'
import { normalizeFailoverChain } from '@/config/playStrategy'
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
  const failoverChain = useSettingValue('player.failoverChain')
  const chain = normalizeFailoverChain(failoverChain)
  const platformSwitchEnabled = chain.includes('switchPlatform')

  return (
    <Section>
      <PlayHighQuality />
      {/* 播放失败处理：可自行排序的失败步骤链（换音源 / 换平台 / 降音质 / 下一首） */}
      <PlaybackStrategy />
      {/*
        平台顺序表只在「换平台」这一步启用时才有意义。
        注意这里是音乐平台（kw/kg/tx…）的顺序，不是自定义音源的顺序
        —— 自定义音源由「基本设置 → 自定义源管理」里的 common.apiSource 决定。
      */}
      {platformSwitchEnabled
        ? (
          <SourceOrderEditor
            titleKey="setting_play_platform_priority"
            tipKey="setting_play_platform_priority_tip"
            orderSettingKey="player.platformOrder"
            disabledSettingKey="player.platformDisabled"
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
