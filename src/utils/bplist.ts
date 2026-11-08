/**
 * 极简二进制 plist（bplist00）解析器 —— 只为读 KMusic 备份里的 userDefaultsPlist。
 *
 * 背景：KMusic 导出的 `KMusic-Backup.json` 里，`userDefaultsPlist` 是
 * `base64(NSUserDefaults 的二进制 plist 快照)`。听歌统计（kmusic_play_stats_v1）、
 * 最近播放（kmusic_recent_played）都在里面。RN 侧没有任何可用的 plist 解析库，
 * 之前导入只读了 favoritesSnapshot，所以「听歌数据进不来」。
 *
 * 这里只实现 bplist 规范里实际会出现的类型：
 *   null / bool / int / real / date / data / ASCII string / UTF-16 string / array / set / dict / UID
 * 不支持的是引用环（plist 本身不允许）与 keyed archive 的 $objects 语义，
 * 后者我们也用不到 —— 只需要把字典取出来。
 */

export type PlistValue =
  | string
  | number
  | boolean
  | Date
  | Uint8Array
  | PlistValue[]
  | { [key: string]: PlistValue }
  | null

const TRAILER_SIZE = 32
const EPOCH_2001 = 978307200000 // 2001-01-01T00:00:00Z 的毫秒时间戳

class Reader {
  bytes: Uint8Array
  view: DataView
  offsetSize = 0
  refSize = 0
  objectCount = 0
  topObject = 0
  offsetTable: number[] = []
  cache = new Map<number, PlistValue>()

  constructor(bytes: Uint8Array) {
    this.bytes = bytes
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    this.readTrailer()
  }

  private uint(offset: number, size: number): number {
    let value = 0
    for (let i = 0; i < size; i++) value = value * 256 + this.bytes[offset + i]
    return value
  }

  private readTrailer() {
    const base = this.bytes.length - TRAILER_SIZE
    if (base < 8) throw new Error('bplist 太短')
    this.offsetSize = this.bytes[base + 6]
    this.refSize = this.bytes[base + 7]
    this.objectCount = this.uint(base + 8, 8)
    this.topObject = this.uint(base + 16, 8)
    const tableOffset = this.uint(base + 24, 8)
    if (!this.offsetSize || !this.objectCount) throw new Error('bplist 头部无效')
    if (tableOffset + this.objectCount * this.offsetSize > this.bytes.length) {
      throw new Error('bplist 偏移表越界')
    }
    this.offsetTable = new Array(this.objectCount)
    for (let i = 0; i < this.objectCount; i++) {
      this.offsetTable[i] = this.uint(tableOffset + i * this.offsetSize, this.offsetSize)
    }
  }

  /** info 位为 0xF 时，真实长度紧随其后，由一个整数对象表示 */
  private readLength(offset: number, info: number): { length: number, next: number } {
    if (info !== 0x0f) return { length: info, next: offset + 1 }
    const marker = this.bytes[offset + 1]
    if (marker >> 4 !== 0x1) throw new Error('bplist 长度字段格式非法')
    const size = 1 << (marker & 0x0f)
    return { length: this.uint(offset + 2, size), next: offset + 2 + size }
  }

  private readString(offset: number, info: number, utf16: boolean): { value: string, next: number } {
    const { length, next } = this.readLength(offset, info)
    const start = next
    const end = start + (utf16 ? length * 2 : length)
    if (end > this.bytes.length) throw new Error('bplist 字符串越界')
    let out = ''
    if (utf16) {
      for (let i = start; i < end; i += 2) out += String.fromCharCode(this.uint(i, 2))
    } else {
      // 分段拼接，避免超长字符串触发参数数量上限
      const CHUNK = 4096
      for (let i = start; i < end; i += CHUNK) {
        const slice = this.bytes.subarray(i, Math.min(i + CHUNK, end))
        out += String.fromCharCode.apply(null, Array.from(slice) as unknown as number[])
      }
    }
    return { value: out, next: end }
  }

  parseObject(index: number, depth = 0): PlistValue {
    if (depth > 64) throw new Error('bplist 嵌套过深')
    const cached = this.cache.get(index)
    if (cached !== undefined) return cached
    if (index < 0 || index >= this.offsetTable.length) throw new Error('bplist 对象索引越界')

    const offset = this.offsetTable[index]
    const marker = this.bytes[offset]
    const type = marker >> 4
    const info = marker & 0x0f
    let result: PlistValue

    switch (type) {
      case 0x0:
        if (info === 0x00) result = null
        else if (info === 0x08) result = false
        else if (info === 0x09) result = true
        else result = null
        break

      case 0x1: {
        // 整数：1/2/4/8 字节，8 字节且最高位为 1 时是有符号负数
        const size = 1 << info
        let value = this.uint(offset + 1, size)
        if (size === 8 && this.bytes[offset + 1] & 0x80) value = value - 18446744073709551616
        result = value
        break
      }

      case 0x2: {
        const size = 1 << info
        if (size === 4) result = this.view.getFloat32(offset + 1)
        else if (size === 8) result = this.view.getFloat64(offset + 1)
        else result = 0
        break
      }

      case 0x3: {
        const seconds = this.view.getFloat64(offset + 1)
        result = new Date(EPOCH_2001 + seconds * 1000)
        break
      }

      case 0x4: {
        const { length, next } = this.readLength(offset, info)
        result = this.bytes.subarray(next, next + length)
        break
      }

      case 0x5:
      case 0x6: {
        result = this.readString(offset, info, type === 0x6).value
        break
      }

      case 0x8: {
        const size = info + 1
        result = this.uint(offset + 1, size)
        break
      }

      case 0xa:
      case 0xb:
      case 0xc: {
        const { length, next } = this.readLength(offset, info)
        const arr: PlistValue[] = []
        // 先占位，避免自引用时无限递归（正常 plist 不会出现）
        this.cache.set(index, arr)
        for (let i = 0; i < length; i++) {
          arr.push(this.parseObject(this.uint(next + i * this.refSize, this.refSize), depth + 1))
        }
        return arr
      }

      case 0xd: {
        const { length, next } = this.readLength(offset, info)
        const dict: Record<string, PlistValue> = {}
        this.cache.set(index, dict)
        for (let i = 0; i < length; i++) {
          const key = this.parseObject(this.uint(next + i * this.refSize, this.refSize), depth + 1)
          const value = this.parseObject(this.uint(next + (length + i) * this.refSize, this.refSize), depth + 1)
          dict[String(key)] = value
        }
        return dict
      }

      default:
        // 未知类型：跳过，返回 null，避免整份备份解析失败
        result = null
    }

    this.cache.set(index, result)
    return result
  }
}

