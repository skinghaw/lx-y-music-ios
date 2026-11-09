/**
 * 版本关键词表 —— 移植自 lx-music-desktop 的
 * `src/renderer/utils/musicSdk/versionChars.ts`（同一份清单）。
 *
 * 用途：跨平台换源匹配时，**伴奏 / Live / 翻唱 / DJ / 变速 / 纯音乐** 这些「同名不同版本」
 * 必须被视为不同的歌。旧实现只看「歌名包含歌手包含」，于是「晴天」很容易被匹配到
 * 「晴天 (Live)」「晴天-伴奏」「晴天 (DJ版)」—— 用户听到的就是「没停但在乱播」。
 */
export const versionChars = [
  // 伴奏 / 无人声
  'instrumental',
  'inst',
  'karaoke',
  'backing track',
  'minus one',
  'minus vocal',
  'no vocal',
  'off vocal',
  'vocal removed',
  '伴奏',
  '伴唱',
  '卡拉ok',
  '纯音乐',
  '无人声',
  '去人声',
  '消音',
  'オフボーカル',
  'インスト',
  '반주',
  '노래방',

  // 现场
  'live',
  'concert',
  'tour',
  'festival',
  'stage',
  'session',
  '现场',
  '演唱会',
  '巡演',
  '音乐会',
  'ライブ',
  '공연',
  '라이브',

  // 翻唱
  'cover',
  'tribute',
  'rendition',
  'remake',
  '翻唱',
  '致敬',
  '改编',
  'カバー',
  '커버',

  // 混音
  'remix',
  'mix',
  'club',
  'dance',
  'extended',
  'house',
  'edm',
  'dj',
  'dub',
  'trap',
  '混音',
  '重混',
  '电音',
  'リミックス',
  '리믹스',

  // 原声 / 不插电
  'acoustic',
  'unplugged',
  'stripped',
  '原声',
  '不插电',
  'アコースティック',
  '어쿠스틱',

  // Demo
  'demo',
  '小样',
  '试听',
  'デモ',
  '데모',

  // 速度变化
  'slowed',
  'slowed reverb',
  'sped up',
  'speed up',
  'nightcore',
  '慢速',
  '加速',
  '变速',
  'ナイトコア',

  // 特殊乐器版
  'piano',
  'guitar',
  'orchestra',
  'symphony',
  'violin',
  '钢琴',
  '吉他',
  '管弦乐',
  '小提琴',
  'ピアノ',
  'ギター',
  '피아노',
  '기타',
]
