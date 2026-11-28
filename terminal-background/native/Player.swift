import AppKit
import AVFoundation

struct Playback: Codable, Equatable {
    let id: UUID
    let muted: Bool
    let looped: Bool
    let panes: Int
    let index: Int?
    let movie: String?
}

final class Player {
    let store: Store
    let session: Session
    let host: Host
    let application: NSRunningApplication
    let window: NSPanel
    let playlist: MovieQueue
    var player: AVQueuePlayer { playlist.player }
    let layer: AVPlayerLayer
    let mask = CAShapeLayer()
    private let inspector = DispatchQueue(label: "terminal-background.panes")
    private var inspecting = false
    private var lastCheck = Date.distantPast
    private var lastGeometry = ""
    private var needsMask = true
    private var regions: [CGRect] = []
    private var wasDragging = false
    private var reported: Playback?
    private var targetWindow: Int?
    private var placed = false
    private var hostWasActive = false
    private var placement = WindowPlacement()
    private var timer: Timer?
    private var stopSignals: [DispatchSourceSignal] = []

    init(store: Store, session: Session, host: Host, assets: [AVURLAsset], canvas: String) throws {
        guard let app = NSRunningApplication(processIdentifier: host.pid) else { throw Problem("Herdr closed.") }
        self.store = store
        self.session = session
        self.host = host
        self.application = app
        NSApplication.shared.setActivationPolicy(.accessory)
        window = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        window.hidesOnDeactivate = false
        window.level = .normal
        window.ignoresMouseEvents = true
        window.isReleasedWhenClosed = false
        window.hasShadow = false
        window.collectionBehavior = [.transient, .fullScreenAuxiliary, .ignoresCycle]
        window.animationBehavior = .none
        window.isExcludedFromWindowsMenu = true
        let rgb = UInt32(canvas.dropFirst().prefix(6), radix: 16) ?? 0x111111
        window.backgroundColor = NSColor(srgbRed: CGFloat((rgb >> 16) & 255)/255,
                                         green: CGFloat((rgb >> 8) & 255)/255, blue: CGFloat(rgb & 255)/255, alpha: 1)
        let view = NSView()
        view.wantsLayer = true
        view.layer?.backgroundColor = window.backgroundColor.cgColor
        window.contentView = view
        playlist = MovieQueue(assets)
        layer = AVPlayerLayer(player: playlist.player)
        layer.videoGravity = .resizeAspectFill
        mask.fillColor = NSColor.white.cgColor
        layer.mask = mask
        view.layer?.addSublayer(layer)
    }

    func run() {
        for sig in [SIGTERM, SIGINT, SIGHUP] {
            signal(sig, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            source.setEventHandler { [weak self] in self?.finish() }
            source.resume()
            stopSignals.append(source)
        }
        timer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in self?.tick() }
        NSApplication.shared.run()
        timer?.invalidate()
        player.pause()
        window.orderOut(nil)
        inspector.sync {} // Finish any in-flight frame capture before removing its file.
    }

    private func finish() {
        NSApplication.shared.stop(nil)
        if let event = NSEvent.otherEvent(with: .applicationDefined, location: .zero, modifierFlags: [], timestamp: 0,
                                          windowNumber: 0, context: nil, subtype: 0, data1: 0, data2: 0) {
            NSApplication.shared.postEvent(event, atStart: false)
        }
    }

    private func updateMask() {
        let size = window.contentView?.bounds.size ?? .zero
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer.frame = CGRect(origin: .zero, size: size)
        mask.frame = layer.bounds
        let path = CGMutablePath()
        for r in regions {
            path.addRect(CGRect(x: r.minX*size.width, y: (1-r.maxY)*size.height, width: r.width*size.width, height: r.height*size.height))
        }
        mask.path = path
        CATransaction.commit()
    }

