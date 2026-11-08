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

struct NowPlayingEntry: TimelineEntry {
  let date: Date
  let title: String
  let artist: String
  let isPlaying: Bool

  static let placeholder = NowPlayingEntry(
    date: Date(),
    title: "歌曲名",
    artist: "歌手",
    isPlaying: true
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
    // 主 App 每次换歌/暂停都会主动 reload，这里只做一个兜底刷新（15 分钟）
    let next = Date().addingTimeInterval(15 * 60)
    completion(Timeline(entries: [entry], policy: .after(next)))
  }

  private func readEntry() -> NowPlayingEntry {
    let defaults = UserDefaults(suiteName: appGroupId)
    let title = defaults?.string(forKey: keyTitle) ?? ""
    let artist = defaults?.string(forKey: keyArtist) ?? ""
    let isPlaying = defaults?.bool(forKey: keyPlaying) ?? false
    return NowPlayingEntry(
      date: Date(),
      title: title.isEmpty ? "LX Music" : title,
      artist: artist.isEmpty ? "还没有播放歌曲" : artist,
      isPlaying: isPlaying && !title.isEmpty
    )
  }
}

struct NowPlayingWidgetView: View {
  var entry: NowPlayingEntry

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 5) {
        Image(systemName: entry.isPlaying ? "waveform" : "pause.fill")
          .font(.system(size: 11, weight: .semibold))
        Text(entry.isPlaying ? "正在播放" : "已暂停")
          .font(.system(size: 11, weight: .semibold))
      }
      .foregroundColor(.secondary)

      Spacer(minLength: 0)

      Text(entry.title)
        .font(.system(size: 15, weight: .semibold))
        .lineLimit(2)
        .minimumScaleFactor(0.8)

      Text(entry.artist)
        .font(.system(size: 11))
        .foregroundColor(.secondary)
        .lineLimit(1)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    .padding(12)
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
    .description("显示 LX Music 当前播放的歌曲与歌手")
    .supportedFamilies([.systemSmall, .systemMedium])
  }
}

@main
struct LxMusicWidgetBundle: WidgetBundle {
  var body: some Widget {
    NowPlayingWidget()
  }
}
