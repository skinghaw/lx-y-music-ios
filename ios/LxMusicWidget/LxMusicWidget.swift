import SwiftUI
import WidgetKit

/// 主 App 与小组件共享的 App Group。
/// 主 App 在播放状态变化时把当前歌曲写进这个容器（键名见 LXWidgetModule.m），
/// 小组件只负责读，不参与任何播放逻辑。
private let appGroupId = "group.com.LX-YMusic.shuhao"
private let keyTitle = "lx_now_title"
private let keyArtist = "lx_now_artist"
private let keyPlaying = "lx_now_is_playing"
private let keyUpdatedAt = "lx_now_updated_at"
private let keyPosition = "lx_now_position"
private let keyDuration = "lx_now_duration"
private let keyCover = "lx_now_cover"
private let coverDirName = "LXCovers"
/// 主 App 写下的快照文件名（与 LXWidgetStore.m 的 kLXSnapshotFileName 必须一致）
private let snapshotFileName = "lx_widget_snapshot.json"

struct NowPlayingEntry: TimelineEntry {
  let date: Date
  let title: String
  let artist: String
  let isPlaying: Bool
  let hasSong: Bool
  let cover: UIImage?
  /// 写入快照时的播放位置（秒）
  let position: Double
  /// 总时长（秒）
  let duration: Double
  /// 快照写入时间（unix 秒）
  let updatedAt: Double

  /// 按「快照位置 + 已过去的时间」外推当前进度：
  /// 主 App 被系统挂起后不再写快照，进度条仍能继续走。
  var elapsed: Double {
    guard duration > 0 else { return 0 }
    guard isPlaying else { return min(position, duration) }
    let drift = Date().timeIntervalSince1970 - updatedAt
    return min(duration, position + max(0, drift))
  }

  var progress: Double {
    guard duration > 0 else { return 0 }
    return min(1, max(0, elapsed / duration))
  }

  static let placeholder = NowPlayingEntry(
    date: Date(),
    title: "歌曲名",
    artist: "歌手",
    isPlaying: true,
    hasSong: true,
    cover: nil,
    position: 42,
    duration: 210,
    updatedAt: Date().timeIntervalSince1970
  )
}

struct NowPlayingProvider: TimelineProvider {
  func placeholder(in context: Context) -> NowPlayingEntry {
    NowPlayingEntry.placeholder
  }

  func getSnapshot(in context: Context, completion: @escaping (NowPlayingEntry) -> Void) {
    completion(readEntry())
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<NowPlayingEntry>) -> Void) {
    let entry = readEntry()
    // 播放中每分钟刷一次（进度条靠 entry 自己外推，这里只是让时间文字跟上）；
    // 暂停时没必要频繁唤醒。
    let interval: TimeInterval = entry.isPlaying ? 60 : 15 * 60
    completion(Timeline(entries: [entry], policy: .after(Date().addingTimeInterval(interval))))
  }

  /// 快照可能出现的目录，按优先级排列：
  ///   ① App Group 容器 —— 正版/付费签名（主 App 与扩展都签了该 group）
  ///   ② 扩展自己的容器 —— 巨魔 / 越狱下主 App 无视沙盒直接写进来的那份
  /// 扩展读自己的 Documents 是沙盒内行为，任何签名方式都有权限，
  /// 所以第 ② 条是未签名环境的唯一可靠通道。
  private func snapshotDirectories() -> [URL] {
    var dirs: [URL] = []
    if let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId) {
      dirs.append(container.appendingPathComponent("Documents", isDirectory: true))
    }
    if let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first {
      dirs.append(docs)
    }
    return dirs
  }

  private func readSnapshot() -> [String: Any]? {
    for dir in snapshotDirectories() {
      let url = dir.appendingPathComponent(snapshotFileName)
      guard let data = try? Data(contentsOf: url),
            let object = try? JSONSerialization.jsonObject(with: data),
            let dict = object as? [String: Any] else { continue }
      return dict
    }
    return nil
  }

  private func loadCover(_ fileName: String?) -> UIImage? {
    guard let fileName, !fileName.isEmpty else { return nil }
    for dir in snapshotDirectories() {
      let url = dir
        .appendingPathComponent(coverDirName, isDirectory: true)
        .appendingPathComponent(fileName)
      if let data = try? Data(contentsOf: url), let image = UIImage(data: data) {
        return image
      }
    }
    return nil
  }

  private func readEntry() -> NowPlayingEntry {
    // 优先读主 App 写的 JSON 快照（两条通道结构一致）
    if let snapshot = readSnapshot() {
      let title = snapshot["title"] as? String ?? ""
      let artist = snapshot["artist"] as? String ?? ""
      let isPlaying = (snapshot["isPlaying"] as? NSNumber)?.boolValue ?? false
      return NowPlayingEntry(
        date: Date(),
        title: title.isEmpty ? "LX Music" : title,
        artist: artist.isEmpty ? "还没有播放歌曲" : artist,
        isPlaying: isPlaying && !title.isEmpty,
        hasSong: !title.isEmpty,
        cover: loadCover(snapshot["cover"] as? String),
        position: (snapshot["position"] as? NSNumber)?.doubleValue ?? 0,
        duration: (snapshot["duration"] as? NSNumber)?.doubleValue ?? 0,
        updatedAt: (snapshot["updatedAt"] as? NSNumber)?.doubleValue ?? 0
      )
    }

    // 回退：旧版把状态写在 App Group UserDefaults 里，保留兼容
    let defaults = UserDefaults(suiteName: appGroupId)
    let title = defaults?.string(forKey: keyTitle) ?? ""
    let artist = defaults?.string(forKey: keyArtist) ?? ""
    let isPlaying = defaults?.bool(forKey: keyPlaying) ?? false
    return NowPlayingEntry(
      date: Date(),
      title: title.isEmpty ? "LX Music" : title,
      artist: artist.isEmpty ? "还没有播放歌曲" : artist,
      isPlaying: isPlaying && !title.isEmpty,
      hasSong: !title.isEmpty,
      cover: loadCover(defaults?.string(forKey: keyCover)),
      position: defaults?.double(forKey: keyPosition) ?? 0,
      duration: defaults?.double(forKey: keyDuration) ?? 0,
      updatedAt: defaults?.double(forKey: keyUpdatedAt) ?? 0
    )
  }
}

