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

enum GridMeasurement: Equatable {
    case remeasuring(String)
    case measured(CellGrid)
    case unavailable(String)
}

// [LAW:types-are-the-program] Docking requires a window; only the inset
// placement requires the text grid. Losing the latter cannot erase the former.
// `frontmost` is whether no other window of the terminal's layer is in front of
// it: stacking is an observed fact, because the floating level it selects is
// held by the WindowServer and only a report that it changed can end it.
enum TerminalObservation: Equatable {
    case locating
    case visible(window: UInt32, frame: CGRect, grid: GridMeasurement, frontmost: Bool)
    case hidden(String)
    case unavailable(String)
}

// [LAW:types-are-the-program] Where the bar stands among the windows. Over the
// frontmost terminal it holds the floating level, which the WindowServer keeps
// through a click that re-orders windows without telling this process; a
// one-shot order is undone by that click and nothing observes it. Behind
// another window it sits at the normal level just over its terminal, because
// the floating level would draw it over that window too.
enum Stacking: Equatable {
    case hidden
    case floating
    case aboveTerminal
}

func stacking(presented: Bool, frontmost: Bool) -> Stacking {
    if !presented { return .hidden }
    return frontmost ? .floating : .aboveTerminal
}

// One window in the WindowServer's list, as the bar reads it. The owner's name
// is optional in that list; its pid and layer are not.
struct WindowRow: Equatable {
    let pid: pid_t
    let owner: String?
    let layer: Int
}

// [LAW:parse-dont-validate] The WindowServer's rows, parsed where they are
// read. A row that cannot say whose window it is or which layer it is in has no
// answer to give, so the list fails as a whole rather than counting it as in
// front or behind by default.
func windowRows(_ rows: [[String: Any]]) -> [WindowRow]? {
    var parsed: [WindowRow] = []
    for row in rows {
        guard let pid = row[kCGWindowOwnerPID as String] as? pid_t,
              let layer = row[kCGWindowLayer as String] as? Int else { return nil }
        parsed.append(WindowRow(pid: pid, owner: row[kCGWindowOwnerName as String] as? String, layer: layer))
    }
    return parsed
}

// Whether no other window of the terminal's layer is in front of it. Terminals
// live in layer zero, so menus, the Dock and floating windows are not in front
// of one. A bar is not in front of its terminal, and there is one helper per
// session, so another session's bar over the same terminal is a bar too: a
// bar is a window of this helper's process or of one running its program.
func frontmost(windowsAbove rows: [WindowRow], ownPID: pid_t, ownName: String) -> Bool {
    !rows.contains { $0.layer == 0 && $0.pid != ownPID && $0.owner != ownName }
}

// All rectangles are in WindowServer points. A full-width footer can be
// covered by two displays even when neither display contains it alone.
func dockedFrame(window: CGRect, height: CGFloat, screens: [CGRect]) -> CGRect? {
    let visible = screens.compactMap { screen -> (CGRect, CGFloat)? in
        let part = screen.intersection(window)
        return part.isEmpty ? nil : (screen, part.width * part.height)
    }
    guard height > 0, let anchor = visible.max(by: { $0.1 < $1.1 })?.0 else { return nil }
    let below = CGRect(x: window.minX, y: window.maxY, width: window.width, height: height)
    let pieces = screens.map { $0.intersection(below) }.filter { !$0.isEmpty }
    let edges = Set([below.minY, below.maxY] + pieces.flatMap { [$0.minY, $0.maxY] }).sorted()
    let covered = zip(edges, edges.dropFirst()).allSatisfy { low, high in
        let spans = pieces.filter { $0.minY <= low && $0.maxY >= high }.sorted { $0.minX < $1.minX }
        var right = below.minX
        for span in spans {
            if span.minX > right { return false }
            right = max(right, span.maxX)
        }
        return right >= below.maxX
    }
    if covered { return below }
    return CGRect(x: window.minX, y: min(window.maxY, anchor.maxY) - height,
                  width: window.width, height: height)
}
