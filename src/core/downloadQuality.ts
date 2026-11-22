/**
 * 「点下载 → 先选音质」弹窗的显示入口。
 *
 * 由 `core/download.ts` 的 `downloadMusic()` 在 `download.askQuality` 为 true 时调用。
 * 用 RNN overlay 呈现（与 Toast 同一套机制），原因同 `downloadProgress.ts`：
 * 调用点分布在播放页、歌单页、列表菜单，这些页面可能是原生 push 页，
 * RN 自己的 Modal 只在宿主视图位于 window 上时才呈现（见 Home/index.tsx 里的注释）。
 *
 * 同一时刻只允许一个实例：用户连点两次不会叠出两个弹窗。
 */

import { Navigation } from 'react-native-navigation'
import { DOWNLOAD_QUALITY_MODAL } from '@/navigation/screenNames'

let currentId: string | null = null

export const showDownloadQualityModal = (musicInfo: LX.Music.MusicInfo) => {
  if (currentId) return // 已在显示，忽略重复触发

  void Navigation.showOverlay({
    component: {
      name: DOWNLOAD_QUALITY_MODAL,
      passProps: { musicInfo },
      options: {
        layout: {
          componentBackgroundColor: 'transparent',
        },
        overlay: {
          // 弹窗自带半透明遮罩，外部触摸交给遮罩处理（点遮罩关闭）
          interceptTouchOutside: true,
        },
      },
    },
  }).then((componentId: string) => {
    currentId = componentId
  }).catch(() => {
    currentId = null
  })
}

export const dismissDownloadQualityModal = (componentId?: string) => {
  const id = componentId ?? currentId
  // 同一时刻只允许一个实例，无论传进来的 id 是否等于记录的 id，都要清掉标记，
  // 否则一次 id 错位就会让后续所有「点下载」都因为 currentId 非空而被忽略。
  currentId = null
  if (!id) return
  void Navigation.dismissOverlay(id).catch(() => {})
}

/** 供测试/异常兜底：强制清掉「正在显示」标记（不 dismiss 界面） */
export const resetDownloadQualityModalState = () => {
  currentId = null
}