private func formatTime(_ seconds: Double) -> String {
  guard seconds.isFinite, seconds > 0 else { return "0:00" }
  let total = Int(seconds.rounded())
  return String(format: "%d:%02d", total / 60, total % 60)
}

struct NowPlayingWidgetView: View {
  var entry: NowPlayingEntry
  @Environment(\.widgetFamily) private var family

  private var coverSize: CGFloat { family == .systemSmall ? 40 : 54 }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 5) {
        Image(systemName: entry.isPlaying ? "waveform" : "pause.fill")
          .font(.system(size: 10, weight: .semibold))
        Text(entry.isPlaying ? "正在播放" : (entry.hasSong ? "已暂停" : "LX Music"))
          .font(.system(size: 10, weight: .semibold))
        Spacer(minLength: 0)
        if entry.hasSong {
          Image(systemName: "music.note")
            .font(.system(size: 9, weight: .semibold))
        }
      }
      .foregroundColor(.secondary)

      HStack(spacing: 8) {
        coverView
        VStack(alignment: .leading, spacing: 2) {
          Text(entry.title)
            .font(.system(size: family == .systemSmall ? 13 : 14, weight: .semibold))
            .lineLimit(2)
            .minimumScaleFactor(0.75)
          Text(entry.artist)
            .font(.system(size: 10))
            .foregroundColor(.secondary)
            .lineLimit(1)
        }
        Spacer(minLength: 0)
      }

      Spacer(minLength: 0)

      if entry.hasSong {
        VStack(alignment: .leading, spacing: 3) {
          // 自绘进度条：ProgressView 的 .tint() 要 iOS 15+，而本扩展的
          // deployment target 是 14.0（沿用主 App），用 Capsule 拼最稳。
          GeometryReader { geo in
            ZStack(alignment: .leading) {
              Capsule()
                .fill(Color.secondary.opacity(0.25))
              Capsule()
                .fill(Color.primary.opacity(0.85))
                .frame(width: max(0, min(geo.size.width, geo.size.width * entry.progress)))
            }
          }
          .frame(height: 3)
          HStack {
            Text(formatTime(entry.elapsed))
            Spacer(minLength: 0)
            Text(formatTime(entry.duration))
          }
          .font(.system(size: 9))
          .foregroundColor(.secondary)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    .padding(12)
  }

  @ViewBuilder
  private var coverView: some View {
    if let cover = entry.cover {
      Image(uiImage: cover)
        .resizable()
        .aspectRatio(contentMode: .fill)
        .frame(width: coverSize, height: coverSize)
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    } else {
      RoundedRectangle(cornerRadius: 8, style: .continuous)
        .fill(Color.secondary.opacity(0.15))
        .frame(width: coverSize, height: coverSize)
        .overlay(
          Image(systemName: "music.note")
            .font(.system(size: coverSize * 0.4))
            .foregroundColor(.secondary)
        )
    }
  }
}

struct NowPlayingWidget: Widget {
  // kind 必须与主 App 里 WidgetCenter 使用的标识一致（这里用 reloadAllTimelines，无需匹配）
  let kind: String = "LxNowPlayingWidget"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: NowPlayingProvider()) { entry in
      NowPlayingWidgetView(entry: entry)
    }
    .configurationDisplayName("正在播放")
    .description("显示当前播放的歌曲、封面与进度")
    .supportedFamilies([.systemSmall, .systemMedium])
  }
}

@main
struct LxMusicWidgetBundle: WidgetBundle {
  var body: some Widget {
    NowPlayingWidget()
  }
}
