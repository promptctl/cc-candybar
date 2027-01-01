import AppKit
import Foundation
import Metal
import WebKit

func expect(_ condition: @autoclosure () -> Bool, _ explanation: String) {
    if !condition() { fputs("\(explanation)\n", stderr); exit(1) }
}

do {
    var output = RendererOutputBuffer()
    try output.append(Data([0, 1, 2, 3, 4, 5, 6, 7]))
    output.discardWritten(3)
    try output.append(Data([8, 9, 10]))
    output.discardWritten(3)
    expect(Array(output.bytes) == [6, 7, 8, 9, 10], "A partial write leaves unsent bytes in order")
    expect(output.bytes.startIndex == 0, "A continuously backlogged socket releases the written prefix")
    output.discardWritten(1)
    output.discardWritten(4)
    expect(output.bytes.isEmpty && output.bytes.startIndex == 0, "A drained socket releases its entire queue")
}

do {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .zero, styleMask: .borderless, backing: .buffered, defer: true)
    let center = NotificationCenter()
    let notification = NSWindow.didChangeOcclusionStateNotification
    for initial in [true, false] {
        var exposed = initial
        var reports = [Bool]()
        var replies = [() -> Void]()
        var watch: PanelExposureWatch? = PanelExposureWatch(window: window, center: center, read: { exposed }) {
            reports.append($0)
            replies.append($1)
        }
        watch?.update()
        expect(reports == [initial], "A ready document hears its initial exposure")

        for value in [!initial, initial, !initial] {
            exposed = value
            center.post(name: notification, object: window)
        }
        expect(reports == [initial], "A pending exposure reply admits no other report")
        let first = replies.removeFirst()
        first()
        expect(reports == [initial, !initial], "The next report holds the latest exposure")
        let second = replies.removeFirst()
        second()
        center.post(name: notification, object: window)
        expect(reports == [initial, !initial], "An unchanged exposure does not send again")

        exposed = initial
        center.post(name: notification, object: window)
        exposed = !initial
        center.post(name: notification, object: window)
        let last = replies.removeFirst()
        watch = nil
        last()
        center.post(name: notification, object: window)
        expect(reports == [initial, !initial, initial], "An exposure reply cannot reach a departed document")
    }
}

do {
    var upload = URLRequest(url: URL(string: "candybar-frame://panel/new/2/2/3.5/-8/1/1")!)
    upload.httpMethod = "POST"
    upload.httpBody = Data([255,0,0,255, 0,255,0,255, 0,0,255,255, 80,60,40,90])
    guard let image = CanvasFrame(upload, token: "new") else { fatalError("Valid canvas upload refused") }
    expect(CanvasFrame(upload, token: "old") == nil, "A frame cannot enter a replacement playback")
    upload.httpBody = Data(count: 15)
    expect(CanvasFrame(upload, token: "new") == nil, "A truncated raster must never reach the GPU")
    let bounds = CGRect(x: 0, y: 0, width: 400, height: 40)
    expect(image.placement(in: bounds, flipped: true) == CGRect(x: 3.5, y: -8, width: 1, height: 1),
           "Use the scrolled CSS box without scaling its origin or shrinking to fit")
    expect(image.placement(in: bounds, flipped: false).minY == 47, "AppKit coordinates start at the bottom")
    // Read a shared texture directly on Apple silicon. No window or display is needed.
    if let device = MTLCreateSystemDefaultDevice(), device.hasUnifiedMemory {
        guard let copy = CanvasCopy.shared else { fatalError("The canvas shader failed to compile") }
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm,
                                                                 width: 2, height: 2, mipmapped: false)
        descriptor.storageMode = .shared
        descriptor.usage = .renderTarget
        let texture = copy.queue.device.makeTexture(descriptor: descriptor)!
        let command = copy.encode(image, into: texture)!
        command.commit()
        command.waitUntilCompleted()
        var bgra = [UInt8](repeating: 0, count: 16)
        texture.getBytes(&bgra, bytesPerRow: 8, from: MTLRegionMake2D(0, 0, 2, 2), mipmapLevel: 0)
        expect(bgra == [255,0,0,255, 40,60,80,90, 0,0,255,255, 0,255,0,255],
               "WebGL bottom-up RGBA must reach Metal as top-down BGRA with alpha intact")
    }
}

