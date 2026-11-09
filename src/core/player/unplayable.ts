/**
 * 「这首歌当前播不出来」的会话级标记（2026-11-09 用户需求）。
 *
 * 场景：某首歌在所有平台/所有音质下都拿不到可播放的地址（版权下架、源站 404、
 * 加密格式解不开…）。失败链走完后会自动跳下一首，但如果歌单里没有任何痕迹，
 * 用户下次点它还是同样的循环 —— 所以失败终态时给歌曲打个标记，列表里把它画灰，
 * 一眼能看出「这首放不了」。
 *
 * 只存内存：这是一次运行期的播放能力状态，不是歌曲本身的属性。
 * 重启 App 会重新尝试（网络恢复后可能就好了），因此不落盘。
 * 手动切到别的版本（换源成功）或这首歌成功出声时会清掉标记。
 */

const unplayableIds = new Set<string>()
const listeners = new Set<() => void>()

const emit = () => {
  for (const fn of listeners) {
    try {
      fn()
    } catch {
      // 单个订阅者异常不能影响其它行刷新
    }
  }
}

export const markUnplayable = (id: string | null | undefined) => {
  if (!id || unplayableIds.has(id)) return
  unplayableIds.add(id)
  emit()
}

export const clearUnplayable = (id: string | null | undefined) => {
  if (!id || !unplayableIds.has(id)) return
  unplayableIds.delete(id)
  emit()
}

export const isUnplayable = (id: string | null | undefined): boolean =>
  !!id && unplayableIds.has(id)

export const subscribeUnplayable = (fn: () => void) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export const resetUnplayable = () => {
  if (!unplayableIds.size) return
  unplayableIds.clear()
  emit()
}
