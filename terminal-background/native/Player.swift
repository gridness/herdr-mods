import AppKit
import AVFoundation

struct Playback: Codable, Equatable {
    let id: UUID
    let muted: Bool
    let looped: Bool
    let panes: Int
}

final class Player {
    let store: Store
    let session: Session
    let host: Host
    let application: NSRunningApplication
    let window: NSWindow
    let player = AVQueuePlayer()
    let looper: AVPlayerLooper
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
    private var timer: Timer?
    private var stopSignals: [DispatchSourceSignal] = []

    init(store: Store, session: Session, host: Host, item: AVPlayerItem, canvas: String) throws {
        guard let app = NSRunningApplication(processIdentifier: host.pid) else { throw Problem("Herdr closed.") }
        self.store = store
        self.session = session
        self.host = host
        self.application = app
        NSApplication.shared.setActivationPolicy(.accessory)
        window = NSWindow(contentRect: .zero, styleMask: [.borderless], backing: .buffered, defer: false)
        window.ignoresMouseEvents = true
        window.isReleasedWhenClosed = false
        window.hasShadow = false
        window.collectionBehavior = [.fullScreenAuxiliary, .ignoresCycle]
        let rgb = UInt32(canvas.dropFirst().prefix(6), radix: 16) ?? 0x111111
        window.backgroundColor = NSColor(srgbRed: CGFloat((rgb >> 16) & 255)/255,
                                         green: CGFloat((rgb >> 8) & 255)/255, blue: CGFloat(rgb & 255)/255, alpha: 1)
        let view = NSView()
        view.wantsLayer = true
        view.layer?.backgroundColor = window.backgroundColor.cgColor
        window.contentView = view
        player.isMuted = true
        looper = AVPlayerLooper(player: player, templateItem: item)
        layer = AVPlayerLayer(player: player)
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
        if application.isTerminated || looper.status == .failed || player.currentItem?.status == .failed ||
            (try? String(contentsOf: store.stopFile, encoding: .utf8)) == session.id.uuidString {
            finish()
            return
        }
        let playback = Playback(id: session.id, muted: player.isMuted, looped: looper.loopCount > 0, panes: regions.count)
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
        guard let (id, b) = candidates.max(by: { $0.1.width*$0.1.height < $1.1.width*$1.1.height }), !application.isHidden else {
            if window.isVisible { window.orderOut(nil); needsMask = true }
            player.pause()
            inspect(visible: false)
            return
        }
        let frame = CGRect(x: b.minX, y: CGDisplayBounds(CGMainDisplayID()).height-b.maxY, width: b.width, height: b.height)
        if window.frame != frame {
            let resized = window.frame.size != frame.size
            window.setFrame(frame, display: false)
            if resized { needsMask = true; updateMask() }
        }
        let ids = normal.compactMap { $0[kCGWindowNumber as String] as? Int }
        if let index = ids.firstIndex(of: id), index+1 >= ids.count || ids[index+1] != window.windowNumber {
            window.order(.below, relativeTo: id)
        }
        let dragging = application.isActive && NSEvent.pressedMouseButtons != 0
        if wasDragging && !dragging { needsMask = true }
        wasDragging = dragging
        if !dragging { inspect(visible: true) }
        if player.timeControlStatus == .paused { player.play() }
    }
}
