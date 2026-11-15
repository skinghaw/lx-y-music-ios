import music from '@/utils/musicSdk'

export declare interface ListInfo {
  list: LX.Music.MusicInfoOnline[]
  total: number
  page: number
  maxPage: number
  limit: number
  key: string | null
}

interface ListInfos extends Partial<Record<LX.OnlineSource, ListInfo>> {
  all: ListInfo
}

export type Source = LX.OnlineSource | 'all'

export interface InitState {
  searchText: string
  source: Source
  sources: Source[]
  listInfos: ListInfos
  maxPages: Partial<Record<LX.OnlineSource, number>>
}

const state: InitState = {
  searchText: '',
  source: 'wy',
  sources: [],
  listInfos: {
    all: {
      page: 1,
      maxPage: 0,
      limit: 30,
      total: 0,
      list: [],
      key: null,
    },
  },
  maxPages: {},
}

for (const source of music.sources) {
  if (!music[source.id as LX.OnlineSource]?.musicSearch) continue
  state.sources.push(source.id as LX.OnlineSource)
  state.listInfos[source.id as LX.OnlineSource] = {
    page: 1,
    maxPage: 0,
    limit: 30,
    total: 0,
    list: [],
    key: '',
  }
  state.maxPages[source.id as LX.OnlineSource] = 0
}

// 汽水（qs）刻意不在 `music.sources` 里 —— 2026-10-16 用户要求下线它的**平台入口**
// （推荐页平台按钮、榜单页胶囊、歌单页平台等），只保留「导入歌单」能力。
// 但 2026-11-15 用户又要求「搜索里能选汽水、播放时平台也能选汽水」：
// 所以这里单独把它补进**搜索**页的源列表，其它入口仍然不出现 —— 这样既满足新需求，
// 又不会把当初主动关掉的入口一股脑放回来。
const EXTRA_SEARCH_SOURCES: LX.OnlineSource[] = ['qs']
for (const id of EXTRA_SEARCH_SOURCES) {
  if (state.sources.includes(id)) continue
  if (!music[id]?.musicSearch) continue
  state.sources.push(id)
  state.listInfos[id] = {
    page: 1,
    maxPage: 0,
    limit: 30,
    total: 0,
    list: [],
    key: '',
  }
  state.maxPages[id] = 0
}
state.sources.push('all')

export default state
