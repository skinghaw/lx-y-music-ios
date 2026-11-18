import { memo, useState, useEffect } from 'react'
import { View } from 'react-native'

import SubTitle from '../../components/SubTitle'
import Button from '../../components/Button'
import CheckBox from '@/components/common/CheckBox'
import { toast, confirmDialog, createStyle, resetNotificationPermissionCheck, resetIgnoringBatteryOptimizationCheck } from '@/utils/tools'
import { sizeFormate } from '@/utils'
import { useSettingValue } from '@/store/setting/hook'
import { updateSetting } from '@/core/common'
import { useI18n } from '@/lang'
import Text from '@/components/common/Text'
import { getAppCacheSize, clearAppCache, enforceCacheLimit, getAudioCacheSize, clearAudioCache, enforceAudioCacheLimit } from '@/utils/nativeModules/cache'
import { clearLyric, clearMusicUrl, clearOtherSource, getMetaCache } from '@/utils/data'
import { clearSonglistDetailCache, getSonglistDetailCacheSummary } from '@/utils/data/songlistDetail'
import { clearPlaylistIndexCache, getPlaylistIndexCacheSummary } from '@/utils/data/playlistIndex'
import { clearPlatformMatchCache, getPlatformMatchCacheCount } from '@/utils/data/platformMatchCache'
import { clearAudioSourceMatchCache, getAudioSourceMatchCacheCount } from '@/utils/data/audioSourceMatchCache'
import { getUnplayableCount, resetUnplayable } from '@/core/player/unplayable'

// 缓存大小上限预设（MB，0 = 不限制）
const CACHE_LIMIT_OPTIONS = [
  { value: 0, label: '不限制' },
  { value: 128, label: '128MB' },
  { value: 256, label: '256MB' },
  { value: 512, label: '512MB' },
  { value: 1024, label: '1GB' },
  { value: 2048, label: '2GB' },
]

// 歌曲（音频流）缓存上限预设（MB，0 = 不限制）。
// 与应用缓存上限分开：音频是播放引擎落盘的流数据，量级比封面/临时文件大得多，
// 默认 2GB；超出后按「最久没碰过」自动清（见 core/player/audioCacheLimit.ts）。
const AUDIO_CACHE_LIMIT_OPTIONS = [
  { value: 0, label: '不限制' },
  { value: 512, label: '512MB' },
  { value: 1024, label: '1GB' },
  { value: 2048, label: '2GB' },
  { value: 4096, label: '4GB' },
]

const CacheRow = ({ label, action, disabled, onPress }: {
  label: string
  action: string
  disabled?: boolean
  onPress: () => void
}) => (
  <View style={styles.row}>
    <Text size={12} style={styles.rowLabel} numberOfLines={2}>{label}</Text>
    <Button disabled={disabled} onPress={onPress}>{action}</Button>
  </View>
)

/**
 * 资源管理器：应用内**全部**可清理的缓存集中在这里，逐项统计 + 逐项清理。
 *
 * 1) 应用缓存（Caches/Tmp：播放缓存、封面/图片缓存等）
 * 2) 歌单缓存（本地保存的歌单整表，见 utils/data/songlistDetail）
 * 3) 歌曲 URL 缓存（storage）
 * 4) 歌词缓存（storage）
 * 5) 换平台歌曲信息缓存（storage）
 *
 * 此前 3/4/5 分散在「其他设置 - 其他缓存管理」里，歌单缓存则完全没有入口；
 * 现已统一收口到本面板，「其他设置」不再保留缓存入口。
 */
