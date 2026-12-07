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
print("Geometry expectations passed")

func windowOrder(_ ids: [Int]) -> PanelOrder {
    let rows = ids.map { id -> [String: Any] in
        [kCGWindowNumber as String: CGWindowID(id), kCGWindowLayer as String: id == 9 ? 3 : 0,
         kCGWindowOwnerPID as String: pid_t(id == 3 ? 300 : 100)]
    }
    return PanelOrder.resolve(windows: rows, terminal: 1, panel: 2) { $0 == 300 }
}
expect(windowOrder([1, 2]) == .floating, "A click that raises the terminal leaves its bar floating")
expect(windowOrder([9, 3, 2, 1]) == .floating, "Another session's bar and system overlays do not lower ours")
expect(windowOrder([2, 4, 1]) == .relative(alreadyPlaced: false), "A covering window comes above the bar")
expect(windowOrder([4, 2, 3, 1]) == .relative(alreadyPlaced: true), "Correctly placed sibling bars stay in order")
expect(windowOrder([4, 1, 2]) == .relative(alreadyPlaced: false), "Repair a raise behind another app")
expect(windowOrder([4, 2]) == .hidden, "A terminal that left the screen cannot have a floating panel")
expect(PanelOrder.resolve(windows: nil, terminal: 1, panel: 2) { _ in false } == .unavailable,
       "A failed WindowServer read reports an error distinct from an off-screen terminal")
print("Panel order expectations passed")

// Each lookup below is held open while events land, so every interleaving is
// forced in order rather than raced.
var tab = TabQuestion<String>()
let firstQuestion = tab.ask()
expect(firstQuestion != nil && tab.answer == nil, "With no answer yet, the first sample asks")
expect(tab.ask() == nil, "Questions run one at a time")
var stream = tab
var question = firstQuestion!
for n in 1...3 {
    stream.moved()
    expect(stream.land("tab \(n)", question: question), "An answer that ran behind an event still lands")
    guard let next = stream.ask() else { expect(false, "An answer that landed behind is asked again"); break }
    question = next
}
expect(stream.answer == "tab 3", "Events faster than lookups cannot keep the newest answer from landing")
expect(tab.land("tab 1", question: firstQuestion!) && !tab.behind && tab.ask() == nil,
       "An answer no event overtook settles the question")
tab.moved()
expect(tab.answer == "tab 1" && tab.behind, "An event leaves the answer standing until the next one lands")
let pending = tab.ask()!
expect(tab.recheck() == nil, "A poll during a lookup is answered by it")
tab.forget()
expect(!tab.land("old process", question: pending) && tab.answer == nil,
       "An answer about another process never lands")
expect(tab.recheck() != nil, "A poll asks when nothing is in flight")
print("Tab question expectations passed")
