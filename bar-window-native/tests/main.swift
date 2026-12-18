import CoreGraphics
import Foundation

func expect(_ condition: @autoclosure () -> Bool, _ explanation: String) {
    if !condition() { fputs("\(explanation)\n", stderr); exit(1) }
}

// The first interrupt can just clear a draft. Only the observed exit ends
// the sequence, regardless of how many interrupts the session took.
var events: [String] = []
try interruptClaude(running: { events.count < 6 },
                    interrupt: { events.append("Ctrl+C") },
                    wait: { events.append("wait") }, expired: { false })
expect(events == ["Ctrl+C", "wait", "Ctrl+C", "wait", "Ctrl+C", "wait"],
       "Interrupt immediately, repeat while Claude runs, and stop on exit")
var interrupts = 0
do {
    try interruptClaude(running: { true }, interrupt: { interrupts += 1 },
                        wait: {}, expired: { interrupts == 2 })
    expect(false, "An unresponsive session must not proceed to relaunch")
} catch is LocationFailure {
    expect(interrupts == 2, "The deadline ends the interrupt loop")
}

// Exercise the display decision without opening a window.
expect(!TestDisplay.isEnabled([:]), "Ordinary runs must leave the desktop alone")
expect(!TestDisplay.isEnabled(["CI": "true", "CANDYBAR_TEST_PANEL_BINARY": "/tmp/panel",
                               "GITHUB_ACTIONS": "true", "RUNNER_ENVIRONMENT": "github-hosted"]),
       "Runner metadata and a prebuilt helper cannot opt in to visible tests")
expect(!TestDisplay.isEnabled(["CANDYBAR_VISIBLE_PANEL_TESTS": "0"]), "A disabled opt-in stays off")
expect(TestDisplay.isEnabled(["CANDYBAR_VISIBLE_PANEL_TESTS": "1"]), "The local suite can open windows")

let first = CGRect(x: -1000, y: 160, width: 9.5, height: 17)
let view = CGRect(x: -1005, y: 159, width: 771, height: 410)
let size = first.size
let onConsole: [String: Any] = [kCGSessionOnConsoleKey: true]
expect(SessionLockState.parse(session: onConsole) == .unlocked,
       "The public on-console flag identifies an unlocked session when the private lock flag is absent")
expect(SessionLockState.parse(session: [
    kCGSessionOnConsoleKey: true,
    "CGSSessionScreenIsLocked": true
]) == .locked, "A locked session remains hidden")
expect(SessionLockState.parse(session: [
    kCGSessionOnConsoleKey: true,
    "CGSSessionScreenIsLocked": false
]) == .unlocked, "A false lock flag on the console is unlocked")
expect(SessionLockState.parse(session: [
    kCGSessionOnConsoleKey: true,
    "CGSSessionScreenIsLocked": "true"
]) == .unknown, "A malformed lock flag cannot authorize a visible panel")
expect(SessionLockState.parse(session: [
    kCGSessionOnConsoleKey: false
]) == .unknown, "A session that is not on the console cannot authorize a visible panel")
expect(SessionLockState.parse(session: nil) == .unknown,
       "A missing WindowServer session cannot authorize a visible panel")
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
struct Refused: Error {}
private let open = Moment(now: 100, sessionLock: .unlocked)
func tabNamed(_ name: String) -> Result<String, Error> { .success(name) }
var tab = TabQuestion<String>()
func shown() -> String? { try? tab.answer?.get() }
expect(tab.moved(at: open) == nil && tab.poll(at: open) == nil, "Nothing is asked before a terminal process is attached")
let firstQuestion = tab.attach(100, at: open)
expect(firstQuestion?.process == 100 && tab.answer == nil, "Attaching asks which tab holds the tty")
expect(tab.attach(100, at: open) == nil && tab.moved(at: open) == nil, "Lookups run one at a time")
expect(tab.poll(at: open) == nil, "Before the first answer there is nothing to recheck")
var question = firstQuestion!
for n in 1...3 {
    _ = tab.moved(at: open)
    guard case let .landed(next?) = tab.land(tabNamed("tab \(n)"), for: question, at: open) else {
        expect(false, "An answer that ran behind an event is asked again at once"); break
    }
    expect(shown() == "tab \(n)", "Events faster than lookups cannot keep the newest answer from landing")
    question = next
}
expect(tab.land(tabNamed("tab 4"), for: question, at: open) == .landed(next: nil),
       "An answer no event overtook settles the question")
