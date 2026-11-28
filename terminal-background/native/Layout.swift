import Foundation
import Darwin

struct Problem: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

typealias Object = [String: Any]

func object(_ data: Data) throws -> Object {
    guard let result = try JSONSerialization.jsonObject(with: data) as? Object else {
        throw Problem("Herdr returned invalid JSON.")
    }
    return result
}

private func encoded(_ value: Object) throws -> Data {
    try JSONSerialization.data(withJSONObject: value, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]) + Data([10])
}

private func equal(_ a: Any?, _ b: Any?) -> Bool {
    switch (a, b) {
    case (nil, nil): return true
    case let (a as NSObject, b as NSObject): return a.isEqual(b)
    default: return false
    }
}

// Address a pane by its layout block ID so moving the block during playback is safe.
private func editTab(_ node: inout Object, id: String?, _ edit: (inout Object, String) -> Void) -> Bool {
    if node["type"] as? String == "block", var content = node["content"] as? Object,
       content["tab"] as? String == "active", let block = node["id"] as? String, id == nil || block == id {
        edit(&content, block)
        node["content"] = content
        return true
    }
    guard var children = node["children"] as? [Object] else { return false }
    for i in children.indices where editTab(&children[i], id: id, edit) {
        node["children"] = children
        return true
    }
    return false
}

// Clear the route to the terminal block. Its siblings still need the opaque
// backing they previously inherited from their parent, including bare mod blocks.
private func clearRoute(_ node: inout Object, to block: String, inherited: Any, base: String) -> Bool {
    if node["id"] as? String == block {
        node["background"] = "#00000000"
        return true
    }
    guard var children = node["children"] as? [Object] else { return false }
    let paint = node["background"] ?? inherited
    let backing: Any = (paint as? String == "background") ? base : paint
    for i in children.indices where clearRoute(&children[i], to: block, inherited: backing, base: base) {
        for j in children.indices where j != i {
            if children[j]["background"] == nil { children[j]["background"] = backing }
            if children[j]["background"] as? String == "background" { children[j]["background"] = base }
        }
        node["children"] = children
        node["background"] = "#00000000"
        return true
    }
    return false
}

private func backgrounds(_ tree: Object, into paints: inout [String: Any]) {
    if let id = tree["id"] as? String { paints[id] = tree["background"] }
    for child in tree["children"] as? [Object] ?? [] { backgrounds(child, into: &paints) }
}

private func restoreBackgrounds(_ node: inout Object, before: [String: Any], applied: [String: Any]) {
    if let id = node["id"] as? String, !equal(before[id], applied[id]), equal(node["background"], applied[id]) {
        node["background"] = before[id]
    }
    if var children = node["children"] as? [Object] {
        for i in children.indices { restoreBackgrounds(&children[i], before: before, applied: applied) }
        node["children"] = children
    }
}

enum VideoSource {
    case files([String])
    case folder(String)

    private static let listenerID = "terminal-background-video"

    private static func isListener(_ item: Object) -> Bool {
        guard item["id"] as? String == listenerID, let content = item["content"] as? Object else { return false }
        return content["mod"] as? String == "terminal-background" && (content["props"] as? Object)?["resume"] as? Bool == true
    }

    static func saved(in data: Data) throws -> VideoSource? {
        let floats = try object(data)["floating"] as? [Object] ?? []
        guard let item = floats.first(where: isListener),
              let props = (item["content"] as? Object)?["props"] as? Object else { return nil }
        // ASVS 2.2.1: accept one source, then validate the local videos again before playback.
        if let folder = props["folder"] as? String, props["files"] == nil { return .folder(folder) }
        if let files = props["files"] as? [String], props["folder"] == nil, !files.isEmpty { return .files(files) }
        throw Problem("The layout's saved video selection is invalid.")
    }

    static func updating(_ source: VideoSource?, in data: Data) throws -> Data {
        var root = try object(data)
        let floats = root["floating"] as? [Object] ?? []
        var updated = floats.filter { !isListener($0) }
        if let source {
            guard !updated.contains(where: { $0["id"] as? String == listenerID }) else {
                throw Problem("The layout already has a block named \(listenerID).")
            }
            var props: Object = ["resume": true]
            switch source {
            case .files(let files): props["files"] = files
            case .folder(let folder): props["folder"] = folder
            }
            updated.append(["id": listenerID, "edge": "bottom", "align": "end",
                            "content": ["mod": "terminal-background", "props": props]])
        } else if updated.count == floats.count { return data }
        root["floating"] = updated.isEmpty ? nil : updated
        return try encoded(root)
    }
}

struct Session: Codable {
    let id: UUID
    let name: String
    let movie: String
    let count: Int? // Older sessions contain one movie and omit this field.
    let hostPID: pid_t?
    let block: String
    let original: Data
    let glass: Data

