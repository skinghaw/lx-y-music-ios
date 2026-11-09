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
  onlineList: read('src/components/OnlineList/List.tsx'),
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

console.log('\n=== D. 刷新必须「能结束、能落盘、不依赖搜索」 ===')

const refresh = files.refresh

check(
  'D1 单次搜索有硬上界',
  refresh.includes('SEARCH_TIMEOUT') && /withTimeout\(/.test(refresh),
  '搜索没有超时：任一平台接口挂住，整批刷新永远不结束（用户实测「刷新后毫无反应、也没有任何提示」）',
)

check(
  'D2 分批落盘，不攒到最后',
  /FLUSH_SIZE/.test(refresh) && /if \(buffer\.length >= FLUSH_SIZE\) await flush\(\)/.test(refresh),
  '更新只在最后写一次：中途卡住就一首都不会写盘',
)

check(
  'D3 搜索没命中时按歌曲自身 id 查音质',
  /if \(!handled\)/.test(refresh) && /fetchQualityTypes\(item\)/.test(refresh),
  '缺少「不依赖搜索」的兜底：名字对不上的导入歌曲永远补不到音质',
)

check(
  'D4 有进度反馈',
  files.newListUI.includes('list_refresh_info_progress'),
  '刷新过程没有任何进度提示，几十首歌会被当成卡死',
)

console.log('\n=== E. 横屏两处只在横屏出问题的地方 ===')

const controlBtn = read('src/screens/PlayDetail/Horizontal/Player/ControlBtn.tsx')

check(
  'E1 徽标列在按钮组「左侧」（right 要加上按钮组宽度）',
  /groupLeft \+ groupWidth \+ gapToButtons|groupLeft \+ groupWidth \+ BADGE_GAP/.test(controlBtn),
  'ControlBtn 的 right 计算少了 groupWidth：算出来落在按钮组右侧（横屏里徽标不在左边）',
)

check(
  'E2 横屏定位按「头高 + 行号×行高」算偏移',
  files.list.includes('scrollToRowIndex') &&
    /headerHeight \+ rowIndex \* ITEM_HEIGHT/.test(files.list),
  '定位仍走 scrollToIndex：getItemLayout 的 offset 不含 ListHeader 高度，横屏头更高所以偏得更多',
)

/** 截取 getItemLayout 的函数体（只看它，别误伤把「歌曲下标 → 行号」换算的那几处） */
const pickGetItemLayout = (source) => {
  const start = source.indexOf('getItemLayout')
  if (start < 0) return ''
  return source.slice(start, start + 400)
}

check(
  'E3 getItemLayout 不再二次除以列数',
  !/Math\.floor\(index \/ numColumns\)/.test(pickGetItemLayout(files.list)) &&
    !/Math\.floor\(index \/ numColumns\)/.test(pickGetItemLayout(files.onlineList)),
  'FlatList 传进来的 index 已经是行号（多列时 data 被折成行），再除一次 → 双列定位落在目标的一半位置',
)

console.log('')
if (failed.length) {
  console.error(`FAIL  ${failed.length} 项断言未通过：${failed.join('、')}`)
  process.exit(1)
}
console.log('PASS  歌单定位 / 音质刷新 / 播放行高亮契约通过')
