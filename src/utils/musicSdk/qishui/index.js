import songList from './songList'
import leaderboard from './leaderboard'
import musicSearch from './search'

// 汽水音乐：歌单打开 + 排行榜 + 搜索（均无需登录/签名）。
// 歌曲播放/歌词/封面仍走「其他源匹配」链路（见 core/music/index.ts 对 'qs' 的分发）
// —— 汽水只给元数据与试听片段，不提供明文播放地址，所以「选汽水播放」实际是
// 「用汽水的元信息去匹配其它平台取链」。
const qishui = {
  songList,
  leaderboard,
  musicSearch,
}

export default qishui