    static func make(name: String, movie: String, count: Int = 1, hostPID: pid_t? = nil, original: Data, base: String) throws -> Session {
        var root = try object(original)
        var block = ""
        guard editTab(&root, id: nil, { content, id in
            block = id
            var pane = content["pane"] as? Object ?? [:]
            pane["background"] = "#00000000"
            content["pane"] = pane
        }) else { throw Problem("The layout needs an active terminal tab block.") }
        _ = clearRoute(&root, to: block, inherited: base, base: base)
        var colors = root["colors"] as? Object ?? [:]
        colors["background"] = String(base.prefix(7)) + "00"
        root["colors"] = colors
        root["window_blur"] = true
        root["terminal_opacity"] = 0.14
        return Session(id: UUID(), name: name, movie: movie, count: count, hostPID: hostPID, block: block,
                       original: original, glass: try encoded(root))
    }

    // Restore only the fields we still own. Unrelated edits and new user choices win.
    func restored(_ current: Data) throws -> Data {
        if current == glass || current == original { return original }
        var live = try object(current)
        var before = try object(original)
        let applied = try object(glass)
        func undo(_ target: inout Object, _ old: Object, _ active: Object, _ keys: [String]) {
            for key in keys where equal(target[key], active[key]) { target[key] = old[key] }
        }
        undo(&live, before, applied, ["window_blur", "terminal_opacity"])
        var originalPaints: [String: Any] = [:], glassPaints: [String: Any] = [:]
        backgrounds(before, into: &originalPaints)
        backgrounds(applied, into: &glassPaints)
        restoreBackgrounds(&live, before: originalPaints, applied: glassPaints)
        if var colors = live["colors"] as? Object {
            undo(&colors, before["colors"] as? Object ?? [:], applied["colors"] as? Object ?? [:], ["background"])
            live["colors"] = colors.isEmpty && before["colors"] == nil ? nil : colors
        }
        var originalPane: Object?
        _ = editTab(&before, id: block) { content, _ in originalPane = content["pane"] as? Object }
        _ = editTab(&live, id: block) { content, _ in
            guard var pane = content["pane"] as? Object else { return }
            undo(&pane, originalPane ?? [:], ["background": "#00000000"], ["background"])
            content["pane"] = pane.isEmpty && originalPane == nil ? nil : pane
        }
        return equal(live, before) ? original : try encoded(live)
    }
}

struct Store {
    let home: URL
    let dir: URL
    var journal: URL { dir.appendingPathComponent("session.json") }
    var stopFile: URL { dir.appendingPathComponent("stop") }
    var playbackFile: URL { dir.appendingPathComponent("playback.json") }
    var frame: URL { dir.appendingPathComponent("mask-source.png") }
    init(_ path: String) throws {
        guard path.hasPrefix("/") else { throw Problem("Invalid Herdr home.") }
        home = URL(fileURLWithPath: path, isDirectory: true)
        dir = home.appendingPathComponent("data/terminal-background/video", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    }

    func layout(_ name: String) throws -> URL {
        guard !name.isEmpty, !name.contains(where: { "/\\:\0".contains($0) }),
              !["main", "terminals", "win98"].contains(name) else {
            throw Problem("Choose a custom layout before setting a video.")
        }
        return home.appendingPathComponent("layouts").appendingPathComponent(name + ".json")
    }

    func session() throws -> Session? {
        do { return try JSONDecoder().decode(Session.self, from: Data(contentsOf: journal)) }
        catch CocoaError.fileReadNoSuchFile { return nil }
    }

    func replace(_ path: URL, expected: Data, with data: Data) throws {
        if data == expected { return }
        guard try Data(contentsOf: path) == expected else { throw Problem("The layout changed. Try again.") }
        try data.write(to: path, options: .atomic)
    }

    // The journal is durable before the layout changes. Clear it only after restoration.
    func recover() throws {
        if let session = try session() {
            let path = try layout(session.name)
            if FileManager.default.fileExists(atPath: path.path) {
                let current = try Data(contentsOf: path)
                try replace(path, expected: current, with: session.restored(current))
            }
            try FileManager.default.removeItem(at: journal)
        }
        for file in [stopFile, playbackFile, frame] { try? FileManager.default.removeItem(at: file) }
    }

    func lock() throws -> Int32? {
        let fd = open(dir.appendingPathComponent("lock").path, O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw Problem("Cannot open the player lock.") }
        if flock(fd, LOCK_EX | LOCK_NB) == 0 { return fd }
        let busy = errno == EWOULDBLOCK
        close(fd)
        if busy { return nil }
        throw Problem("Cannot lock the player state.")
    }
}