expect(tab.attach(100, at: open) == nil, "A settled answer asks nothing of the next sample")
let polled = tab.moved(at: open)
expect(polled != nil && shown() == "tab 4", "An event asks again and leaves the answer standing")
expect(tab.poll(at: open) == nil && tab.land(tabNamed("tab 5"), for: polled!, at: open) == .landed(next: nil),
       "A poll during a lookup is answered by it, so polls never queue lookups end to end")
let locked = Moment(now: 101, sessionLock: .locked)
expect(tab.moved(at: locked) == nil && tab.poll(at: locked) == nil, "Nothing is asked while the screen is locked")
let unknown = Moment(now: 101.5, sessionLock: .unknown)
expect(tab.moved(at: unknown) == nil && tab.poll(at: unknown) == nil, "Unknown lock state never authorizes a terminal lookup")
let unlocked = tab.moved(at: Moment(now: 102, sessionLock: .unlocked))
expect(unlocked != nil && shown() == "tab 5", "The unlock asks what is owed")
expect(tab.land(.failure(Refused()), for: unlocked!, at: Moment(now: 103, sessionLock: .unlocked)) == .landed(next: nil),
       "A failed answer lands like any other")
expect(tab.poll(at: Moment(now: 107, sessionLock: .unlocked)) == nil, "Polls rest after a failed lookup")
let retried = tab.moved(at: Moment(now: 104, sessionLock: .unlocked))
expect(retried != nil, "An event retries a failed lookup at once")
expect(tab.land(tabNamed("tab 6"), for: retried!, at: Moment(now: 105, sessionLock: .unlocked)) == .landed(next: nil),
       "A retried answer lands")
let pending = tab.poll(at: Moment(now: 105.5, sessionLock: .unlocked))
expect(pending != nil, "An answer that lands ends the rest")
let fresh = tab.attach(200, at: open)
expect(fresh?.process == 200 && tab.answer == nil, "A new terminal process forgets the last one's answer and asks")
expect(tab.land(tabNamed("old process"), for: pending!, at: open) == .dropped && tab.answer == nil,
       "An answer asked of another process never lands")
expect(tab.land(tabNamed("new"), for: fresh!, at: open) == .landed(next: nil) && tab.poll(at: open) != nil,
       "A poll rechecks a settled answer")
tab.detach()
expect(tab.moved(at: open) == nil && tab.answer == nil, "A detached tab asks nothing")
let beforeRelaunch = tab.attach(200, at: open)!
tab.detach()
let relaunched = tab.attach(200, at: open)
expect(relaunched != nil && tab.land(tabNamed("stale"), for: beforeRelaunch, at: open) == .dropped,
       "An answer asked before a detach never lands, even from a process with the same pid")
print("Tab question expectations passed")

// Ranges reported by Accessibility count UTF-16 units. The two printed
// endpoints may have any number of menu or reserved rows between them.
let marks = WindowStatusline(pid: 42, poll: "\u{034f}\u{17b4}", juiced: "\u{034f}\u{17b5}",
                             end: "\u{034f}\u{034f}", onePoll: "a", oneJuiced: "b")
let directText = "🍫 ⠀" + marks.poll + "\n👋\n✱" + marks.end
let direct = marks.printed(in: directText as NSString) { offset in
    [4: 18, 11: 20][offset]
}
expect(direct == WindowPrinted(via: .poll, top: 18, rows: 3), "Use AX rows of the two printed edges")
expect(marks.printed(in: "✱b", row: { _ in 9 }) == WindowPrinted(via: .juiced, top: 9, rows: 1),
       "A single printed Juiced row carries both edges")
expect(marks.printed(in: marks.poll as NSString, row: { _ in 11 }) == nil,
       "A partial redraw has no placement")
expect(marks.printed(in: "other window", row: { _ in 11 }) == nil, "Another terminal cannot supply this footer")
