import Foundation
import CoreGraphics
import ImageIO

// Read only alpha from Herdr's own rendered frame. Its dimmed terminal fill has
// intermediate alpha, while empty gutters are clear and solid panels are opaque.
func terminalRects(_ url: URL) throws -> [CGRect] {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { throw Problem("Could not read the Herdr frame.") }
    let w = min(640, image.width)
    let h = max(1, w * image.height / image.width)
    var pixels = [UInt8](repeating: 0, count: w*h*2)
    try pixels.withUnsafeMutableBytes { memory in
        guard let ctx = CGContext(data: memory.baseAddress, width: w, height: h, bitsPerComponent: 8,
                                  bytesPerRow: w*2, space: CGColorSpaceCreateDeviceGray(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
            throw Problem("Could not read pane transparency.")
        }
        ctx.interpolationQuality = .none
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    }
    // Explicit cell backgrounds and letters can break up the fill. Its outer
    // padding normally connects the visible parts of each pane into one region.
    var mask = stride(from: 1, to: pixels.count, by: 2).map { (40...125).contains(pixels[$0]) }
    var regions: [CGRect] = []
    for start in mask.indices where mask[start] {
        var stack = [start], count = 0
        var left = start % w, right = left, top = start / w, bottom = top
        mask[start] = false
        while let pos = stack.popLast() {
            let x = pos % w, y = pos / w
            left = min(left,x); right = max(right,x); top = min(top,y); bottom = max(bottom,y)
            count += 1
            func visit(_ next: Int) {
                if mask[next] { mask[next] = false; stack.append(next) }
            }
            if x > 0 { visit(pos-1) }
            if x+1 < w { visit(pos+1) }
            if y > 0 { visit(pos-w) }
            if y+1 < h { visit(pos+w) }
        }
        if count >= 24 && right-left >= 5 && bottom-top >= 4 {
            regions.append(CGRect(x: CGFloat(left)/CGFloat(w), y: CGFloat(top)/CGFloat(h),
                                  width: CGFloat(right-left+1)/CGFloat(w), height: CGFloat(bottom-top+1)/CGFloat(h)))
        }
    }
    return regions
}