export default memo(() => {
  const t = useI18n()
  const cacheLimit = useSettingValue('player.cacheLimit')
  const audioCacheLimit = useSettingValue('player.audioCacheLimit')
  const [appCacheSize, setAppCacheSize] = useState<string | null>(null)
  const [audioCacheBytes, setAudioCacheBytes] = useState<number | null>(null)
  const [audioCleaning, setAudioCleaning] = useState(false)
  const [songlistCache, setSonglistCache] = useState<{ count: number, songCount: number, size: number } | null>(null)
  const [playlistIndexCache, setPlaylistIndexCache] = useState<{ count: number, playlistCount: number } | null>(null)
  const [metaCache, setMetaCache] = useState<{
    otherSourceKeys: string[]
    musicUrlKeys: string[]
    lyricKeys: string[]
  } | null>(null)
  const [appCleaning, setAppCleaning] = useState(false)
  const [songlistCleaning, setSonglistCleaning] = useState(false)
  const [playlistIndexCleaning, setPlaylistIndexCleaning] = useState(false)
  const [toggleCacheCount, setToggleCacheCount] = useState(0)
  const [toggleCleaning, setToggleCleaning] = useState(false)
  const [audioSourceCacheCount, setAudioSourceCacheCount] = useState(0)
  const [audioSourceCleaning, setAudioSourceCleaning] = useState(false)
  const [unplayableCount, setUnplayableCount] = useState(0)
  const [unplayableCleaning, setUnplayableCleaning] = useState(false)
  const [urlCleaning, setUrlCleaning] = useState(false)
  const [lyricCleaning, setLyricCleaning] = useState(false)
  const [otherSourceCleaning, setOtherSourceCleaning] = useState(false)

  const refreshAppCache = () => {
    // getAppCacheSize（iOS 原生 CacheModule）遍历 Caches + Tmp，已包含云盘播放缓存、
    // 播放器缓存、封面缓存等全部应用缓存，无需再叠加子目录统计。
    void getAppCacheSize().then((size) => {
      setAppCacheSize(sizeFormate(size))
    })
  }

  const refreshAudioCache = () => {
    // 歌曲（音频流）缓存：只统计播放引擎落盘的音频，不含 URL/换平台/歌词
    void getAudioCacheSize().then((size) => {
      setAudioCacheBytes(size)
    })
  }

  const refreshSonglistCache = () => {
    // 歌单缓存存在 AsyncStorage 里，不在 Caches/Tmp 目录，getAppCacheSize 统计不到
    // 资源管理器要显示占用，需要 withSize（会序列化每条缓存，故只在这一处开启）
    void getSonglistDetailCacheSummary({ withSize: true }).then((summary) => {
      setSonglistCache({ count: summary.count, songCount: summary.songCount, size: summary.size })
    })
  }

  const refreshMetaCache = () => {
    void getMetaCache().then(setMetaCache)
  }

  const refreshPlaylistIndexCache = () => {
    // 「我的歌单」列表缓存（各平台一份，见 utils/data/playlistIndex）
    void getPlaylistIndexCacheSummary().then((summary) => {
      setPlaylistIndexCache({ count: summary.count, playlistCount: summary.playlistCount })
    })
  }

  const refreshToggleCache = () => {
    // 换平台匹配缓存（原歌曲 → 换到的**平台**，见 utils/data/platformMatchCache）
    setToggleCacheCount(getPlatformMatchCacheCount())
    // 换音源记录（歌曲 → 救活它的**音源脚本**，见 utils/data/audioSourceMatchCache）
    setAudioSourceCacheCount(getAudioSourceMatchCacheCount())
    // 播放失败（灰色）标记，见 core/player/unplayable —— 与上面两张表同属提速索引
    setUnplayableCount(getUnplayableCount())
  }

  const refreshAll = () => {
    refreshAppCache()
    refreshAudioCache()
    refreshSonglistCache()
    refreshMetaCache()
    refreshPlaylistIndexCache()
    refreshToggleCache()
  }

  /**
   * 只清「歌曲缓存」（音频流）。
   *
   * 不动播放地址缓存、换平台匹配表、换音源记录、歌词缓存 —— 那些是提速用的索引：
   * 清掉之后下次听同一首又要重新取链/重新匹配，反而更慢。
   * 用户 2026-11-11 明确要求这两个维度分开。
   */
  const handleClearAudioCache = () => {
    if (!audioCacheBytes) return
    void confirmDialog({
      message: '只清歌曲（音频流）缓存：播放地址、换平台匹配、换音源记录、歌词等提速数据会保留。是否继续？',
      confirmButtonText: t('list_remove_tip_button'),
    }).then((confirm) => {
      if (!confirm) return
      setAudioCleaning(true)
      void clearAudioCache()
        .then(() => { toast(t('setting_other_cache_clear_success_tip')) })
        .finally(() => {
          refreshAudioCache()
          refreshAppCache()
          setAudioCleaning(false)
        })
    })
  }

  const handleCleanAppCache = () => {
    if (appCacheSize == null) return
    void confirmDialog({
      message: t('confirm_tip'),
      confirmButtonText: t('list_remove_tip_button'),
    }).then((confirm) => {
      if (!confirm) return
      setAppCleaning(true)
      // clearAppCache 清理 Caches + Tmp 全部缓存；clearMusicUrl 清理播放链接缓存（storage），
      // 二者互补，无需再单独清理云盘/播放器子目录。
      void Promise.all([
        clearAppCache(),
        clearMusicUrl(),
        resetNotificationPermissionCheck(),
        resetIgnoringBatteryOptimizationCheck(),
      ])
        .then(() => { toast(t('setting_other_cache_clear_success_tip')) })
        .finally(() => {
          refreshAll()
          setAppCleaning(false)
        })
    })
  }

  const handleClearSonglistCache = () => {
    if (!songlistCache?.count) return
    void confirmDialog({
      message: '清空后再次进入歌单需要重新联网拉取全部歌曲，是否继续？',
      confirmButtonText: t('list_remove_tip_button'),
    }).then((confirm) => {
      if (!confirm) return
      setSonglistCleaning(true)
      void clearSonglistDetailCache()
        .then(() => { toast(t('setting_other_cache_clear_success_tip')) })
        .finally(() => {
          refreshSonglistCache()
          setSonglistCleaning(false)
        })
    })
  }

  const handleClearMusicUrlCache = () => {
    if (!metaCache?.musicUrlKeys.length) return
    setUrlCleaning(true)
    void clearMusicUrl(metaCache.musicUrlKeys)
      .then(() => { toast(t('setting_other_cache_clear_success_tip')) })
      .finally(() => {
        refreshMetaCache()
        setUrlCleaning(false)
      })
  }

  const handleClearPlaylistIndexCache = () => {
    if (!playlistIndexCache?.count) return
    void confirmDialog({
      message: '清空后「我的歌单」需要重新联网拉取列表，是否继续？',
      confirmButtonText: t('list_remove_tip_button'),
    }).then((confirm) => {
      if (!confirm) return
      setPlaylistIndexCleaning(true)
      void clearPlaylistIndexCache()
        .then(() => { toast(t('setting_other_cache_clear_success_tip')) })
        .finally(() => {
          refreshPlaylistIndexCache()
          setPlaylistIndexCleaning(false)
        })
    })
  }

  const handleClearLyricCache = () => {
    if (!metaCache?.lyricKeys.length) return
    setLyricCleaning(true)
    void clearLyric(metaCache.lyricKeys)
      .then(() => { toast(t('setting_other_cache_clear_success_tip')) })
      .finally(() => {
        refreshMetaCache()
        setLyricCleaning(false)
      })
  }

  const handleClearOtherSourceCache = () => {
    if (!metaCache?.otherSourceKeys.length) return
    setOtherSourceCleaning(true)
    void clearOtherSource(metaCache.otherSourceKeys)
      .then(() => { toast(t('setting_other_cache_clear_success_tip')) })
      .finally(() => {
        refreshMetaCache()
        setOtherSourceCleaning(false)
      })
  }

  /**
   * 清空「换源匹配缓存」。
   *
   * 注意这只清「这首歌该去哪个平台」的匹配结果，**不动**歌单本身：
   * 歌单记录里那份 `meta.toggleMusicInfo` 仍然保留（那是落雪原生的换源写回机制），
   * 所以清完不会出现「本来能播的歌突然播不了」，只是下次会重新走一遍换平台匹配。
   */
  const handleClearToggleCache = () => {
    if (!toggleCacheCount) return
    void confirmDialog({
      message: '清空后下次播放这些歌会重新做一次换平台匹配（歌单里的换平台记录不受影响），是否继续？',
      confirmButtonText: t('list_remove_tip_button'),
    }).then((confirm) => {
      if (!confirm) return
      setToggleCleaning(true)
      void clearPlatformMatchCache()
        .then(() => { toast(t('setting_other_cache_clear_success_tip')) })
        .finally(() => {
          refreshToggleCache()
          setToggleCleaning(false)
        })
    })
  }

  /**
   * 清空「换音源记录」。
   *
   * 只清「这首歌上次靠哪个音源脚本成功」这条记录，不动 common.apiSource
   * （当前生效的音源是用户在设置里选的，不能被清缓存改掉）。
   */
  const handleClearAudioSourceCache = () => {
    if (!audioSourceCacheCount) return
    void confirmDialog({
      message: '清空后这些歌下次失败时会重新按安装顺序挑音源（当前生效的音源不受影响），是否继续？',
      confirmButtonText: t('list_remove_tip_button'),
    }).then((confirm) => {
      if (!confirm) return
      setAudioSourceCleaning(true)
      void clearAudioSourceMatchCache()
        .then(() => { toast(t('setting_other_cache_clear_success_tip')) })
        .finally(() => {
          refreshToggleCache()
          setAudioSourceCleaning(false)
        })
    })
  }

  /**
   * 清空「播放失败（灰色）标记」。
   *
   * 默认**不随其它缓存一起清**（用户 2026-11-16 要求与换平台缓存一起留着）：
   * 这些标记能让长期下架的歌下次直接跳过，而不是每次冷启动都重搜五个平台再失败。
   * 只有用户在这里主动点才清，清完那些歌会重新尝试一次。
   */
  const handleClearUnplayable = () => {
    if (!unplayableCount) return
    void confirmDialog({
      message: '清空后这些灰色的歌会重新尝试匹配一次（不保证能播），是否继续？',
      confirmButtonText: t('list_remove_tip_button'),
    }).then((confirm) => {
      if (!confirm) return
      setUnplayableCleaning(true)
      try {
        resetUnplayable()
        toast(t('setting_other_cache_clear_success_tip'))
      } finally {
        refreshToggleCache()
        setUnplayableCleaning(false)
      }
    })
  }

  const handleSetCacheLimit = (value: number) => {
    updateSetting({ 'player.cacheLimit': value })
  }

  const handleSetAudioCacheLimit = (value: number) => {
    updateSetting({ 'player.audioCacheLimit': value })
    // 改了上限立刻收敛一次，用户不用等下一次切歌才看到占用下降
    if (value > 0) {
      void enforceAudioCacheLimit(value * 1024 * 1024).finally(() => { refreshAudioCache() })
    }
  }

  useEffect(() => {
    refreshSonglistCache()
    refreshMetaCache()
    refreshPlaylistIndexCache()
    refreshToggleCache()
    refreshAudioCache()
  }, [])

  useEffect(() => {
    if (Number(cacheLimit) > 0) {
      void enforceCacheLimit(Number(cacheLimit) * 1024 * 1024).finally(() => { refreshAll() })
    } else {
      refreshAppCache()
    }
    // 只在缓存上限变化时执行一次；refreshAll 每次渲染都会重建，入了依赖会死循环
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheLimit])

  return (
    <SubTitle title={t('setting__other_resource_cache')}>
      <View style={styles.list}>
        <CacheRow
          label={audioCacheBytes == null
            ? t('setting_other_cache_getting')
            : `歌曲缓存（音频流）：${sizeFormate(audioCacheBytes)} / 只清音频，URL、换平台等提速数据保留`}
          action="清空歌曲缓存"
          disabled={audioCleaning || !audioCacheBytes}
          onPress={handleClearAudioCache}
        />
        <CacheRow
          label={appCacheSize == null
            ? t('setting_other_cache_getting')
            : t('setting_other_cache_size') + appCacheSize}
          action={t('setting_other_cache_clear_btn')}
          disabled={appCleaning}
          onPress={handleCleanAppCache}
        />
        <CacheRow
          label={songlistCache == null
            ? t('setting_other_cache_getting')
            : `歌单缓存：${songlistCache.count} 个歌单 · ${songlistCache.songCount} 首（约 ${sizeFormate(songlistCache.size)}）`}
          action="清空歌单缓存"
          disabled={songlistCleaning || !songlistCache?.count}
          onPress={handleClearSonglistCache}
        />
        <CacheRow
          label={playlistIndexCache == null
            ? t('setting_other_cache_getting')
            : `歌单列表缓存：${playlistIndexCache.count} 个平台 · ${playlistIndexCache.playlistCount} 个歌单`}
          action="清空歌单列表缓存"
          disabled={playlistIndexCleaning || !playlistIndexCache?.count}
          onPress={handleClearPlaylistIndexCache}
        />
        <CacheRow
          label={metaCache == null
            ? t('setting_other_cache_getting')
            : `${t('setting__other_music_url_label')}${metaCache.musicUrlKeys.length}`}
          action={t('setting__other_music_url_clear_btn')}
          disabled={urlCleaning || !metaCache?.musicUrlKeys.length}
          onPress={handleClearMusicUrlCache}
        />
        <CacheRow
          label={metaCache == null
            ? t('setting_other_cache_getting')
            : `${t('setting__other_lyric_raw_label')}${metaCache.lyricKeys.length}`}
          action={t('setting__other_lyric_raw_clear_btn')}
          disabled={lyricCleaning || !metaCache?.lyricKeys.length}
          onPress={handleClearLyricCache}
        />
        <CacheRow
          label={metaCache == null
            ? t('setting_other_cache_getting')
            : `${t('setting__other_other_source_label')}${metaCache.otherSourceKeys.length}`}
          action={t('setting__other_other_source_clear_btn')}
          disabled={otherSourceCleaning || !metaCache?.otherSourceKeys.length}
          onPress={handleClearOtherSourceCache}
        />
        <CacheRow
          label={`换平台匹配缓存：${toggleCacheCount} 首（记录这首歌换到了哪个平台，下次播放直接命中）`}
          action="清空换平台匹配缓存"
          disabled={toggleCleaning || !toggleCacheCount}
          onPress={handleClearToggleCache}
        />
        <CacheRow
          label={`换音源记录：${audioSourceCacheCount} 首（记录这首歌上次靠哪个音源脚本成功，下次失败时优先用它）`}
          action="清空换音源记录"
          disabled={audioSourceCleaning || !audioSourceCacheCount}
          onPress={handleClearAudioSourceCache}
        />
        <CacheRow
          label={`播放失败标记：${unplayableCount} 首（歌单里灰掉的那些歌，会随上面两张表一起保留；播成功会自动恢复）`}
          action="清空播放失败标记"
          disabled={unplayableCleaning || !unplayableCount}
          onPress={handleClearUnplayable}
        />
      </View>
      <Text size={12} style={styles.limitTitle}>缓存大小上限（超出后自动清理最旧的缓存）</Text>
      <View style={styles.limitList}>
        {CACHE_LIMIT_OPTIONS.map((opt) => (
          <CheckBox
            key={opt.value}
            marginRight={8}
            check={Number(cacheLimit) == opt.value}
            label={opt.label}
            onChange={() => { handleSetCacheLimit(opt.value) }}
            need
          />
        ))}
      </View>
      <Text size={12} style={styles.limitTitle}>歌曲缓存上限（只算音频，超出后自动清理最久没听的）</Text>
      <View style={styles.limitList}>
        {AUDIO_CACHE_LIMIT_OPTIONS.map((opt) => (
          <CheckBox
            key={opt.value}
            marginRight={8}
            check={Number(audioCacheLimit ?? 0) == opt.value}
            label={opt.label}
            onChange={() => { handleSetAudioCacheLimit(opt.value) }}
            need
          />
        ))}
      </View>
    </SubTitle>
  )
})

const styles = createStyle({
  list: {
    gap: 4,
    marginBottom: 6,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  rowLabel: {
    flex: 1,
    marginRight: 8,
  },
  limitTitle: {
    marginBottom: 4,
  },
  limitList: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginBottom: 5,
  },
})
