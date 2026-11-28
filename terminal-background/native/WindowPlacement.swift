import Foundation

/// WindowServer reports animated thumbnail bounds during Mission Control. Herdr
/// writes window.json only for real placement changes, after a move or resize.
struct WindowPlacement {
    private var bounds: CGRect?
    private var saved: Data?
    private var mouseWasDown = false
    private var followingDrag = false

    mutating func update(observed: CGRect, savedPlacement: Data?, mouseDown: Bool) -> CGRect {
        if mouseDown && !mouseWasDown {
            // A click on a thumbnail must not start a window drag.
            followingDrag = bounds.map { $0.insetBy(dx: -3, dy: -3).contains(observed) &&
                                         observed.insetBy(dx: -3, dy: -3).contains($0) } ?? false
        }
        mouseWasDown = mouseDown
        let changed = savedPlacement != nil && savedPlacement != saved
        if let savedPlacement { saved = savedPlacement }
        if bounds == nil || changed || (mouseDown && followingDrag) { bounds = observed }
        return bounds ?? observed
    }
}
