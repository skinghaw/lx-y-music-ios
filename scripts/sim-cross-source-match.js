/**
 * sim-cross-source-match.js
 *
 * 「跨平台换源必须匹配到同一首歌」的结构契约。
 *
 * 背景（用户实测）：换了源之后「没停但在乱播」——播的是另一首歌。
 * 根因是移动端旧实现比 lx-music-desktop 少了两道闸门：
 *   ① 没有 versionChars 版本词校验 → 「晴天」会命中「晴天 (Live)」「晴天-伴奏」
 *      「晴天 (DJ版)」；
 *   ② 末两级兜底是「歌名包含（不看歌手）」+「直接返回第一个搜索结果」——
 *      名字沾一点边就当成同一首。
 * 现在逐行移植桌面版算法：时长门 + 三级判定 + 匹配强度排序，宁可不返回也不乱返回。
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

const sdk = read('src/utils/musicSdk/index.js')
const versionChars = read('src/utils/musicSdk/versionChars.ts')
const body = (() => {
  const start = sdk.indexOf('export const findMusic')
  return start < 0 ? '' : sdk.slice(start)
})()

const failed = []
const check = (name, ok, detail) => {
  if (ok) console.log(`  PASS  ${name}`)
  else {
    console.log(`  FAIL  ${name}：${detail}`)
    failed.push(name)
  }
}

console.log('\n=== 换源匹配（对齐 lx-music-desktop） ===')

check(
  'A1 引入版本词表 versionChars',
  /from '\.\/versionChars'/.test(sdk) && versionChars.includes('伴奏') && versionChars.includes('live'),
  '缺少 versionChars：伴奏/Live/翻唱/DJ 版会被当成同一首歌',
)

check(
  'A2 版本词「同有同无」校验',
  /isEqualsVersionMusicNameChar/.test(body) && /name\.includes\(char\) !== fMusicName\.includes\(char\)/.test(body),
  '缺少版本词一致性判断：目标没有 Live，候选带 live 仍会通过',
)

check(
  'A3 时长门（±5s，任一侧未知放行）',
  /isEqualsInterval/.test(body) && /Math\.abs\(\(fInterval \|\| intv\) - \(intv \|\| fInterval\)\) <= 5/.test(body),
  '缺少时长校验：同名不同曲（翻唱/纯音乐）会被当成同一首',
)

check(
  'A4 不再「歌名包含（不看歌手）」兜底',
  !/优先级5：歌名包含（不考虑歌手专辑）/.test(body),
  '仍有「歌名包含且不看歌手」的兜底：名字沾边就算同一首',
)

check(
  'A5 不再「直接返回第一个搜索结果」',
  !/第一个结果作为近似值/.test(body),
  '仍会拿搜索结果第一条凑数：这就是「没停但在乱播」的直接来源',
)

check(
  'A6 每个平台只挑一首，挑不出就是 null',
  /return null/.test(body) && /\.filter\(s => s\)/.test(body),
  '没有「挑不出就不返回」的分支：会退化成随便给一首',
)

check(
  'A7 三级判定顺序与桌面版一致',
  body.indexOf('item.fMusicName == fMusicName && isIncludesSinger(item.fSinger)') > 0 &&
    body.indexOf('item.fSinger == fSinger && isIncludesName(item.fMusicName)') > 0 &&
    body.indexOf('isEqualsAlbum(item.fAlbumName) && isIncludesSinger(item.fSinger) && isIncludesName(item.fMusicName)') > 0,
  '三级判定（歌名精确 / 歌手精确 / 专辑+歌手+歌名）顺序或条件被改动',
)

check(
  'A8 结果按匹配强度排序（强匹配在前）',
  /sortMusic\(result, item => item\.fSinger == fSinger && item\.fMusicName == fMusicName && item\.interval == interval\)/.test(body),
  '结果没有按匹配强度排序：上层可能先试到较弱的候选',
)

console.log('')
if (failed.length) {
  console.error(`FAIL  ${failed.length} 项断言未通过：${failed.join('、')}`)
  process.exit(1)
}
console.log('PASS  跨平台换源匹配契约通过（版本词 / 时长 / 三级判定 / 不乱兜底）')
