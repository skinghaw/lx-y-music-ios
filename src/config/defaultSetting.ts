import {
  DEFAULT_FAILOVER_CHAIN,
  DEFAULT_PLATFORM_ORDER,
  type PlayStrategy,
} from './playStrategy'

const defaultSetting: LX.AppSetting = {
  version: '2.0',
  'version.autoCheckUpdate': true,
  'common.isAutoTheme': false,
  'common.isDarkMode': false,
  'common.langId': null,
  'common.apiSource': '',
  // 「主源」：平时所有歌都按它播放（见 core/player/audioSourcePriority.ts）。
  // 与 common.apiSource 分开存：apiSource 会被「某首歌命中备用源」临时切走，
  // 主源必须保持不动，下一首才好切回来。空 = 尚未固化，按 apiSource → 列表第一项回退。
  'common.primaryAudioSource': '',
  'common.sourceNameType': 'alias',
  'common.shareType': 'system',
  // 默认 false：首次安装启动时弹出协议弹窗（PactModal），同意后写入 true 不再弹出
  'common.isAgreePact': false,
  'common.autoHidePlayBar': true,
  'common.drawerLayoutPosition': 'left',
  // 启动时默认进入的页面（2026-11-20 用户要求：退出前停在哪个 Tab 不必记住，改为可自定义）。
  // 可选：nav_discovery 推荐 / nav_songlist 歌单 / nav_search 搜索 / nav_love 我的 / nav_setting 设置。
  'common.startupPage': 'nav_discovery',
  // 「启用竖屏首页横向滚动」设置已移除：首页固定，仅通过底部 tab / 侧边栏切换页面。
  // 该键不再被读取；旧安装里残留的 true 值为死数据，无任何代码引用。
  'common.allowProgressBarSeek': true,
  'common.showBackBtn': false,
  'common.showExitBtn': false,
  'common.wy_cookie': '',
  'common.wy_serpapi_key': '',
  'common.tx_cookie': '',
  'common.kg_cookie': '',
  'common.yt_cookie': '',
  'common.isEnableLog': true,
  'common.isEnableSyncLog': false,
  'common.isEnableUserApiLog': false,
  'common.isEnableWebDAVLog': false,
  'common.isEnableSearchLog': false,
  'common.isEnablePlayerLog': false,
  // 错误日志查看器的显示阈值（条）：原来只是页面内 useState，离开设置页就回到 2000，
  // 用户改过的值不保存。
  'common.logMaxLines': 2000,
  'common.bilibili_multi_page': false,
  'common.quality_show_highest': false,

  'common.navStatus': {
    nav_discovery: true,
    nav_songlist: true,
    nav_top: true,
    nav_love: true,
    nav_daily_rec: true,
    nav_my_playlist: true,
    nav_followed_artists: true,
    nav_subscribed_albums: true,
    nav_webdav: true,
    nav_tx_daily_rec: true,
    nav_play_history: true,
  },

  'common.navOrder': [
    'nav_discovery',
    'nav_search',
    'nav_play_history',
    'nav_songlist',
    'nav_top',
    'nav_love',
    'nav_daily_rec',
    'nav_kg_daily_rec',
    'nav_tx_daily_rec',
    'nav_kg_playlist',
    'nav_tx_playlist',
    'nav_followed_artists',
    'nav_subscribed_albums',
    'nav_my_playlist',
    'nav_webdav',
    'nav_local_download',
    'nav_setting',
  ],

  'common.navFlatOrder': [],

  // 推荐页平台按钮顺序（平台 id 数组）。空数组 = 按默认顺序显示；
  // 排在第一位的平台为进入推荐页时的默认选中平台。
  'common.discoveryPlatformOrder': [],

  'common.sectionExpandedStatus': {
    setting_player: true,
    setting_download: true,
    setting_theme: true,
    setting_sync: true,
    setting_search: true,
    setting_list: true,
    setting_basic: true,
    setting_other: true,
    setting_backup: true,
    setting_about: true,
    setting_version: true,
    setting_basic_nav_menu: true,
    setting_basic_source_user_api: true,
  },

  'player.startupPushPlayDetailScreen': false,
  'player.togglePlayMethod': 'listLoop',
  'player.playQuality': '320k',
  'player.isSavePlayTime': true,
  'player.volume': 1,
  'player.playbackRate': 1,
  'player.cacheLimit': 0,
  // 歌曲（音频流）缓存上限，单位 MB，0 = 不限制。
  // 与 player.cacheLimit 是两套口径：那个管「应用缓存」（封面/云盘/临时文件），
  // 这个专管播放引擎落盘的音频。超过上限时按「最久没碰过」自动清理（见
  // core/player/audioCacheLimit.ts + 原生 CacheModule.enforceAudioCacheLimit）。
  // 默认 2GB：一个月正常听歌量级，超出就清最旧的，不影响最近在听的。
  'player.audioCacheLimit': 2048,
  'player.timeoutExit': '',
  'player.timeoutExitPlayed': true,
  'player.isAutoCleanPlayedList': false,
  'player.autoSkipOnError': true,
  // 连续「播放失败 → 自动跳下一首」的上限（60s 窗口内）。0 = 不限制。
  // 没网时避免一首接一首把整张歌单跳空（见 core/player/autoSkipGuard.ts）。
  'player.failoverSkipLimit': 4,
  // 单首歌曲「取播放地址」的总时长上限（秒）。到点按失败处理，交给换音源 / 换平台 / 降音质 /
  // 跳下一首 —— 旧实现没有任何总超时，个别歌会一直卡在「缓冲中」（见 core/player/player.ts）。
  //
  // 2026-11-19 20s → 12s：用户实测「就取两次地址，要等八秒十秒」，20s 意味着一次
  // 「平台没资源」的歌要盯着缓冲条半分钟。12s 足够覆盖正常的跨平台搜索 + 取链，
  // 真取不到就早点交给下一步（换源通常一次就能出声，比在这干等快得多）。
  'player.playUrlTimeout': 12,
  // 失败处理链**每一步**的等待时长（秒）：动作下发后这么久还没出声，就判定这一步失败、
  // 进入链里的下一步。最后一步（下一首）走完仍失败才会标记灰色并跳歌。
  //
  // 2026-11-19 8s → 5s：同上的体感问题。5s 仍比一次正常取链（通常 1~3s）留有余量，
  // 但不会让用户在一次无效尝试上等满 8 秒。
  'player.failoverStepTimeout': 5,
  // 上面两个超时做过一次「旧默认值 → 新默认值」的纠正（见 config/setting.ts）。
  // 打标记防止把用户自己调过的值改回去。
  'player.timeoutTunedV2': false,
  // 播放失败时的自动切换策略（见 config/playStrategy.ts）。
  // 默认「自动切换音源」，与上游 allowToggleSource 恒为 true 的既有行为一致：
  // 老用户升级后不会突然失去「取不到地址就换平台」的能力。
  'player.playStrategy': 'toggleSource' as PlayStrategy,
  // 失败处理链的**执行顺序**（数组顺序即尝试顺序，元素见 FailoverStep）。
  // 用户可在「设置 → 播放设置 → 播放失败时处理策略」里上移/下移/删掉某一步。
  // 默认：先降音质 → 刷新地址 → 换音源 → 换平台 → 最后下一首。
  'player.failoverChain': [...DEFAULT_FAILOVER_CHAIN],
  // 缓存策略：**默认缓存播放地址**（2026-11-16 用户要求：记住匹配到的地址，点一下秒播）。
  // 地址带 30 分钟 TTL + 800 条上限 + 过期清理，见 utils/musicUrlCache.ts；
  // 歌词仍然默认不缓存（每次现取）。想省存储可在设置里各自关掉。
  'player.cacheMusicUrl': true,
  'player.cacheLyric': false,
  // 「换平台」用的**平台**顺序（数组顺序即尝试顺序；这里说的是 kw/kg/tx… 音乐平台，
  // 不是「自定义源管理」里的音源脚本 —— 后者由 common.apiSource 决定）
  'player.platformOrder': [...DEFAULT_PLATFORM_ORDER],
  // 上述列表里未勾选的平台（不参与换平台）
  'player.platformDisabled': [] as string[],
  'player.soundEffect.enabled': false,
  'player.soundEffect.preset': 'none',
  'player.soundEffect.convolution.fileName': '',
  'player.soundEffect.convolution.mainGain': 10,
  'player.soundEffect.convolution.sendGain': 0,
  'player.soundEffect.eq.31': 0,
  'player.soundEffect.eq.62': 0,
  'player.soundEffect.eq.125': 0,
  'player.soundEffect.eq.250': 0,
  'player.soundEffect.eq.500': 0,
  'player.soundEffect.eq.1000': 0,
  'player.soundEffect.eq.2000': 0,
  'player.soundEffect.eq.4000': 0,
  'player.soundEffect.eq.8000': 0,
  'player.soundEffect.eq.16000': 0,
  'player.isHandleAudioFocus': true,
  'player.isEnableAudioPreload': false,
  // 预加载下一首时只走 WiFi（默认开）：蜂窝下预取下一首会白烧流量，
  // 而收益只有「切歌快零点几秒」，不划算（用户 2026-11-16 要求）。
  // 判断见 utils/nativeModules/network.ts（原生 getifaddrs，无 NetInfo 依赖）。
  'player.audioPreloadWifiOnly': true,
  'player.cacheSize': '1024',
  'player.isEnableAudioOffload': false,
  'player.useNativeFlacPlayer': false,
  'player.isShowLyricTranslation': true,
  'player.isShowLyricRoma': false,
  'player.isShowNotificationImage': true,
  'player.isS2t': true,
  // 启动软件自动播放（前提：启动时恢复出一首「暂停中」的歌曲）
  'player.startupAutoPlay': false,
  // 蓝牙歌词：开 = 把当前歌词行推送到系统媒体信息（控制中心 / 锁屏 / 车机 / 蓝牙音箱
  // 读的都是同一份 MPNowPlayingInfoCenter，artist 字段承载歌词行）；
  // 关 = 只显示歌名·歌手，不推送歌词行。默认开，保持既有行为。
  'player.isShowBluetoothLyric': true,

  'playDetail.isCoverSpin': false,
  'playDetail.style.align': 'center',
  'playDetail.style.miniLyricAlign': 'center',
  'playDetail.style.coverSize': 100,
  'playDetail.style.coverShape': 'circle',
  'playDetail.vertical.style.lrcFontSize': 200,
  'playDetail.horizontal.style.lrcFontSize': 220,
  'playDetail.isShowLyricProgressSetting': true,

  'search.isShowHotSearch': false,
  'search.isShowHistorySearch': true,
  'search.enabledSources': { kw: true, kg: true, tx: true, wy: true, mg: true, bilibili: true, all: true },

  'list.isClickPlayList': false,
  'list.isShowSource': true,
  'list.isShowAlbumName': true,
  'list.isShowInterval': true,
  'list.isSaveScrollLocation': true,
  'list.addMusicLocationType': 'top',
  'list.isAutoSaveDailyRec': true,
  'list.myListVisibility': {},
  'list.isShowCover': true,

  'menu.playLater': true,
  'menu.addTo': true,
  'menu.dislike': true,

  'menu.moveTo': true,
  'menu.changePosition': true,
  'menu.changeSource': true,
  'artistDetail.albumViewMode': 'grid',

  'download.enable': true,
  'download.path': '',
  'download.fileName': '歌名 - 歌手',
  'download.writeLyric': false,
  'download.writeRomaLyric': false,
  'download.writeEmbedLyric': true,
  'download.writeMetadata': true,
  'download.writePicture': true,
  'download.writeAlias': false,
  'download.quality': '128k',
  // 2026-11-22：点「下载」时先弹音质选择（单曲下载；批量下载不弹，避免刷屏）。
  // 默认开：之前点下载只有一条 2 秒 toast，用户往往没看见就按设置里的音质下了。
  'download.askQuality': true,

  'sync.enable': false,
  'sync.webdav.enable': false,
  'sync.webdav.syncLists': false,
  'sync.webdav.syncPlayHistory': true,
  'sync.webdav.syncDownloadTasks': true,
  'sync.webdav.url': '',
  'sync.webdav.username': '',
  'sync.webdav.password': '',
  'webdav.downloadPath': '',
  'sync.webdav.path': '/LX_Music/',
  'sync.webdav.lastSyncTimeLists': 0,

  'theme.id': 'green',
  'theme.lightId': 'green',
  'theme.darkId': 'black',
  'theme.dynamicBg': true,
  'theme.blur': 18,
  'theme.fontShadow': false,
  'theme.glassOpacity': 40,
  // 「底边不透明度」（0~100）：全软件半透明底（排行榜按钮 / 设置页开关行、操作按钮 /
  // 首页卡片等）统一取自主题色令牌 c-primary-light-900-alpha-200，这里给出它的基础浓度。
  // 80 = 与历史外观一致（主题自带 alpha 0.80）。
  'theme.cardOpacity': 80,
  // 「Tab 栏距离」（0~100）：首页展开态迷你播放器与底部 Tab 栏之间的间距，
  // 100 = 当前间距（手机 12pt / iPad 横屏 8pt），0 = 贴在 Tab 栏上。
  // 与字体大小无关（间距是固定 token），滑杆只在 0~当前值之间缩放。
  'theme.tabBarDistance': 100,
  // 液态玻璃（vendored LiquidGlassKit Metal 折射）开关，仅 iOS 14~26.1 生效；
  // 关闭走系统磨砂。「玻璃不透明度」设置只对磨砂形态有意义（见 ThemeScreen）。
  // 26.2+ 强制磨砂（开关已隐藏、消费点门控，2026-09-30 定案）
  'theme.liquidGlass': true,
  'theme.isLandscapeStretch': false,
  // 歌单页封面列数（手机竖屏）：2 / 3 个一排，默认 2。
  // iPad 与大屏仍在 List.tsx 里按可用宽度自适应多列。
  'theme.songlistColumns': 2,
  'theme.customBgPicPath': '',
  'theme.picOpacity': 76,
  'theme.subContainerOpacity': 50,
  // 「未播放歌词颜色」：播放页里**非激活行**（还没唱到的、以及已经唱过的）的文字颜色。
  // 取值：
  //   'auto'   —— 跟随动态壁纸（取当前背景图的平均色算明暗，亮底给深灰、暗底给浅灰）；
  //   'theme'  —— 主题自带的灰（c-450 / c-400，历史外观）；
  //   '#rrggbb' —— 自定义颜色。
  // 背景色与灰色撞在一起看不清时改这里，而不是给歌词区铺底板（后者会糊掉整张壁纸）。
  'theme.lyricInactiveColor': 'auto',
}

if (new Date().getMonth() < 2) {
  defaultSetting['theme.id'] = 'happy_new_year'
}

export default defaultSetting
