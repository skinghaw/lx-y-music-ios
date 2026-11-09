/**
 * sim-playlist-jump-and-quality.js
 *
 * 两条「打了很多轮才对上」的行为，用结构契约钉住，避免以后再退化：
 *
 * 一、点开「正在播放的那首所在的歌单」要自动定位到那首
 *     - 之所以要单独一条事件：`setActiveList` 在 id 未变时直接 return，不广播
 *       `mylistToggled` —— 用户点的往往就是当前这张表，所以旧实现连点很多次都没反应。
 *     - 定位必须等数据真进了列表（列表为空时 scrollToIndex 会被吞掉）。
 *
 * 二、「刷新歌曲信息」必须能补出 QQ 音乐的音质档位
 *     - QQ 的**搜索接口不返回**音质信息，只有 `CgiGetTrackInfo` 明细接口才有；
 *       只按搜索结果合并，等于永远补不到 → 列表里永远没有音质标。
 *     - 歌单索引缓存带版本号：字段映射修正后旧缓存必须失效，否则用户看到的还是旧数据。
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

const files = {
  stateEvent: read('src/event/stateEvent.ts'),
  newListUI: read('src/screens/Home/Views/Mylist/NewListUI.tsx'),
  list: read('src/screens/Home/Views/Mylist/MusicList/List.tsx'),
  refresh: read('src/core/music/refreshMusicInfo.ts'),
  qualityDetail: read('src/core/music/qualityDetail.ts'),
  playlistIndex: read('src/utils/data/playlistIndex.ts'),
  listItem: read('src/screens/Home/Views/Mylist/MusicList/ListItem.tsx'),
  txUser: read('src/utils/musicSdk/tx/user.ts'),
}

const failed = []
const check = (name, condition, detail) => {
  if (condition) console.log(`  PASS  ${name}`)
  else {
    console.log(`  FAIL  ${name}：${detail}`)
    failed.push(name)
  }
}

console.log('\n=== A. 点歌单 → 定位到正在播放那首 ===')

check(
  'A1 事件与列表切换解耦',
  files.stateEvent.includes('mylistJumpToPlaying'),
  'stateEvent 缺少 mylistJumpToPlaying：只能复用 mylistToggled，而 setActiveList 同 id 时不会发事件',
)

check(
  'A2 点歌单一定会发定位请求',
  /handleItemPress[\s\S]{0,900}mylistJumpToPlaying/.test(files.newListUI),
  'NewListUI 的 handleItemPress 没有发 mylistJumpToPlaying：点「当前已选中的歌单」时不会有任何反应',
)

check(
  'A3 定位请求有订阅与退订',
  files.list.includes("on('mylistJumpToPlaying'") && files.list.includes("off('mylistJumpToPlaying'"),
  'List.tsx 没有订阅/退订 mylistJumpToPlaying',
)

check(
  'A4 数据未就绪时不定位（留待载入后重试）',
  /const jumpToPlaying[\s\S]{0,600}listDataRef\.current\.length/.test(files.list) &&
    files.list.includes('tryPendingJump'),
  'jumpToPlaying 没有「列表为空就先不定位」的保护：scrollToIndex 会被吞掉，表现就是点了没反应',
)

console.log('\n=== B. 刷新歌曲信息 → 补出音质档位 ===')

check(
  'B1 走平台音质明细接口',
  files.refresh.includes('fetchQualityTypes') && files.qualityDetail.includes('txBatchQuality'),
  'refreshMusicInfo 没有调用平台音质明细：QQ 搜索结果不带 _qualitys，永远补不到音质标',
)

check(
  'B2 明细接口覆盖 tx / kg / wy',
  ['txBatchQuality', 'kgBatchQuality', 'wyQuality'].every((k) => files.qualityDetail.includes(k)),
  '音质明细只覆盖了部分平台',
)

check(
  'B3 音质只补不覆盖',
  /if \(target\._qualitys\[key\]\) continue/.test(files.qualityDetail),
  'mergeQualityTypes 会覆盖已有档位：用户已知的档位可能被改小',
)

check(
  'B4 歌单索引缓存带版本（字段映射修正后能失效）',
  files.playlistIndex.includes('INDEX_CACHE_VERSION') &&
    /version \?\? 1\) !== INDEX_CACHE_VERSION/.test(files.playlistIndex),
  '索引缓存没有版本校验：修好字段映射后用户仍会看到旧的空名称歌单',
)

check(
  'B5 QQ 收藏歌单字段有兜底',
  files.txUser.includes('dissname') && files.txUser.includes('disstid'),
  'getFavPlaylists 字段映射仍只认少数字段：收藏歌单会显示为空白卡片',
)

console.log('\n=== C. 播放行高亮只有一种视觉 ===')

check(
  'C1 播放行用淡主题色底（不是 0.9 不透明的主色）',
  /active \? theme\['c-primary-background-hover'\]/.test(files.listItem) &&
    !/active \? theme\['c-primary-alpha-100'\]/.test(files.listItem),
  'ListItem 的播放态底色仍用 c-primary-alpha-100（0.9 不透明）：整行像刷了绿漆',
)

check(
  'C2 封面上不再叠小徽标',
  !files.listItem.includes('playingBadge'),
  '封面上仍叠着 playingBadge 小圆标（用户评价「小图标不好看」）',
)

console.log('')
if (failed.length) {
  console.error(`FAIL  ${failed.length} 项断言未通过：${failed.join('、')}`)
  process.exit(1)
}
console.log('PASS  歌单定位 / 音质刷新 / 播放行高亮契约通过')
