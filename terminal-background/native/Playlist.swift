import AVFoundation
import Foundation

private let formats: Set<String> = ["mp4", "mov", "m4v"]

func videosInFolder(_ path: String) throws -> [String] {
    guard path.hasPrefix("/") else { throw Problem("Choose a local video folder.") }
    let files = try FileManager.default.contentsOfDirectory(at: URL(fileURLWithPath: path),
        includingPropertiesForKeys: [.isRegularFileKey], options: [.skipsHiddenFiles])
    let videos = try files.filter { url in
        guard formats.contains(url.pathExtension.lowercased()) else { return false }
        return try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true
    }.sorted { a, b in
        let order = a.lastPathComponent.compare(b.lastPathComponent, options: [.numeric, .caseInsensitive], locale: Locale(identifier: "en_US_POSIX"))
        return order == .orderedSame ? a.lastPathComponent < b.lastPathComponent : order == .orderedAscending
    }
    guard !videos.isEmpty else { throw Problem("Add MP4, MOV, or M4V files to ~/.herdr-terminal-backgrounds/videos.") }
    return videos.map(\.path)
}

func videoAssets(_ paths: [String]) throws -> [AVURLAsset] {
    guard !paths.isEmpty else { throw Problem("Choose at least one video.") }
    let assets = try paths.map { path -> AVURLAsset in
        let url = URL(fileURLWithPath: path)
        guard path.hasPrefix("/"), formats.contains(url.pathExtension.lowercased()),
              (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true,
              FileManager.default.isReadableFile(atPath: path) else {
            throw Problem("Choose a readable MP4, MOV, or M4V file. Check \(url.lastPathComponent).")
        }
        return AVURLAsset(url: url, options: [AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue])
    }
    // Check every entry before changing the layout. Only upcoming clips get player items.
    let loaded = DispatchSemaphore(value: 0)
    var invalid: String?
    let loading = Task.detached {
        defer { loaded.signal() }
        for asset in assets {
            do {
                try Task.checkCancellation()
                let (playable, protected, duration) = try await asset.load(.isPlayable, .hasProtectedContent, .duration)
                let tracks = try await asset.loadTracks(withMediaType: .video)
                if playable && !protected && !tracks.isEmpty && duration.seconds.isFinite && duration.seconds > 0 { continue }
            } catch {}
            invalid = asset.url.lastPathComponent
            return
        }
    }
    guard loaded.wait(timeout: .now() + (assets.count == 1 ? 12 : 110)) == .success else {
        loading.cancel()
        throw Problem("The videos took too long to open.")
    }
    if let invalid { throw Problem("macOS could not play a video track in \(invalid).") }
    return assets
}

final class MovieQueue {
    let player = AVQueuePlayer()
    private let assets: [AVURLAsset]
    private var single: AVPlayerLooper?
    private var observation: NSKeyValueObservation?
    private var sequence: [ObjectIdentifier: Int] = [:]
    private var next = 0

    init(_ assets: [AVURLAsset]) {
        self.assets = assets
        player.isMuted = true
        if assets.count == 1 {
            single = AVPlayerLooper(player: player, templateItem: AVPlayerItem(asset: assets[0]))
        } else {
            player.actionAtItemEnd = .advance
            refill()
            observation = player.observe(\.currentItem) { [weak self] _, _ in
                DispatchQueue.main.async { [weak self] in self?.refill() }
            }
        }
    }

    private func refill() {
        let queued = player.items()
        let ids = Set(queued.map(ObjectIdentifier.init))
        sequence = sequence.filter { ids.contains($0.key) }
        guard queued.count < 3 else { return }
        for _ in queued.count..<3 {
            let item = AVPlayerItem(asset: assets[next % assets.count])
            sequence[ObjectIdentifier(item)] = next
            next += 1
            player.insert(item, after: nil)
        }
    }

    private var position: Int { player.currentItem.flatMap { sequence[ObjectIdentifier($0)] } ?? 0 }
    var index: Int { position % assets.count }
    var failed: Bool { single?.status == .failed || player.currentItem?.status == .failed }
    var looped: Bool { single.map { $0.loopCount > 0 } ?? (position >= assets.count) }
    var currentPath: String { assets[index].url.path }
}
