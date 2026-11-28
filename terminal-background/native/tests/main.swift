import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
defer { try? FileManager.default.removeItem(at: dir) }

let original = Data("""
{"id":"root","type":"column","colors":{"accent":"#abcdef"},"background":"canvas","children":[
  {"id":"work","type":"column","background":"surface","children":[
    {"id":"term","type":"block","content":{"tab":"active","pane":{"background":{"image":"original.png"},"gap":12}}}]},
  {"id":"tabs","type":"block","content":{"mod":"tabs"}}]}
""".utf8)
let session = try Session.make(name: "custom", movie: "/clip.mov", original: original, base: "#102030")
let exact = try session.restored(session.glass)
precondition(exact == original)
var legacy = try object(JSONEncoder().encode(session))
legacy.removeValue(forKey: "count")
let previous = try JSONDecoder().decode(Session.self, from: JSONSerialization.data(withJSONObject: legacy))
precondition(previous.count == nil && previous.movie == session.movie)
var changed = try object(session.glass)
let children = changed["children"] as! [Object]
precondition(children[0]["background"] as? String == "#00000000")
precondition(children[1]["background"] as? String == "canvas")
changed["font_size"] = 19
changed["terminal_opacity"] = 0.5
let restored = try object(session.restored(JSONSerialization.data(withJSONObject: changed)))
var expected = try object(original)
expected["font_size"] = 19
expected["terminal_opacity"] = 0.5
precondition((restored as NSDictionary).isEqual(to: expected))

let bare = Data(#"{"id":"term","type":"block","content":{"tab":"active"}}"#.utf8)
let bareSession = try Session.make(name: "bare", movie: "/clip.mov", original: bare, base: "#102030")
var concurrent = try object(bareSession.glass)
concurrent["title"] = "New title"
let merged = try object(bareSession.restored(JSONSerialization.data(withJSONObject: concurrent)))
precondition(merged["colors"] == nil && (merged["content"] as? Object)?["pane"] == nil)
precondition(merged["title"] as? String == "New title")

var layoutWithFloat = try object(bare)
layoutWithFloat["floating"] = [["id": "sounds", "content": ["mod": "random-sounds"]]]
let beforeVideo = try JSONSerialization.data(withJSONObject: layoutWithFloat)
let files = ["/10 first.mov", "/2 second.mp4"]
let playlistLayout = try VideoSource.updating(.files(files), in: beforeVideo)
let playlistSession = try Session.make(name: "custom", movie: files[0], count: files.count,
                                       original: playlistLayout, base: "#102030")
let afterQuit = try playlistSession.restored(playlistSession.glass)
guard case .files(files)? = try VideoSource.saved(in: afterQuit) else {
    fatalError("Quitting should preserve the selected files in their original order.")
}
let folderPath = "/my video library"
let folderLayout = try VideoSource.updating(.folder(folderPath), in: afterQuit)
guard case .folder(folderPath)? = try VideoSource.saved(in: folderLayout) else {
    fatalError("Folder mode should remember the folder so the next session can rescan it.")
}
let afterStop = try VideoSource.updating(nil, in: folderLayout)
let cleared = try VideoSource.saved(in: afterStop)
let clearedLayout = try object(afterStop)
precondition(cleared == nil && (clearedLayout as NSDictionary).isEqual(to: layoutWithFloat))

// A wide opaque sidebar, two terminal surfaces, and a clear gutter.
let w = 100, h = 60
var rgba = [UInt8](repeating: 0, count: w*h*4)
for y in 0..<h {
    for x in 0..<w {
        let terminal = (20..<50).contains(x) || (55..<95).contains(x)
        rgba[(y*w+x)*4+3] = x < 15 ? 255 : (terminal && (8..<48).contains(y) ? 72 : 0)
    }
}
let image = CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: w*4,
                    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue),
                    provider: CGDataProvider(data: Data(rgba) as CFData)!, decode: nil, shouldInterpolate: false, intent: .defaultIntent)!
let png = dir.appendingPathComponent("geometry.png")
let out = CGImageDestinationCreateWithURL(png as CFURL, UTType.png.identifier as CFString, 1, nil)!
CGImageDestinationAddImage(out, image, nil)
precondition(CGImageDestinationFinalize(out))
let rects = try terminalRects(png)
precondition(rects.count == 2 && abs(rects[0].minX-0.20) < 0.001 && abs(rects[1].minX-0.55) < 0.001)
precondition(abs(rects[0].minY-8.0/60) < 0.001 && abs(rects[1].height-40.0/60) < 0.001)

let folder = dir.appendingPathComponent("videos")
try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
for name in ["10 end.M4V", "2 start.mov", ".hidden.mp4", "notes.txt"] {
    try Data().write(to: folder.appendingPathComponent(name))
}
try FileManager.default.createDirectory(at: folder.appendingPathComponent("nested.mp4"), withIntermediateDirectories: true)
let ordered = try videosInFolder(folder.path).map { URL(fileURLWithPath: $0).lastPathComponent }
precondition(ordered == ["2 start.mov", "10 end.M4V"])
// Swiping into the overview, waiting there, clicking a thumbnail, and returning
// never changes the underlying panel frame. A subsequent real resize still works.
var placement = WindowPlacement()
let full = CGRect(x: 95, y: 37, width: 1280, height: 821)
let thumb = CGRect(x: 309, y: 486, width: 565, height: 363)
let placed = Data([1])
precondition(placement.update(observed: full, savedPlacement: placed, mouseDown: false) == full)
for down in [false, false, true, false] {
    precondition(placement.update(observed: thumb, savedPlacement: placed, mouseDown: down) == full)
}
precondition(placement.update(observed: full, savedPlacement: placed, mouseDown: false) == full)
let resized = CGRect(x: 100, y: 40, width: 1000, height: 680)
precondition(placement.update(observed: resized, savedPlacement: Data([2]), mouseDown: false) == resized)
print("Layout restoration, saved video sources, masking, library ordering, and Mission Control placement passed.")
