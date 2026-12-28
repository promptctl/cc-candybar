import AppKit
import WebKit

final class BarPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    // The terminal still owns exactly the same rows during flight. Extend
    // only the drawing surface, keeping the attachment on its measured grid.
    private var above: CGFloat = 0
    private var below: CGFloat = 0
    private var tracking: Timer?
    var inputEnabled = true { didSet { routeInput() } }

    var barFrame: NSRect {
        NSRect(x: frame.minX, y: frame.minY + below, width: frame.width,
               height: frame.height - above - below)
    }

    func placeBar(_ bar: NSRect) {
        let expanded = NSRect(x: bar.minX, y: bar.minY - below, width: bar.width,
                              height: bar.height + above + below)
        if frame != expanded { setFrame(expanded, display: true, animate: false) }
        routeInput()
    }

    // Flight outside the statusline is click-through. A panel ignoring
    // events cannot use its own mouseEntered to start accepting them again.
    private func routeInput() {
        let ignore = !inputEnabled || (tracking != nil && !barFrame.contains(NSEvent.mouseLocation))
        if ignoresMouseEvents != ignore { ignoresMouseEvents = ignore }
    }

    func extendStage(above top: CGFloat, below bottom: CGFloat) {
        if above == top && below == bottom { return }
        let original = barFrame
        above = top
        below = bottom
        tracking?.invalidate()
        tracking = nil
        if top + bottom > 0 {
            let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self] _ in self?.routeInput() }
            RunLoop.main.add(timer, forMode: .common)
            tracking = timer
        }
        placeBar(original)
    }

    deinit { tracking?.invalidate() }
}

// [LAW:parse-dont-validate] A visible placement belongs to one viewer.
// Decode it in full before replacing the panel's current selection.
private struct Inset {
    let viewer: Viewer
    let column, row, width, height: Int

    init?(_ layout: WindowLayout) throws {
        guard layout.placement == .inset else { return nil }
        viewer = try Viewer(pid: layout.pid, tty: layout.tty)
        guard let x = layout.column, let y = layout.row, let w = layout.width, let h = layout.height,
              x >= 0, y >= 0, w > 0, h > 0 else { throw LocationFailure("Invalid statusline cell bounds") }
        (column, row, width, height) = (x, y, w, h)
    }
}

// [LAW:parse-dont-validate] Where the host placed the panel: over one viewer's
// cells, or hidden, for the reason the host gives.
private enum Placement {
    case inset(Inset)
    case hidden(String)

    init(_ layout: WindowLayout) throws {
        if let inset = try Inset(layout) {
            self = .inset(inset)
        } else if let reason = layout.reason, !reason.isEmpty {
            self = .hidden(reason)
        } else { throw LocationFailure("A hidden placement names no reason") }
    }

    var viewer: Viewer? {
        if case let .inset(inset) = self { return inset.viewer }
        return nil
    }
}

struct Viewer: Hashable {
    let pid: Int32
    let tty: String

    init(pid: Int?, tty: String?) throws {
        guard let tty, tty.hasPrefix("/dev/"), let pid, let pid = Int32(exactly: pid), pid > 1 else {
            throw LocationFailure("Invalid client tty or pid")
        }
        self.tty = tty
        self.pid = pid
    }
}

// [LAW:effects-at-boundaries] The panel consumes a terminal observation. The
// native benchmark supplies a real window with a known grid at this edge.
protocol TerminalObservationSource: AnyObject {
    func start(onClientExit: @escaping () -> Void)
    // Asks for a read of the screen's marked rows begun after this ask.
    func readRows(_ seq: Int)
}
typealias ObserveTerminal = (pid_t, String, RowReading, @escaping (TerminalObservation) -> Void) throws
    -> TerminalObservationSource