/** 解析 bplist 二进制（Uint8Array） */
export const parseBinaryPlist = (bytes: Uint8Array): PlistValue => {
  const magic = String.fromCharCode(...Array.from(bytes.subarray(0, 8)))
  if (magic !== 'bplist00') throw new Error('不是 bplist00 格式')
  const reader = new Reader(bytes)
  return reader.parseObject(reader.topObject)
}

const looksLikeXmlPlist = (text: string) => /^\s*<(\?xml|!DOCTYPE|plist)/i.test(text)

const unescapeXml = (text: string): string => text
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'")
  .replace(/&amp;/g, '&')

/** 解析 XML plist（KMusic 若改成明文导出、以及落雪自己导出的 plist 都能读） */
const parseXmlPlist = (text: string): PlistValue => {
  // RN 没有 DOMParser，用标签流做递归下降；plist 的 XML 结构非常规整，够用。
  const body = text.replace(/<\?xml[\s\S]*?\?>/g, '').replace(/<!DOCTYPE[\s\S]*?>/g, '')
  const tokens = body.match(/<[^>]+>|[^<]+/g) ?? []
  let i = 0

  /** 跳过空白文本，返回下一个标签（不推进） */
  const peekTag = (): string => {
    while (i < tokens.length) {
      const token = tokens[i]
      if (token.startsWith('<')) return token
      i++
    }
    return ''
  }

  const readText = (): string => {
    let out = ''
    while (i < tokens.length && !tokens[i].startsWith('<')) out += tokens[i++]
    return out
  }

  const parseValue = (): PlistValue => {
    const tag = peekTag()
    if (!tag) return null
    i++
    if (tag.startsWith('</')) return null

    if (tag.startsWith('<dict')) {
      const dict: Record<string, PlistValue> = {}
      while (i < tokens.length) {
        const next = peekTag()
        if (!next) break
        if (next.startsWith('</dict')) { i++; break }
        if (!next.startsWith('<key')) { i++; continue }
        i++
        const key = unescapeXml(readText())
        if (tokens[i]?.startsWith('</key>')) i++
        dict[key] = parseValue()
      }
      return dict
    }

    if (tag.startsWith('<array')) {
      const arr: PlistValue[] = []
      while (i < tokens.length) {
        const next = peekTag()
        if (!next) break
        if (next.startsWith('</array')) { i++; break }
        arr.push(parseValue())
      }
      return arr
    }

    if (tag.startsWith('<true')) return true
    if (tag.startsWith('<false')) return false

    if (
      tag.startsWith('<string') ||
      tag.startsWith('<integer') ||
      tag.startsWith('<real') ||
      tag.startsWith('<date') ||
      tag.startsWith('<data')
    ) {
      const raw = readText()
      if (tokens[i]?.startsWith('</')) i++
      if (tag.startsWith('<string')) return unescapeXml(raw)
      if (tag.startsWith('<integer')) return Number(raw.trim())
      if (tag.startsWith('<real')) return Number(raw.trim())
      if (tag.startsWith('<date')) return new Date(raw.trim())
      return raw
    }

    return null
  }

  // 顶层可能是 <plist> 包裹，解析到非 null 为止
  let value: PlistValue = null
  let guard = 0
  while (value === null && i < tokens.length && guard++ < 8) value = parseValue()
  return value
}

/** 解析 base64 编码的 plist（自动识别二进制 / XML） */
export const parsePlistFromBase64 = (base64: string): PlistValue | null => {
  if (!base64) return null
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(Buffer.from(base64, 'base64'))
  } catch {
    return null
  }
  if (!bytes.length) return null
  if (bytes[0] === 0x62 && bytes[1] === 0x70) return parseBinaryPlist(bytes)
  const text = Buffer.from(bytes).toString('utf8')
  if (looksLikeXmlPlist(text)) return parseXmlPlist(text)
  // 有些导出是「base64(JSON)」，顺手兼容
  try {
    return JSON.parse(text) as PlistValue
  } catch {
    return null
  }
}
