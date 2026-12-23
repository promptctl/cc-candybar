import CoreGraphics
import Foundation

// [LAW:one-source-of-truth] AX, WindowServer and tmux all locate things from
// the top left. Stay in those points until the NSPanel boundary.
struct CellGrid: Equatable {
    let firstCell: CGRect
    let columns: Int
    let rows: Int

    func frame(column: Int, row: Int, width: Int, height: Int) -> CGRect? {
        guard column >= 0, row >= 0, width > 0, height > 0,
              column <= columns - width, row <= rows - height else { return nil }
        return CGRect(x: firstCell.minX + CGFloat(column) * firstCell.width,
                      y: firstCell.minY + CGFloat(row) * firstCell.height,
                      width: CGFloat(width) * firstCell.width,
                      height: CGFloat(height) * firstCell.height)
    }

    // A cell's box comes from the terminal's own layout. Padding, scrollbars
    // and split dividers are outside the grid; dividing the view includes them.
    static func measure(viewport: CGRect, columns: Int, rows: Int, ttyCell: CGSize?,
                        cellAt: (CGPoint) -> CGRect?) -> CellGrid? {
        guard columns > 0, rows > 0, !viewport.isEmpty, !viewport.isInfinite else { return nil }
        // Ask for the clipped top-left character. In an empty line iTerm
        // returns a newline's box; it still starts at column zero. Asking to
        // its right can return a character on the following line.
        let lineHeight = ttyCell?.height ?? viewport.height / CGFloat(rows)
        let probe = CGPoint(x: viewport.minX + 0.25, y: viewport.minY + lineHeight / 2)
        guard let glyph = cellAt(probe), glyph.width > 0, glyph.height > 0 else { return nil }
        let size: CGSize
        if let cell = ttyCell {
            // TIOCGWINSZ measures pixels for the entire tty; conversion to
            // points can round by one pixel over the entire row or column.
            let span = (glyph.width / cell.width).rounded()
            guard (1...2).contains(span), abs(glyph.width - span * cell.width) < 1,
                  abs(glyph.height - cell.height) < 1 else { return nil }
            size = CGSize(width: glyph.width / span, height: glyph.height)
        } else {
            let next = cellAt(CGPoint(x: glyph.maxX + glyph.width / 2, y: glyph.midY))
            guard let next, abs(next.minX - glyph.maxX) <= 1,
                  next.minY == glyph.minY, next.width == glyph.width else { return nil }
            size = glyph.size
        }
        let grid = CellGrid(firstCell: CGRect(origin: glyph.origin, size: size), columns: columns, rows: rows)
        guard let full = grid.frame(column: 0, row: 0, width: columns, height: rows),
              viewport.insetBy(dx: -0.5, dy: -0.5).contains(full) else { return nil }
        return grid
    }
}

// Why a tab scrolled back shows no bar.
let scrolledBack = "The terminal is showing scrollback"

enum GridMeasurement: Equatable {
    case remeasuring(String)
    case measured(CellGrid)
    // The person scrolled the tab back: its rows are out of view, which is
    // not a failure the person must act on.
    case history
    case unavailable(String)
}

enum KeyboardFocus: Equatable {
    case focused, elsewhere, unknown
}

// [LAW:effects-at-boundaries] The reading of the keyboard watch's
// Accessibility facts: whether keyboard focus is in the focused tab's text,
// shown elsewhere, or not something Accessibility can show here. Only
// `focused` is evidence that the person is typing into the tab.
// `focusedWindowIsTarget` is nil when Accessibility cannot name the tab's
// window. Focus in the window's text counts only for a tab of one split the
// keyboard may be in, since several splits share one window.
func keyboardFocus(frontmost: Bool, splits: Int, focusedWindowIsTarget: Bool?,
                   focusedIsText: Bool) -> KeyboardFocus {
    guard frontmost else { return .elsewhere }
    guard let focusedWindowIsTarget else { return .unknown }
    guard focusedWindowIsTarget else { return .elsewhere }
    return splits == 1 && focusedIsText ? .focused : .unknown
}

// Terminal visibility and the availability of a measured cell grid are separate observations.
enum TerminalObservation: Equatable {
    case locating
    case visible(window: UInt32, frame: CGRect, grid: GridMeasurement)
    case hidden(String)
    case unavailable(String)

    // Whether the tab's cell grid is measured: what its screen's marks are
    // read against.
    var measured: Bool {
        if case .visible(_, _, .measured) = self { return true }
        return false
    }
}