final class WindowPanel: NSObject, WKNavigationDelegate, WKScriptMessageHandler, DisplayClaimant {
    private let surface: BarSurface
    private let page: URL?
    // [LAW:one-source-of-truth] The window says which document fills it.
    var web: WKWebView? { surface.document(for: self) }
    // [LAW:one-source-of-truth] What the display's observers see of each
    // client, shared by every placement of one display.
    private let observers: ClientObservers
    private var lock: Int32 = -1
    private let presence: (PanelPresence) -> Void
    private var presented: () -> Void = {}
    private lazy var fit = PanelFit { [weak self] value, fitted in
        self?.deliver(.metrics(value), then: fitted)
    }
    private var placement = Placement.hidden("The host has placed no statusline yet")
    private var loaded = false
    private var revision = 0
    private var lastState: (WindowPanelStateState, String)?
    init(page: URL, lockPath: String, configuration: WKWebViewConfiguration = WKWebViewConfiguration(),
         observeTerminal: @escaping ObserveTerminal = WindowObserver.observe) throws {
        observers = ClientObservers(observeTerminal: observeTerminal,
                                    availability: { writeWindow(.availability($0)) },
                                    printed: { writeWindow(.printedMarks($0)) })
        self.page = page.standardizedFileURL
        guard FileManager.default.isReadableFile(atPath: page.path) else {
            throw LocationFailure("Missing bundled window page at \(page.path)")
        }
        // [LAW:single-enforcer] Only the holder may reserve cells, subscribe
        // to the handoff, or present. A dead helper drops its kernel lock.
        lock = open(lockPath, O_RDWR | O_CREAT | O_EXLOCK | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard lock >= 0 else { throw LocationFailure("Cannot own session window: \(String(cString: strerror(errno)))") }
        configuration.websiteDataStore = .nonPersistent()
        let web = WKWebView(frame: .zero, configuration: configuration)
        surface = PanelWindow(page: web)
        // [LAW:types-are-the-program] The standalone page draws every frame.
        // Only the latest return can still be waiting for its first picture.
        enum FirstFrame { case awaited(() -> Void), presented }
        var first = FirstFrame.awaited({})
        presented = {
            if case let .awaited(drawn) = first {
                first = .presented
                drawn()
            }
        }
        presence = { report in
            let (state, reason) = report.message
            switch state {
            case .ready: writeWindow(.ready(WindowReady()))
            case .covered, .hidden: writeWindow(.hidden(WindowHidden(reason: reason)))
            case .unavailable: writeWindow(.unavailable(WindowUnavailable(reason: reason)))
            }
            guard case let .returning(drawn) = report else { return }
            switch first {
            case .awaited: first = .awaited(drawn)
            case .presented: drawn()
            }
        }
        super.init()
        observers.changed = { [weak self] viewer in self?.changed(viewer) }
        web.navigationDelegate = self
        configuration.userContentController.add(self, name: "panel")
        web.loadFileURL(page, allowingReadAccessTo: page.deletingLastPathComponent())
        writeWindow(.owned(WindowOwned()))
    }

    // A placement can follow its terminal for its whole life without ever
    // needing a document. A returning placement's document fills the
    // renderer's one display, which it shares with every other session.
    init(display: PanelDisplay, observers: ClientObservers,
         presence: @escaping (PanelPresence) -> Void, metrics: @escaping PanelFit.Send) {
        surface = display
        self.page = nil
        self.observers = observers
        self.presence = presence
        super.init()
        fit = PanelFit(metrics)
    }

    func realign() { align() }

    func contentPresented() {
        guard !loaded else { return }
        loaded = true
        align()
    }

    // The display outlives every placement, so a retiring one only lets go.
    func retire() {
        loaded = false
        surface.release(self)
    }

    // A client the display watches saw something new: only the one this
    // placement covers moves it.
    func changed(_ viewer: Viewer) {
        if placement.viewer == viewer { align() }
    }

    deinit { if lock >= 0 { Darwin.close(lock) } }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(navigationAction.targetFrame?.isMainFrame == true &&
                        navigationAction.request.url?.standardizedFileURL == page ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded = true
        align()
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        fail(error.localizedDescription)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { fail(error.localizedDescription) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { fail("WebKit content process ended") }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.standardizedFileURL == page else { return }
        do {
            let event = try WindowWire(object: message.body)
            switch event {
            case .presented: presented()
            case .press, .hover: break
            default: throw LocationFailure("Unexpected event from window page")
            }
            writeWindow(event)
        } catch { fail(error.localizedDescription) }
    }

    private func fail(_ reason: String) {
        surface.release(self)
        presence(.unavailable(reason))
        exit(EXIT_FAILURE)
    }

    func state(_ report: PanelPresence) {
        let message = report.message
        if let lastState, lastState == message { return }
        lastState = message
        presence(report)
    }

    private func align() {
        func hide(_ report: PanelPresence) {
            surface.release(self)
            state(report)
        }
        guard loaded else { return }
        let inset: Inset
        switch placement {
        case let .hidden(reason): return hide(.hidden(reason))
        case let .inset(placed): inset = placed
        }
        switch observers.observation(inset.viewer) {
        case .locating: hide(.hidden("Locating terminal tab"))
        case let .hidden(reason), let .visible(_, _, .remeasuring(reason)): hide(.hidden(reason))
        case .visible(_, _, .history): hide(.hidden(scrolledBack))
        case let .unavailable(reason), let .visible(_, _, .unavailable(reason)): hide(.unavailable(reason))
        case let .visible(id, _, .measured(cells)):
            guard let frame = cells.frame(column: inset.column, row: inset.row, width: inset.width, height: inset.height) else {
                return hide(.hidden("Reserved pane is outside the terminal viewport"))
            }
            let cell = cells.firstCell.size
            guard let primary = NSScreen.screens.first else { return hide(.unavailable("No active display")) }
            // NSPanel rounds its origin to whole points. Enclose the grid
            // so a half-point inset never leaves a strip of ANSI showing.
            let native = frame.flipped(within: primary.frame).integral
            // Placement may move while WebKit fits the first picture.
            surface.place(self, frame: native, terminal: id, cell: cell, fit: fit)
        }
    }


    private func deliver(_ message: WindowWire, then done: @escaping () -> Void = {}) {
        guard let web else { return fail("Standalone panel has no document") }
        message.deliver(to: web) { [weak self] result in
            switch result {
            case .success: done()
            case let .failure(error): self?.fail(error.localizedDescription)
            }
        }
    }

    func receive(_ command: [String: Any]) throws {
        try receive(WindowWire(object: command))
    }

    func receive(_ command: WindowWire) throws {
        switch command {
        case let .readRows(value):
            observers.readRows(value.seq)
        case let .layout(value):
            placement = try Placement(value)
            align()
        case let .frame(frame):
            guard loaded, frame.revision > revision else { throw LocationFailure("Invalid presentation frame") }
            revision = frame.revision
            deliver(.frame(frame))
        default: throw LocationFailure("Unknown panel command")
        }
    }

    func followInput(_ receive: @escaping ([String: Any]) throws -> Void, ended: @escaping () -> Void = { exit(EXIT_SUCCESS) }) {
        followLines({ line in
            guard let command = try JSONSerialization.jsonObject(with: line) as? [String: Any] else {
                throw LocationFailure("Invalid window command")
            }
            try receive(command)
        }, ended: ended)
    }

    func followCommands() {
        followLines({ line in try self.receive(JSONDecoder().decode(WindowWire.self, from: line)) },
                    ended: { exit(EXIT_SUCCESS) })
    }

    private func followLines(_ receive: @escaping (Data) throws -> Void, ended: @escaping () -> Void) {
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            do {
                try readWindowLines(STDIN_FILENO) { line in
                    try DispatchQueue.main.sync { try receive(line) }
                }
                DispatchQueue.main.async { ended() }
            } catch {
                let reason = error.localizedDescription
                DispatchQueue.main.async { self.fail(reason) }
            }
        }
    }
}
