import '@/utils/errorHandle'
import { init as initLog } from '@/utils/log'
import * as React from 'react'
import { bootLog, getBootLog } from '@/utils/bootLog'
import '@/config/globalData'
import { getFontSize } from '@/utils/data'
import { withTimeout } from '@/utils/withTimeout'
import { exitApp } from './utils/nativeModules/utils'
import { windowSizeTools } from './utils/windowSizeTools'
import { listenLaunchEvent } from './navigation/regLaunchedEvent'
import { tipDialog } from './utils/tools'

// --- START: CONSOLE LOG PATCH (v2) ---
const originalCreateElement = React.createElement
const createElementWithUndefinedCheck = function(type: any, ...args: any[]) {
  if (type == null) {
    console.error('###UNDEFINED_ELEMENT###', args[0], new Error().stack)
  }
  return originalCreateElement.apply(React, [type, ...args] as any)
}
const reactRuntime = React as { createElement: (type: any, ...args: any[]) => any }
reactRuntime.createElement = createElementWithUndefinedCheck

if (__DEV__) {
  const originalLog = console.log
  const originalWarn = console.warn
  const originalError = console.error

  const PREFIX = '###RN_DEBUG_START###'
  const SUFFIX = '###RN_DEBUG_END###'

  /**
   * @param {'log' | 'warn' | 'error'} type
   * @param {any[]} args
   */
  const remoteLog = (type: 'log' | 'warn' | 'error', ...args: unknown[]) => {
    try {
      const payload = {
        type,
        payload: args,
      }

      originalLog(`${PREFIX}${JSON.stringify(payload)}${SUFFIX}`)
    } catch (e) {
      originalLog('Logger Patch Error:', e)
      if (type === 'warn') {
        originalWarn.apply(console, args)
      } else if (type === 'error') {
        originalError.apply(console, args)
      } else {
        originalLog.apply(console, args)
      }
    }
  }

  // Override global console object
  console.log = (...args) => { remoteLog('log', ...args) }
  console.warn = (...args) => { remoteLog('warn', ...args) }
  console.error = (...args) => { remoteLog('error', ...args) }
}

// —— 全局 JS 错误兜底（Release 也要装）——
// 背景（2026-11-11 用户实测）：某些歌曲「匹配超时」后会出现闪退，之后那个歌单的
// 歌曲全部卡在缓冲中、连封面都不再加载。前者是 Release 下 RN 把 fatal JS 错误
// 直接交给 RCTFatal（进程被杀），后者是「封面暂停」这类一次性全局标志没被复位。
// 我们的失败点集中在取链 / 换源这类**可重试**的异步链上，闪退一次代价极高，
// 所以这里：① 记录错误（便于用户导出日志定位）；② 复位几个一次性全局标志，
// 让界面还能继续用；③ **永远不把 fatal 交回 RN 默认处理**。
//
// 为什么 ③ 必须是这样（2026-11-12 用户反馈「缓冲中自动策略切平台时闪退」）：
// 旧实现在同一会话第 4 次 fatal 时调用 defaultHandler —— 那一步就是 RCTFatal，
// 进程会被系统杀掉。而失败链的入口（看门狗 BackgroundTimer 回调、引擎事件回调）
// 恰好都跑在「没有 Promise 接住异常」的位置，同一条坏歌反复触发就会稳定攒到第 4 次，
// 表现就是「切平台切到某几首 → 直接闪退，连画灰/下一首都没走到」。
// 现在改为：无论多少次都只记录 + 复位，异常本身由 controller 的 advanceFailover
// 收口（链出错也一定进入终态兜底）；比闪退更重要的是让用户还能继续听下一首。
let fatalJsErrorCount = 0
;(() => {
  const globalWithErrorUtils = global as typeof global & {
    ErrorUtils?: {
      getGlobalHandler?: () => (error: Error, isFatal: boolean) => void
      setGlobalHandler: (handler: (error: Error, isFatal: boolean) => void) => void
    }
  }
  const errorUtils = globalWithErrorUtils.ErrorUtils
  if (!errorUtils?.setGlobalHandler) return
  errorUtils.setGlobalHandler((error, isFatal) => {
    console.error('###FATAL_DIAGNOSTIC###', isFatal, fatalJsErrorCount + 1, error?.stack ?? error?.message ?? error)
    if (!isFatal) return
    fatalJsErrorCount++
    // 复位「一次性全局标志」：不清掉的话界面会永久停在
    // 「封面不加载 / 引擎事件被丢弃」的坏状态里，重启 App 才能恢复。
    // 这里只用 global 上的入口，不 import 业务模块 —— 入口文件不能在这个阶段
    // 把播放/取链那一大坨模块拉进来（会拖慢启动，也容易形成循环依赖）。
    try {
      global.lx.gettingUrlId = ''
      const resetCoverPause = (global.lx as any).resetCoverLoadPause as undefined | (() => void)
      resetCoverPause?.()
    } catch (resetErr) {
      console.warn('###FATAL_DIAGNOSTIC### reset transient state failed', resetErr)
    }
  })
})()
// --- END: CONSOLE LOG PATCH (v2) ---

console.log('starting app...')
listenLaunchEvent()

void Promise.all([
  withTimeout(getFontSize(), 'Font size', 1),
  withTimeout<{ width: number, height: number } | undefined>(
    windowSizeTools.init(),
    'Window size',
    undefined,
  ),
])
  .then(async([fontSize]) => {
    global.lx.fontSize = fontSize
    bootLog('Font size setting loaded.')

    let isInited = false
    let handlePushedHomeScreen: () => void | Promise<void>

    const tryGetBootLog = () => {
      try {
        return getBootLog()
      } catch (err) {
        return 'Get boot log failed.'
      }
    }

    const handleInit = async() => {
      if (isInited) return
      void initLog()
      const { default: init } = await import('@/core/init')
      try {
        handlePushedHomeScreen = await init()
      } catch (err: any) {
        void tipDialog({
          title: '初始化失败 (Init Failed)',
          message: `Boot Log:\n${tryGetBootLog()}\n\n${(err.stack ?? err.message) as string}`,
          btnText: 'Exit',
          bgClose: false,
        }).then(() => {
          exitApp()
        })
        return
      }
      isInited ||= true
    }
    const { init: initNavigation, navigations } = await import('@/navigation')

    initNavigation(async() => {
      await handleInit()
      if (!isInited) return

      await navigations
        .pushHomeScreen()
        .then(() => {
          void handlePushedHomeScreen()
        })
        .catch((err: any) => {
          void tipDialog({
            title: 'Error',
            message: ((err.stack ?? err.message) as string).slice(0, 1600),
            btnText: 'Exit',
            bgClose: false,
          }).then(() => {
            exitApp()
          })
        })
    })
  })
  .catch((err) => {
    void tipDialog({
      title: '初始化失败 (Init Failed)',
      message: `Boot Log:\n\n${(err.stack ?? err.message) as string}`,
      btnText: 'Exit',
      bgClose: false,
    }).then(() => {
      exitApp()
    })
  })
