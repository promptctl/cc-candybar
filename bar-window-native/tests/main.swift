import CoreGraphics
import Foundation

func expect(_ condition: @autoclosure () -> Bool, _ explanation: String) {
    if !condition() { fputs("\(explanation)\n", stderr); exit(1) }
}

let first = CGRect(x: -1000, y: 160, width: 9.5, height: 17)
let view = CGRect(x: -1005, y: 159, width: 771, height: 410)
let size = first.size
let empty = CellGrid.measure(viewport: view, columns: 80, rows: 24, ttyCell: size) { _ in first }
expect(empty?.firstCell == first, "A blank line retains the terminal's measured cell size")
expect(empty?.frame(column: 2, row: 22, width: 32, height: 2) ==
       CGRect(x: -981, y: 534, width: 304, height: 34), "Inset offsets are terminal cells on the owning display")
expect(empty?.frame(column: 79, row: 0, width: 2, height: 1) == nil, "Reject a rectangle outside the terminal")
let wide = CGRect(origin: first.origin, size: CGSize(width: 19, height: 17))
expect(CellGrid.measure(viewport: view, columns: 80, rows: 24, ttyCell: size) { _ in wide } == empty,
       "A wide glyph covers two cells")
expect(CellGrid.measure(viewport: view, columns: 80, rows: 24, ttyCell: CGSize(width: 12, height: 17)) { _ in first } == nil,
       "Reject a cell size contradicted by the tty")
expect(CellGrid.measure(viewport: view, columns: 80, rows: 24, ttyCell: size) { _ in first.offsetBy(dx: 0, dy: -34) } == nil,
       "A scrollback character above the clipped viewport cannot locate row zero")
expect(CellGrid.measure(viewport: view, columns: 80, rows: 24, ttyCell: nil) { point in
    point.x < first.maxX ? first : first.offsetBy(dx: first.width, dy: 0)
} == empty, "Two neighboring AX cells can witness size without pixel metrics")
expect(CellGrid.measure(viewport: view, columns: 80, rows: 24, ttyCell: nil) { _ in first } == nil,
       "Without a tty measurement or two adjacent cells, explain the ambiguity")
let viewport = CGRect(x: -25, y: 32, width: 402, height: 303)
let pixels = CGSize(width: 804, height: 606)
let integral = estimatedGrid(in: viewport, pixels: pixels, scale: 2, columns: 80, rows: 30)
expect(integral?.firstCell == CGRect(x: -25, y: 32, width: 5, height: 10),
       "An incomplete final cell must not change the backing-pixel pitch")
let padded = estimatedGrid(in: viewport.insetBy(dx: -7, dy: -5), pixels: pixels, scale: 2, columns: 80, rows: 30)
expect(padded?.frame(column: 41, row: 28, width: 39, height: 2) ==
       CGRect(x: 180, y: 312, width: 195, height: 20), "A padded viewport places the right tmux pane at its split")
expect(estimatedGrid(in: viewport.insetBy(dx: 1, dy: 0), pixels: pixels, scale: 2, columns: 80, rows: 30) == nil,
       "A tty larger than its viewport cannot place a bar")
let wezWindow = CGRect(x: 469, y: 157, width: 574, height: 453)
let wezSize = WezPaneSize(cols: 80, rows: 24, pixel_width: 1120, pixel_height: 768)
if case let .measured(grid) = wezSize.measure(in: wezWindow, scale: 2, columns: 80, rows: 24) {
    expect(grid.frame(column: 41, row: 22, width: 39, height: 2) == CGRect(x: 763, y: 570, width: 273, height: 32),
           "WezTerm uses the measured pane pixels and bottom inset below a decorated title bar")
} else { expect(false, "The observed stable WezTerm dimensions must resolve") }
if case .remeasuring = wezSize.measure(in: wezWindow, scale: 2, columns: 80, rows: 23) { }
else { expect(false, "A resize must invalidate old WezTerm pane dimensions") }
let snapshot = WindowGridSnapshot(frame: viewport, measurement: .measured(integral!))
expect(snapshot.measure(frame: viewport, columns: 80, rows: 30) == .measured(integral!), "A stable grid remains measured")
if case .measured = snapshot.measure(frame: viewport.offsetBy(dx: 1, dy: 0), columns: 80, rows: 30) {
    expect(false, "A moved window cannot consume a stale absolute terminal grid")
}
if case .measured = snapshot.measure(frame: viewport, columns: 80, rows: 29) {
    expect(false, "An asynchronously resized tty cannot consume its old grid")
}
let left = CGRect(x: -1200, y: 0, width: 1200, height: 800)
let right = CGRect(x: 0, y: 0, width: 1400, height: 900)
let crossing = CGRect(x: -200, y: 100, width: 600, height: 500)
expect(dockedFrame(window: crossing, height: 22, screens: [left, right]) ==
       CGRect(x: -200, y: 600, width: 600, height: 22), "Dock below a terminal spanning adjoining displays")
expect(dockedFrame(window: right, height: 22, screens: [right]) ==
       CGRect(x: 0, y: 878, width: 1400, height: 22), "Keep a full-screen terminal's footer visible")
expect(dockedFrame(window: crossing, height: 22, screens: [left.offsetBy(dx: -50, dy: 0), right]) ==
       CGRect(x: -200, y: 578, width: 600, height: 22), "A display gap cannot cover the footer")
expect(dockedFrame(window: crossing, height: 22, screens: [right.offsetBy(dx: 2000, dy: 0)]) == nil,
       "Hide after the terminal's display is removed")
expect(stacking(presented: true, frontmost: true) == .floating,
       "A click into the front terminal cannot raise it over the bar")
expect(stacking(presented: true, frontmost: false) == .aboveTerminal,
       "Behind another window the bar sits just over its terminal, not over that window")
expect(stacking(presented: false, frontmost: true) == .hidden,
       "Nothing shows before the first presented frame")
let ours: pid_t = 100
let called = "cc-candybar-window"
func windowRow(layer: Int, pid: pid_t, owner: String? = "Safari") -> [String: Any] {
    var row: [String: Any] = [kCGWindowLayer as String: layer, kCGWindowOwnerPID as String: pid]
    row[kCGWindowOwnerName as String] = owner
    return row
}
func front(_ rows: [[String: Any]]) -> Bool {
    guard let parsed = windowRows(rows) else { fputs("The rows did not parse\n", stderr); exit(1) }
    return frontmost(windowsAbove: parsed, ownPID: ours, ownName: called)
}
expect(front([]), "Nothing in front of a terminal is the front")
expect(!front([windowRow(layer: 0, pid: 7)]),
       "Another window of the terminal's layer in front puts the bar behind it")
expect(front([windowRow(layer: 3, pid: 7), windowRow(layer: 25, pid: 8)]),
       "Menus and floating windows are not in the terminal's layer")
expect(front([windowRow(layer: 0, pid: ours)]),
       "The bar's own window is not in front of its terminal")
expect(front([windowRow(layer: 0, pid: 201, owner: called)]),
       "Another session's bar over the same terminal is not in front of it")
expect(!front([windowRow(layer: 0, pid: 7, owner: nil)]),
       "A window that names no owner is not a bar")
expect(windowRows([[kCGWindowOwnerPID as String: pid_t(7)]]) == nil,
       "A row that names no layer is not read as in front or behind")
expect(windowRows([[kCGWindowLayer as String: 0]]) == nil,
       "A row that names no pid is not read as in front or behind")
print("Geometry expectations passed")