    private func inspect(visible: Bool) {
        guard !inspecting, Date().timeIntervalSince(lastCheck) >= 1 else { return }
        lastCheck = Date()
        inspecting = true
        let refresh = needsMask
        needsMask = false
        let previous = lastGeometry
        inspector.async { [self] in
            do {
                let status = try host.request(["status": true])
                guard status["layout"] as? String == session.name else {
                    DispatchQueue.main.async { self.finish() }
                    return
                }
                let files = [store.home.appendingPathComponent("view.json"), store.home.appendingPathComponent("shared.json"),
                             try store.layout(session.name)]
                let stamps = files.map { (try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate?.timeIntervalSince1970) ?? 0 }
                let signature = "\(status["tab"] ?? "")/\(status["focused_pane"] ?? "")/\(status["zoom"] ?? "")/\(stamps)"
                let covered = !(status["overlays"] as? [Any] ?? []).isEmpty
                var measured: [CGRect]?
                if visible && !covered && (refresh || signature != previous) {
                    defer { try? FileManager.default.removeItem(at: store.frame) }
                    _ = try host.request(["shot": store.frame.path])
                    measured = try terminalRects(store.frame)
                }
                let result = measured
                DispatchQueue.main.async {
                    if let result {
                        self.regions = result
                        self.lastGeometry = signature
                        self.updateMask()
                    } else if refresh { self.needsMask = true }
                    self.inspecting = false
                }
            } catch {
                DispatchQueue.main.async { self.needsMask = true; self.inspecting = false }
            }
        }
    }

    private func tick() {
        if application.isTerminated || playlist.failed ||
            (try? String(contentsOf: store.stopFile, encoding: .utf8)) == session.id.uuidString {
            finish()
            return
        }
        let playback = Playback(id: session.id, muted: player.isMuted, looped: playlist.looped, panes: regions.count,
                                index: playlist.index, movie: playlist.currentPath)
        if reported != playback, let data = try? JSONEncoder().encode(playback) {
            try? data.write(to: store.playbackFile, options: .atomic)
            reported = playback
        }
        let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        let normal = rows.filter { ($0[kCGWindowLayer as String] as? Int) == 0 }
        let candidates = normal.compactMap { row -> (Int, CGRect)? in
            guard (row[kCGWindowOwnerPID as String] as? Int32) == host.pid,
                  let id = row[kCGWindowNumber as String] as? Int,
                  let dict = row[kCGWindowBounds as String] as? [String: Any],
                  let bounds = CGRect(dictionaryRepresentation: dict as CFDictionary) else { return nil }
            return (id, bounds)
        }
        if targetWindow == nil {
            targetWindow = candidates.max(by: { $0.1.width*$0.1.height < $1.1.width*$1.1.height })?.0
        }
        guard let (id, b) = candidates.first(where: { $0.0 == targetWindow }), !application.isHidden else {
            if placed { window.orderOut(nil); placed = false; needsMask = true }
            hostWasActive = false
            player.pause()
            inspect(visible: false)
            return
        }
        let active = application.isActive
        let dragging = active && NSEvent.pressedMouseButtons != 0
        let record = try? Data(contentsOf: store.home.appendingPathComponent("window.json"))
        let actual = placement.update(observed: b, savedPlacement: record, mouseDown: dragging)
        let frame = CGRect(x: actual.minX, y: CGDisplayBounds(CGMainDisplayID()).height-actual.maxY,
                           width: actual.width, height: actual.height)
        if window.frame != frame {
            let resized = window.frame.size != frame.size
            window.setFrame(frame, display: false)
            if resized { needsMask = true; updateMask() }
        }
        // AppKit temporarily removes transient windows from the stack in Mission Control.
        // Reorder only when attaching to Herdr or when the user brings Herdr forward.
        if !placed || (active && !hostWasActive) {
            window.order(.below, relativeTo: id)
            placed = true
        }
        hostWasActive = active
        if wasDragging && !dragging { needsMask = true }
        wasDragging = dragging
        if !dragging { inspect(visible: true) }
        if player.timeControlStatus == .paused { player.play() }
    }
}