#if SHATTER_TIMING
// Retire the layer before the last callbacks, then finish frames out of order.
func delayedPresentations() -> URL {
    var log: CanvasTiming? = CanvasTiming(UUID().uuidString)
    let file = log!.file
    let first = log!.record(.init(link: 1, deadline: 7, target: 8, requested: 2, received: 3, submitted: 4, elapsed: 0))
    let second = log!.record(.init(link: 9, deadline: 15, target: 16, requested: 10, received: 11, submitted: 12, elapsed: 8))
    log = nil
    second { $0.presented = 16 }
    first { $0.scheduled = 5; $0.gpuStart = 5.5; $0.gpuEnd = 6 }
    second { $0.scheduled = 13; $0.gpuStart = 13.5; $0.gpuEnd = 14 }
    expect(!FileManager.default.fileExists(atPath: file.path), "Wait for the final presentation callback")
    first { $0.presented = 0 }
    return file
}
do {
    let file = delayedPresentations()
    defer { try? FileManager.default.removeItem(at: file) }
    let rows = try String(contentsOf: file, encoding: .utf8).split(separator: "\n")
    expect(rows == ["link,deadline,target,requested,received,submitted,scheduled,gpuStart,gpuEnd,presented,elapsedMs",
                    "1.0,7.0,8.0,2.0,3.0,4.0,5.0,5.5,6.0,0.0,0.0",
                    "9.0,15.0,16.0,10.0,11.0,12.0,13.0,13.5,14.0,16.0,8.0"],
           "Metal deadlines and GPU times must stay with the right frame, even when skipped")
}
#endif

do {
    var expire: (() -> Void)?
    let drain = DrawableDrain { expire = $0 }
    let first = drain.submit()!
    let last = drain.submit()!
    var completions = 0
    drain.drain { completions += 1 }
    drain.settled(last)
    expect(completions == 0, "The last completion may arrive with an older drawable still outstanding")
    expect(drain.submit() == nil, "Draining closes submission to that playback")
    drain.settled(first)
    expire?()
    expect(completions == 1, "A drained playback releases its reply once")

    let interrupted = DrawableDrain { expire = $0 }
    let pending = interrupted.submit()!
    interrupted.drain { completions += 1 }
    interrupted.cancel()
    interrupted.settled(pending)
    expect(completions == 2, "Occlusion releases a waiter even before Metal settles")

    let missing = DrawableDrain { expire = $0 }
    let unreported = missing.submit()!
    missing.drain { completions += 1 }
    expire?()
    missing.settled(unreported)
    expect(completions == 3 && missing.submit() == nil,
           "A missing callback gives control back without making a late reply twice")
}

do {
    var playback = MetalPlaybackClock()
    expect(playback.elapsed(at: 1) == 0, "The first drawable holds the prepared pose")
    playback.presented(at: 0)
    expect(playback.elapsed(at: 1.125) == 0, "Discarded drawables do not start motion")
    playback.presented(at: 2.5)
    expect(playback.elapsed(at: 3) == 0, "The first target after presentation establishes the origin")
    playback.presented(at: 3.05)
    expect(playback.elapsed(at: 3.125) == 125, "Later presentations cannot reset elapsed time")

    var unavailable = MetalPlaybackClock()
    expect(unavailable.elapsed(at: 1) == 0 && unavailable.elapsed(at: 1.5) == nil,
           "A surface that cannot display its first pose yields to WebKit")
}

// A hidden view will never refresh. Removing its document must settle
// the outstanding reply immediately, even without a run-loop turn.
if #available(macOS 14.0, *) {
    let view = NSView(frame: .zero)
    let frames = PanelRefresh(displayLink: view.displayLink)
    var replies = [Double?]()
    frames.next { replies.append($0) }
    expect(replies.isEmpty, "Subscribing cannot manufacture a display time")
    frames.present(8)
    frames.present(16)
    frames.next { replies.append($0) }
    expect(replies == [8, 16], "A refresh during a draw is still available on completion")
    frames.present(25)
    frames.present(33)
    frames.next { replies.append($0) }
    frames.next { replies.append($0) }
    expect(replies == [8, 16, 33], "Only the newest missed opportunity survives a long draw")
    frames.stop()
    frames.present(41)
    frames.stop()
    expect(replies == [8, 16, 33, nil], "A hidden panel settles its one outstanding frame on departure")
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

