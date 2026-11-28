import AppKit
import AVFoundation
import Darwin

func validColor(_ text: String) -> Bool {
    text.first == "#" && [7, 9].contains(text.count) && text.dropFirst().allSatisfy(\.isHexDigit)
}

func videoItem(_ path: String) throws -> AVPlayerItem {
    let url = URL(fileURLWithPath: path)
    guard path.hasPrefix("/"), ["mp4", "mov", "m4v"].contains(url.pathExtension.lowercased()),
          (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true,
          FileManager.default.isReadableFile(atPath: path) else { throw Problem("Choose a readable local MP4, MOV, or M4V file.") }
    let asset = AVURLAsset(url: url, options: [AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue])
    // Validate before touching the layout. The AppKit run loop starts after this check.
    let loaded = DispatchSemaphore(value: 0)
    var usable = false
    let loading = Task.detached {
        defer { loaded.signal() }
        let (playable, protected, duration) = try await asset.load(.isPlayable, .hasProtectedContent, .duration)
        let tracks = try await asset.loadTracks(withMediaType: .video)
        usable = playable && !protected && !tracks.isEmpty && duration.seconds.isFinite && duration.seconds > 0
    }
    guard loaded.wait(timeout: .now() + 12) == .success else {
        loading.cancel()
        throw Problem("The video took too long to open.")
    }
    guard usable else { throw Problem("macOS could not play a video track in that file.") }
    return AVPlayerItem(asset: asset)
}

func worker(_ store: Store, name: String, movie: String, base: String, canvas: String, ready: () throws -> Void) throws {
    guard let lock = try store.lock() else { throw Problem("Another background player is active. Stop it first.") }
    defer { close(lock) }
    try store.recover()
    let layout = try store.layout(name)
    let host = try Host(home: store.home)
    let item = try videoItem(movie)
    let session = try Session.make(name: name, movie: movie, original: Data(contentsOf: layout), base: base)
    let player = try Player(store: store, session: session, host: host, item: item, canvas: canvas)
    guard try host.request(["status": true])["layout"] as? String == name else { throw Problem("The active layout changed. Open Terminal background again.") }
    try JSONEncoder().encode(session).write(to: store.journal, options: .atomic)
    do { try store.replace(layout, expected: session.original, with: session.glass) }
    catch {
        try FileManager.default.removeItem(at: store.journal)
        throw error
    }
    do {
        try ready()
        player.run()
    } catch {
        try store.recover()
        throw error
    }
    try store.recover()
}

func start(_ store: Store, args: [String]) throws {
    let replyID = UUID()
    let reply = store.dir.appendingPathComponent(replyID.uuidString)
    defer { try? FileManager.default.removeItem(at: reply) }
    let child = Process()
    child.executableURL = Bundle.main.executableURL
    child.arguments = ["play", store.home.path] + args + [replyID.uuidString]
    child.standardInput = FileHandle.nullDevice
    child.standardOutput = FileHandle.nullDevice
    child.standardError = FileHandle.nullDevice
    try child.run()
    let until = Date().addingTimeInterval(18)
    repeat {
        if let message = try? String(contentsOf: reply, encoding: .utf8) {
            if message == "ok" { return }
            throw Problem(message)
        }
        if !child.isRunning { throw Problem("The video helper closed before playback started.") }
        Thread.sleep(forTimeInterval: 0.08)
    } while Date() < until
    child.terminate()
    throw Problem("The video took too long to open.")
}

func stop(_ store: Store, name: String) throws {
    let until = Date().addingTimeInterval(12)
    var requested: UUID?
    repeat {
        if let lock = try store.lock() {
            defer { close(lock) }
            try store.recover()
            return
        }
        if let session = try store.session() {
            guard session.name == name else { throw Problem("This video belongs to another layout.") }
            if let requested, requested != session.id { return }
            if requested == nil {
                try Data(session.id.uuidString.utf8).write(to: store.stopFile, options: .atomic)
                requested = session.id
            }
        }
        Thread.sleep(forTimeInterval: 0.1)
    } while Date() < until
    throw Problem("The player is still stopping. Try Stop video again.")
}

func command(_ args: [String]) throws {
    guard args.count >= 2 else { throw Problem("Expected a player command and a Herdr home.") }
    let store = try Store(args[1])
    switch (args[0], args.count) {
    case ("status", 2):
        if let lock = try store.lock() {
            defer { close(lock) }
            try store.recover()
            print("null")
        } else if let session = try store.session() {
            var state: Object = ["layout": session.name, "movie": session.movie]
            if let playback = try? JSONDecoder().decode(Playback.self, from: Data(contentsOf: store.playbackFile)),
               playback.id == session.id {
                state["looped"] = playback.looped
                state["muted"] = playback.muted
                state["panes"] = playback.panes
            }
            let data = try JSONSerialization.data(withJSONObject: state)
            print(String(decoding: data, as: UTF8.self))
        } else { print("null") }
    case ("stop", 3): try stop(store, name: args[2])
    case ("start", 6):
        guard validColor(args[4]), validColor(args[5]) else { throw Problem("Cannot read the layout colors.") }
        try start(store, args: Array(args.dropFirst(2)))
    case ("play", 7):
        guard let id = UUID(uuidString: args[6]), validColor(args[4]), validColor(args[5]) else { throw Problem("Invalid video session.") }
        let reply = store.dir.appendingPathComponent(id.uuidString)
        var started = false
        do {
            try worker(store, name: args[2], movie: args[3], base: args[4], canvas: args[5]) {
                try Data("ok".utf8).write(to: reply, options: .atomic)
                started = true
            }
        }
        catch {
            if !started {
                try? Data(error.localizedDescription.utf8).write(to: reply, options: .atomic)
            }
            throw error
        }
    default: throw Problem("Invalid video helper arguments.")
    }
}

umask(0o077)
do { try command(Array(CommandLine.arguments.dropFirst())) }
catch {
    FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
    exit(EXIT_FAILURE)
}
