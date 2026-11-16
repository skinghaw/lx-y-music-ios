import { NativeModules } from 'react-native'
import { readDir, unlink, existsFile, temporaryDirectoryPath } from '@/utils/fs'

const { CacheModule } = NativeModules

// CacheModule 在 iOS/Android 均有原生实现（iOS 遍历 Caches/Tmp 目录，见 AppDelegate.mm）。
// 之前误用 isIOS 判断导致 iOS 上 getAppCacheSize 返回 0、clearAppCache 空操作，
// 而 iOS 原生端其实已实现。这里只按「原生模块是否存在」兜底降级。
export const getAppCacheSize = async(): Promise<number> => {
  if (!CacheModule) return 0
  return CacheModule.getAppCacheSize().then((size: number) => Math.trunc(size))
}
export const clearAppCache = !CacheModule
  ? async(): Promise<void> => Promise.resolve()
  : (CacheModule.clearAppCache as () => Promise<void>)

/**
 * 歌曲（音频流）缓存：只统计/清理播放引擎落盘的音频数据。
 *
 * 与 getAppCacheSize/clearAppCache 的区别（2026-11-11 用户需求）：
 * 那两项统计的是「除音频以外的应用缓存」（代码里一直跳过音频目录，避免误删正在播放的流）；
 * 这两个只针对音频目录，清完**不影响**播放地址缓存、换源匹配表、歌词缓存这些提速数据。
 */
export const getAudioCacheSize = !CacheModule?.getAudioCacheSize
  ? async(): Promise<number> => Promise.resolve(0)
  : async(): Promise<number> => CacheModule.getAudioCacheSize().then((size: number) => Math.trunc(size))

export const clearAudioCache = !CacheModule?.clearAudioCache
  ? async(): Promise<void> => Promise.resolve()
  : (CacheModule.clearAudioCache as () => Promise<void>)

/**
 * 按「歌曲缓存上限」对音频目录做 LRU 清理（2026-11-16 用户需求）。
 *
 * 与 `enforceCacheLimit` 互补：那个统计 Caches + Tmp 但**跳过**音频目录，
 * 这个只清音频目录。limitBytes <= 0 表示不限制，返回实际释放的字节数。
 * 原生侧会跳过最近 10 分钟修改过的文件（可能正在写/正在播）。
 */
export const enforceAudioCacheLimit = !CacheModule?.enforceAudioCacheLimit
  ? async(_limitBytes: number): Promise<number> => Promise.resolve(0)
  : (CacheModule.enforceAudioCacheLimit as (limitBytes: number) => Promise<number>)

// 云盘播放缓存目录（位于 Caches，可被系统回收，不参与 iCloud 备份）。
// 与 getWebDAVPrivateDirectory（Documents，用户手动下载）区分开。
const cloudCacheDirs = [
  `${temporaryDirectoryPath}/WebDAV/music`,
  `${temporaryDirectoryPath}/WebDAV/covers`,
]

// 递归统计目录大小（字节）
const getDirSizeRecursively = async(dir: string): Promise<number> => {
  if (!(await existsFile(dir))) return 0
  let total = 0
  try {
    const list = await readDir(dir)
    for (const item of list) {
      if (item.isDirectory) total += await getDirSizeRecursively(item.path)
      else total += item.size
    }
  } catch {}
  return total
}

// 递归清理目录内容（保留目录本身）
const clearDirRecursively = async(dir: string) => {
  if (!(await existsFile(dir))) return
  try {
    const list = await readDir(dir)
    for (const item of list) {
      await unlink(item.path).catch(() => {})
    }
  } catch {}
}

// 统计云盘播放缓存（WebDAV 的流式播放预下载缓存）
export const getCloudCacheSize = async(): Promise<number> => {
  let total = 0
  for (const dir of cloudCacheDirs) {
    total += await getDirSizeRecursively(dir)
  }
  return total
}

// 清理云盘播放缓存
export const clearCloudCache = async() => {
  for (const dir of cloudCacheDirs) {
    await clearDirRecursively(dir)
  }
}

interface CloudCacheFile {
  path: string
  size: number
  lastModified: number
}

// 递归收集云盘缓存文件（含 lastModified，用于 LRU 清理）
const collectCloudCacheFiles = async(dir: string, files: CloudCacheFile[] = []): Promise<CloudCacheFile[]> => {
  if (!(await existsFile(dir))) return files
  try {
    const list = await readDir(dir)
    for (const item of list) {
      if (item.isDirectory) {
        await collectCloudCacheFiles(item.path, files)
      } else {
        files.push({ path: item.path, size: item.size, lastModified: item.lastModified })
      }
    }
  } catch {}
  return files
}

// 按缓存大小上限对全部应用缓存做 LRU 清理（与 getAppCacheSize/clearAppCache 一致，
// 排除 TrackPlayer 原生缓存目录）。iOS 上 RNTP 的 maxCacheSize 不生效，所以这里
// 在原生侧对 Caches + Tmp 按最后修改时间最旧优先删除，直到总大小 <= limitBytes。
// 这是「资源缓存管理」里设定的上限真正生效的兜底——单纯清理云盘 WebDAV 子目录
// 无法让 getAppCacheSize 显示的总数收敛到上限内。
// limitBytes <= 0 表示不限制，返回实际释放的字节数。
export const enforceCacheLimit = !CacheModule
  ? async(_limitBytes: number): Promise<number> => Promise.resolve(0)
  : (CacheModule.enforceCacheLimit as (limitBytes: number) => Promise<number>)

// 按缓存大小上限清理云盘缓存（LRU：删除最旧的文件，直到总大小 <= limitBytes）。
// limitBytes 为字节数，<= 0 表示不限制。
export const enforceCloudCacheLimit = async(limitBytes: number) => {
  if (limitBytes <= 0) return
  const files: CloudCacheFile[] = []
  for (const dir of cloudCacheDirs) {
    await collectCloudCacheFiles(dir, files)
  }
  let total = files.reduce((sum, f) => sum + f.size, 0)
  if (total <= limitBytes) return
  // 最旧在前，优先删除最久未使用的缓存
  files.sort((a, b) => a.lastModified - b.lastModified)
  for (const file of files) {
    if (total <= limitBytes) break
    await unlink(file.path).catch(() => {})
    total -= file.size
  }
}
