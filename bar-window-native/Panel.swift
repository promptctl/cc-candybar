import AppKit
import WebKit

final class BarPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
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

private struct Viewer: Hashable {
    let pid: Int32
    let tty: String

    init(pid: Int?, tty: String?) throws {
        guard let tty, tty.hasPrefix("/dev/"), let pid, let pid = Int32(exactly: pid), pid > 1 else {
            throw LocationFailure("Invalid attaching tty or pid")
        }
        self.tty = tty
        self.pid = pid
    }
}

// [LAW:effects-at-boundaries] The panel consumes a terminal observation. The
// native benchmark supplies a real window with a known grid at this edge.
protocol TerminalObservationSource: AnyObject {
    func start(onClientExit: @escaping () -> Void)
}
typealias ObserveTerminal = (pid_t, String, @escaping (TerminalObservation) -> Void) throws -> TerminalObservationSource

private final class WatchedViewer {
    var observer: TerminalObservationSource?
    var observation: TerminalObservation = .locating
    var announced: WindowAvailability?
}

final class WindowPanel: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
    private let panel: NSPanel
    private lazy var stacking = PanelStacking(panel, fit: fit) { [weak self] in self?.state($0) }
    private let page: URL?
    private(set) var web: WKWebView?
    private let observeTerminal: ObserveTerminal
    private var lock: Int32 = -1
    private var availability: (WindowAvailability) -> Void = { writeWindow(.availability($0)) }
    private let presence: (PanelPresence) -> Void
    private var presented: () -> Void = {}
    private lazy var fit = PanelFit { [weak self] value, fitted in
        self?.deliver(.metrics(value), then: fitted)
    }
    private var viewers = [Viewer: WatchedViewer]()
    private var placement = Placement.hidden("The host has placed no statusline yet")
    private var loaded = false
    private var revision = 0
    private var lastState: (WindowPanelStateState, String)?
    init(page: URL, lockPath: String, configuration: WKWebViewConfiguration = WKWebViewConfiguration(),
         observeTerminal: @escaping ObserveTerminal = WindowObserver.observe) throws {
        self.observeTerminal = observeTerminal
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
        self.web = web
        panel = BarPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                         backing: .buffered, defer: false)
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
        preparePanel()
        web.navigationDelegate = self
        configuration.userContentController.add(self, name: "panel")
        web.loadFileURL(page, allowingReadAccessTo: page.deletingLastPathComponent())
        writeWindow(.owned(WindowOwned()))
    }

    // A placement can follow its terminal for its whole life without ever
    // needing a document. A returning placement installs its own content.
    init(observeTerminal: @escaping ObserveTerminal,
         availability: @escaping (WindowAvailability) -> Void, presence: @escaping (PanelPresence) -> Void,
         metrics: @escaping PanelFit.Send) {
        self.page = nil
        self.observeTerminal = observeTerminal
        self.availability = availability
        self.presence = presence
        panel = BarPanel(contentRect: NSRect(x: 0, y: 0, width: 640, height: 24), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        super.init()
        fit = PanelFit(metrics)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.ignoresMouseEvents = true
        preparePanel()
    }

    private func preparePanel() {
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.hasShadow = false
        panel.animationBehavior = .none
        panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary, .ignoresCycle]
        panel.contentView = web
    }

    func install(_ configuration: WKWebViewConfiguration) -> WKWebView {
        let child = WKWebView(frame: NSRect(origin: .zero, size: panel.frame.size), configuration: configuration)
        web = child
        panel.contentView = child
        return child
    }

    func acceptsInput(_ ready: Bool) { panel.ignoresMouseEvents = !ready }

    func removeDocument() {
        panel.ignoresMouseEvents = true
        panel.contentView = nil
        web = nil
    }

    func contentPresented() {
        guard !loaded else { return }
        loaded = true
        align()
    }

    func retire() {
        loaded = false
        stacking.hide()
        viewers.removeAll()
        panel.close()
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
        panel.orderOut(nil)
        presence(.unavailable(reason))
        exit(EXIT_FAILURE)
    }

    private func state(_ report: PanelPresence) {
        let message = report.message
        if let lastState, lastState == message { return }
        lastState = message
        presence(report)
    }

    private func align() {
        func hide(_ report: PanelPresence) {
            stacking.hide()
            state(report)
        }
        guard loaded else { return }
        let inset: Inset
        switch placement {
        case let .hidden(reason): return hide(.hidden(reason))
        case let .inset(placed): inset = placed
        }
        switch viewers[inset.viewer]?.observation ?? .locating {
        case .locating: hide(.hidden("Locating terminal tab"))
        case let .hidden(reason), let .visible(_, _, .remeasuring(reason), _): hide(.hidden(reason))
        case let .unavailable(reason), let .visible(_, _, .unavailable(reason), _): hide(.unavailable(reason))
        case let .visible(id, _, .measured(cells), _):
            guard let frame = cells.frame(column: inset.column, row: inset.row, width: inset.width, height: inset.height) else {
                return hide(.hidden("Reserved pane is outside the terminal viewport"))
            }
            let cell = cells.firstCell.size
            guard let primary = NSScreen.screens.first else { return hide(.unavailable("No active display")) }
            // NSPanel rounds its origin to whole points. Enclose the grid
            // so a half-point inset never leaves a strip of ANSI showing.
            let native = frame.flipped(within: primary.frame).integral
            if panel.frame != native { panel.setFrame(native, display: true, animate: false) }
            // Placement may move while WebKit fits the first picture.
            stacking.attach(to: id, area: native.flipped(within: primary.frame), cell: cell) { [weak self] in
                self?.align()
            }
        }
    }

    private func observe(_ requested: [Viewer]) {
        let current = Set(requested)
        viewers = viewers.filter { current.contains($0.key) }
        for viewer in requested where viewers[viewer] == nil {
            let watched = WatchedViewer()
            viewers[viewer] = watched
            do {
                let observer = try observeTerminal(viewer.pid, viewer.tty) { [weak self, weak watched] value in
                    guard let self, let watched, self.viewers[viewer] === watched else { return }
                    self.update(viewer, watched, value)
                }
                watched.observer = observer
                observer.start { [weak watched] in watched?.observer = nil }
            } catch { update(viewer, watched, .unavailable(error.localizedDescription)) }
        }
        align()
    }

    private func update(_ viewer: Viewer, _ watched: WatchedViewer, _ value: TerminalObservation) {
        watched.observation = value
        let state: WindowAvailabilityState
        var reason: String?
        var columns: Int?
        var rows: Int?
        var keyboard: WindowAvailabilityKeyboard?
        switch value {
        case .locating: state = .locating
        case let .hidden(why): state = .hidden; reason = why
        case let .unavailable(why): state = .unavailable; reason = why
        case let .visible(_, _, .measured(cells), focus):
            state = .visible; columns = cells.columns; rows = cells.rows
            keyboard = WindowAvailabilityKeyboard(rawValue: focus.rawValue)
        case .visible(_, _, .remeasuring, _): state = .remeasuring
        case let .visible(_, _, .unavailable(why), _): state = .visible; reason = why
        }
        let message = WindowAvailability(pid: Int(viewer.pid), tty: viewer.tty, state: state,
                                         reason: reason, columns: columns, rows: rows, keyboard: keyboard)
        if watched.announced != message {
            watched.announced = message
            availability(message)
        }
        if placement.viewer == viewer { align() }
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
        case let .clients(value):
            try observe(value.clients.map { try Viewer(pid: $0.pid, tty: $0.tty) })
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
