import { isActive } from '@/utils/tools'
import { useEffect, useState } from 'react'
import state, { type InitState } from './state'

export const usePlayerMusicInfo = () => {
  const [value, update] = useState(state.musicInfo)

  useEffect(() => {
    global.state_event.on('playerMusicInfoChanged', update)
    return () => {
      global.state_event.off('playerMusicInfoChanged', update)
    }
  }, [])

  return value
}

export const usePlayMusicInfo = () => {
  const [value, update] = useState(state.playMusicInfo)

  useEffect(() => {
    global.state_event.on('playMusicInfoChanged', update)
    return () => {
      global.state_event.off('playMusicInfoChanged', update)
    }
  }, [])

  return value
}

export const usePlayInfo = () => {
  const [value, update] = useState(state.playInfo)

  useEffect(() => {
    global.state_event.on('playInfoChanged', update)
    return () => {
      global.state_event.off('playInfoChanged', update)
    }
  }, [])

  return value
}

export const useStatusText = () => {
  const [value, update] = useState(state.statusText)

  useEffect(() => {
    global.state_event.on('playStateTextChanged', update)
    return () => {
      global.state_event.off('playStateTextChanged', update)
    }
  }, [])

  return value
}

export const useIsPlay = () => {
  const [value, update] = useState(state.isPlay)

  useEffect(() => {
    global.state_event.on('playStateChanged', update)
    return () => {
      global.state_event.off('playStateChanged', update)
    }
  }, [])

  return value
}

/**
 * 当前实际播放音质（取链返回的真实档位；null = 还没取到，例如本地文件）。
 * 播放页音质徽标用它显示「这首歌现在到底以什么音质在播」。
 * 同时返回 musicId：调用方要按歌比对，否则切歌瞬间会显示上一首的档位。
 */
export const useStreamQuality = () => {
  const [value, update] = useState({ quality: state.quality, musicId: state.qualityMusicId })

  useEffect(() => {
    const handleUpdate = (quality: typeof state.quality, musicId: typeof state.qualityMusicId) => {
      update({ quality, musicId })
    }
    global.state_event.on('playQualityChanged', handleUpdate)
    return () => {
      global.state_event.off('playQualityChanged', handleUpdate)
    }
  }, [])

  return value
}

export const useTempPlayList = () => {
  const [value, update] = useState(state.tempPlayList)

  useEffect(() => {
    global.state_event.on('playTempPlayListChanged', update)
    return () => {
      global.state_event.off('playTempPlayListChanged', update)
    }
  }, [])

  return value
}

export const useProgress = (autoUpdate = true) => {
  const [value, update] = useState(state.progress)

  useEffect(() => {
    if (!autoUpdate) return
    const handleUpdate = (progress: InitState['progress']) => {
      if (isActive()) update(progress)
    }
    update(state.progress)
    global.state_event.on('playProgressChanged', handleUpdate)
    return () => {
      global.state_event.off('playProgressChanged', handleUpdate)
    }
  }, [autoUpdate])

  return value
}