// [LAW:effects-at-boundaries] Exercise the actual test observer with a
// plausible viewer before it can reach terminal discovery or placement.
do {
    _ = try noTerminal(42, "/dev/ttys001", .tmux) { _ in
        fatalError("A test renderer emitted a terminal observation")
    }
    fatalError("A test renderer acquired a terminal observer")
} catch is LocationFailure {}

// The TypeScript consumer sends this same set of commands.
let probes = try JSONDecoder().decode([Probe].self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
expect(probes.map { $0.id } == (1...9).map(String.init), "Probe identities survive the wire")
expect(probes.map { $0.request } == [
    .opener("alpha", script: "return marker"),
    .show("alpha", frame: ProbeFrame(x: 40, y: 300, width: 640, height: 24)), .children,
    .acceptsInput("alpha"), .blockPaint("alpha"), .hide("alpha"), .failChild("beta"),
    .window, .hit(x: 52.5, y: 312)
], "The native probe decodes every client operation")
for invalid in [
    #"{"id":"1","operation":"opener","marker":"alpha"}"#,
    #"{"id":"1","operation":"failChild","marker":"alpha","script":"ignored"}"#,
    #"{"id":"1","operation":"show"}"#,
    #"{"id":"1","operation":"show","marker":"alpha"}"#,
    #"{"id":"1","operation":"hide","marker":"alpha","frame":{"x":0,"y":0,"width":1,"height":1}}"#,
    #"{"id":"1","operation":"hit","x":1}"#,
    #"{"id":"1","operation":"unknown"}"#
] {
    expect((try? JSONDecoder().decode(Probe.self, from: Data(invalid.utf8))) == nil, "Invalid probe accepted: " + invalid)
}

// [LAW:no-ambient-temporal-coupling] The display shows one attachment. Its
// release takes the picture off the screen and the document out of the window
// before the detach is answered, and a release by anyone else touches nothing.
do {
    final class Log { var lines: [String] = [] }
    final class Session: DisplayClaimant {
        let name: String, log: Log
        init(_ name: String, _ log: Log) { self.name = name; self.log = log }
        func state(_ report: PanelPresence) { log.lines.append(name + ": " + report.message.reason) }
        func realign() { log.lines.append(name + " realigns") }
    }
    // A window that records what the display does to it, and holds no document.
    final class Window: DisplayWindow {
        let log: Log
        init(_ log: Log) { self.log = log }
        var document: WKWebView? { nil }
        func place(_ claimant: DisplayClaimant, frame: NSRect, terminal: CGWindowID, cell: CGSize,
                   fit: PanelFit) {
            log.lines.append("placed " + ((claimant as? Session)?.name ?? "a stranger"))
        }
        func hide() { log.lines.append("hidden") }
        func fill(_ configuration: WKWebViewConfiguration) -> WKWebView { preconditionFailure("This window opens no document") }
        func acceptInput() { log.lines.append("takes clicks") }
        func empty() { log.lines.append("emptied") }
    }
    let log = Log()
    let display = PanelDisplay(Window(log))
    let a = Session("A", log), b = Session("B", log)
    let fit = PanelFit { _, _ in }
    func ask(_ session: Session) {
        display.place(session, frame: .zero, terminal: 1, cell: CGSize(width: 8, height: 16), fit: fit)
    }
    ask(a)
    ask(a)
    display.release(b)
    display.release(a)
    display.release(a)
    ask(b)
    expect(log.lines == ["placed A", "placed A", "hidden", "emptied", "placed B"],
           "Only the holder's release empties the window, once, and the next attachment finds it empty: \(log.lines)")
}

// Exercise the benchmark's display gate without opening a window.
expect(!TestDisplay.isEnabled([:]), "Ordinary runs must leave the desktop alone")
expect(!TestDisplay.isEnabled(["CI": "true", "GITHUB_ACTIONS": "true", "RUNNER_ENVIRONMENT": "github-hosted"]),
       "Runner metadata cannot opt in to the benchmark's windows")
expect(!TestDisplay.isEnabled(["CANDYBAR_VISIBLE_PANEL_TESTS": "0"]), "A disabled opt-in stays off")
expect(TestDisplay.isEnabled(["CANDYBAR_VISIBLE_PANEL_TESTS": "1"]), "The benchmark's exact opt-in enables its windows")

let first = CGRect(x: -1000, y: 160, width: 9.5, height: 17)
let view = CGRect(x: -1005, y: 159, width: 771, height: 410)
let size = first.size
do {
    var replies: [() -> Void] = []
    var placements = 0
    let fit = PanelFit { _, done in replies.append(done) }
    func ready(_ cell: CGSize) -> Bool { fit.ready(cell) { placements += 1 } }
    let other = CGSize(width: 10, height: 18)
    expect(!ready(size) && !ready(other) && !ready(size), "Every cell size change requires a fit")
    expect(!ready(size) && replies.count == 3, "A pending fit is shared by moves on the same grid")
    replies[1]()
    replies[0]()
    expect(!ready(size) && placements == 0, "An earlier fit at the same size cannot place the panel")
    replies[2]()
    expect(ready(size) && placements == 1, "Only the current reply releases placement")
    expect(!ready(other) && !ready(size), "Returning to a previously fitted size needs a fresh reply")
}
let onConsole: [String: Any] = [kCGSessionOnConsoleKey: true]
// Only positive evidence puts the keyboard in this tab: the terminal frontmost,
// its focused window this tab's, and focus on its one split's text.
expect(keyboardFocus(frontmost: false, splits: 1, focusedWindowIsTarget: true, focusedIsText: true) == .elsewhere,
       "Another app holding focus puts it elsewhere")
expect(keyboardFocus(frontmost: true, splits: 1, focusedWindowIsTarget: false, focusedIsText: false) == .elsewhere,
       "Another terminal window holding focus puts it elsewhere")
expect(keyboardFocus(frontmost: true, splits: 1, focusedWindowIsTarget: nil, focusedIsText: false) == .unknown,
       "A window Accessibility cannot name says nothing")
expect(keyboardFocus(frontmost: true, splits: 2, focusedWindowIsTarget: true, focusedIsText: true) == .unknown,
       "Several splits in the window leave whose text is focused unknown")
expect(keyboardFocus(frontmost: true, splits: 1, focusedWindowIsTarget: true, focusedIsText: false) == .unknown,
       "Focus on something other than the terminal's text is no evidence")
expect(keyboardFocus(frontmost: true, splits: 1, focusedWindowIsTarget: true, focusedIsText: true) == .focused,
       "Focus on the one split's text in this tab's window is")
// One read of the focused tab answers for every watched client: the clients of
// that terminal the tab holds, and only those.
do {
    let left = WatchedClient(viewer: WindowViewer(pid: 20, tty: "/dev/ttys2"), terminalPID: 9, member: .tty("/dev/ttys2"))
    let right = WatchedClient(viewer: WindowViewer(pid: 30, tty: "/dev/ttys3"), terminalPID: 9, member: .tty("/dev/ttys3"))
    let other = WatchedClient(viewer: WindowViewer(pid: 40, tty: "/dev/ttys2"), terminalPID: 8, member: .tty("/dev/ttys2"))
    let tab = FocusedTab(window: 1, members: [.tty("/dev/ttys2")])
    expect(keyboardAt(.focused, terminal: "Terminal", pid: 9, tab: tab, watched: [left, right, other]) == .at([left.viewer]),
           "The focused tab's client of the frontmost terminal has the keyboard, not a client of another terminal on the same device name")
    expect(keyboardAt(.focused, terminal: "Terminal", pid: 9, tab: FocusedTab(window: 1, members: [.tty("/dev/ttys5")]),
                      watched: [left, right]) == .none("Keyboard focus is in a Terminal tab no WebKit session prints in"),
           "A tab no watched client is in holds no session's keyboard")
    expect(keyboardAt(.elsewhere, terminal: "Terminal", pid: 9, tab: tab, watched: [left]) ==
               .none("Keyboard focus is in another Terminal window"),
           "Focus outside the tab's window puts the keyboard in no watched client")
    let kitty = WatchedClient(viewer: WindowViewer(pid: 50, tty: "/dev/ttys6"), terminalPID: 7, member: .session(50))
    expect(keyboardAt(.focused, terminal: "kitty", pid: 7, tab: FocusedTab(window: 1, members: [.session(50)]),
                      watched: [kitty]) == .at([kitty.viewer]),
           "kitty names the focused split by its session")
}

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

func windowOrder(_ ids: [Int], panel: Int = 2) -> PanelOrder {
    let rows = ids.map { id -> [String: Any] in
        [kCGWindowNumber as String: CGWindowID(id), kCGWindowLayer as String: id == 9 ? 3 : 0,
         kCGWindowOwnerPID as String: pid_t(id == 3 ? 300 : 100),
         kCGWindowAlpha as String: 1.0,
         kCGWindowBounds as String: CGRect(x: 0, y: 0, width: 1000, height: 800).dictionaryRepresentation]
    }
    return PanelOrder.resolve(windows: rows, terminal: 1, panel: panel) { $0 == 300 }
}
expect(windowOrder([1], panel: -1) == .floating, "A deferred panel can first appear over the front terminal")
expect(windowOrder([4, 1], panel: -1) == .relative(alreadyPlaced: false),
       "A panel without a window number still needs placement above a background terminal")
expect(windowOrder([4, 2, 1]) == .relative(alreadyPlaced: true),
       "Switching to another app leaves the panel directly above its terminal")
expect(CGRect(x: 3, y: 10, width: 20, height: 5).flipped(within: CGRect(x: 0, y: 0, width: 100, height: 100))
       == CGRect(x: 3, y: 85, width: 20, height: 5), "The display flip moves the origin to the other corner")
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

func runUntil(_ finished: () -> Bool) {
    let deadline = Date().addingTimeInterval(6)
    while !finished() && Date() < deadline {
        _ = RunLoop.current.run(mode: .default, before: deadline)
    }
}

// [LAW:behavior-not-structure] A terminal read can outlive its viewer.
// Only the main queue can release this one, after retiring that viewer.
func checkObservation() {
    let release = DispatchSemaphore(value: 0)
    var finished = false
    var observer: WindowObserver?
    observer = WindowObserver(pid: getpid(), client: {
        DispatchQueue.main.async {
            observer = nil
            release.signal()
        }
        expect(release.wait(timeout: .now() + 5) == .success, "Terminal observation held the main queue")
        throw LocationFailure("Old viewer")
    }, reading: .tmux, report: { _ in
        fatalError("A retired viewer received a terminal observation")
    })
    observer!.start { fatalError("The test process exited") }
    ObservationLoop.submit {
        DispatchQueue.main.async { finished = true }
    }
    runUntil { finished }
    expect(finished && observer == nil, "The main queue must retire the viewer while its read is blocked")
}

// A client without a local terminal is still alive. Its failed attachment
// releases the viewer immediately, without waiting for that process to exit.
func checkFailedAttachment() {
    var observer: WindowObserver?
    var failure: TerminalObservation?
    observer = WindowObserver(pid: getpid(), client: {
        throw LocationFailure("No local terminal")
    }, reading: .tmux, report: { failure = $0 })
    observer!.start { observer = nil }
    runUntil { observer == nil }
    expect(observer == nil && failure == .unavailable("No local terminal"),
           "A failed attachment reports its cause and retires its monitors")
}

// An old order cannot put a panel back after a hide or a move. Ticks while
// waiting don't start another read. The replacement can be read immediately.
func checkOrderRead() {
    let reader = PanelOrderReader()
    let release = DispatchSemaphore(value: 0)
    var finished = false
    reader.read {
        DispatchQueue.main.async {
            reader.invalidate()
            reader.read { fatalError("Overlapping order reads") } then: { _ in fatalError("Overlapping reply") }
            release.signal()
        }
        expect(release.wait(timeout: .now() + 5) == .success, "WindowServer query held the main queue")
        return .floating
    } then: { answer in
        expect(Thread.isMainThread && answer == nil, "Do not apply the prior placement's order")
        reader.read { .hidden } then: { next in
            expect(Thread.isMainThread && next == .hidden, "Apply the new order on the main thread")
            finished = true
        }
    }
    runUntil { finished }
    expect(finished, "Order observation must resume for the new placement")
}

// A screen is read at most once per interval. A reason inside it is served by
// one read at the interval's end, however many arrive.
do {
    var gate = ReadGate(interval: 0.5)
    expect(gate.asked(at: 10) == .read, "The first reason reads at once")
    expect(gate.asked(at: 10.25) == .wait(0.25), "A reason inside the interval waits for its end")
    expect(gate.asked(at: 10.375) == .none, "A reason while a read is due adds none")
    expect(gate.due(at: 10.5) == .read, "The due read runs")
    expect(gate.asked(at: 10.875) == .wait(0.125), "The interval runs from the due read")
    _ = gate.due(at: 11)
    expect(gate.asked(at: 11.5) == .read, "A reason after the interval reads at once")
}

// A read serves every ask received before it began, so a ticket that arrives
// while a read is due is served by it.
func checkScreenAsks() {
    var served = [Int]()
    let rows = ScreenRows { served.append($0) }
    rows.ask(1)
    rows.ask(2)
    rows.ask(3)
    expect(served == [1], "An ask reads at once, and the asks behind it wait")
    runUntil { served.count == 2 }
    expect(served == [1, 3], "The trailing read serves the latest ask")
}

// The host's mark on a screen: the bottommost one, on the row its own cell is
// drawn on, with offsets counted in UTF-16 as Accessibility counts them.
do {
    let mark = WindowConstants.rowMark
    let grid = CellGrid(firstCell: CGRect(x: 0, y: 100, width: 10, height: 20), columns: 80, rows: 30)
    let lines = ["$ claude", "> fix 🛠️ it", "\u{E0B0}" + mark + "Model" + mark, "\u{E0B0}" + mark + "Cost" + mark]
    for gap in [[], ["transcript", "more"]] as [[String]] {
        let echoed = lines + gap + lines.suffix(2)
        let text = echoed.joined(separator: "\n")
        // The row a UTF-16 offset is on, from where each line starts.
        var starts = [Int]()
        var at = 40
        for line in echoed {
            starts.append(at)
            at += line.utf16.count + 1
        }
        let rowOf = { (location: Int) in starts.lastIndex { $0 <= location }! }
        var asked = [Int]()
        let found = markedRows(text: text, location: 40, grid: grid) { range in
            asked.append(range.location)
            return CGRect(x: 10, y: 100 + CGFloat(rowOf(range.location)) * 20 + 2, width: 10, height: 16)
        }
        expect(found == .rows(WindowMarkedRows(bottom: echoed.count - 1, count: gap.isEmpty ? 4 : 2)), "The bottommost mark is found on its own row")
        expect(asked == [at - 2], "Only the bottommost mark is placed, by its own cell")
        expect(markedRows(text: text, location: 40, grid: grid) { _ in nil } == .unplaced,
               "A mark Accessibility will not place is said to be unplaced")
    }
    expect(markedRows(text: lines[0], location: 0, grid: grid) { _ in nil } == .absent,
           "A screen with no mark shows no statusline")
}

expect(LocalTerminal.terminal.screenRows == .read && LocalTerminal.iTerm.screenRows == .read,
       "Terminal.app and iTerm2 report their screen text changes")
for terminal in [LocalTerminal.ghostty, .kitty, .wezTerm] {
    expect(terminal.screenRows != .read, "\(terminal.name) is refused, and says why")
}

checkObservation()
checkFailedAttachment()
checkOrderRead()
checkScreenAsks()
print("Terminal and window order observation expectations passed")
