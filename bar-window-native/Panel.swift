import AppKit
import WebKit

final class BarPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

private enum Placement {
    case inset(column: Int, row: Int, width: Int, height: Int)
    case hidden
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
extension WindowObserver: TerminalObservationSource {}
typealias ObserveTerminal = (pid_t, String, @escaping (TerminalObservation) -> Void) throws -> TerminalObservationSource

private final class WatchedViewer {
    var observer: TerminalObservationSource?
    var observation: TerminalObservation = .locating
    var announced: WindowAvailability?
}

final class WindowPanel: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
    private let panel: NSPanel
    private lazy var stacking = PanelStacking(panel) { [weak self] state, reason, drawn in
        self?.state(state, reason, drawn: drawn)
    }
    private let page: URL?
    private let web: WKWebView
    private let observeTerminal: ObserveTerminal
    private var lock: Int32 = -1
    private var availability: (WindowAvailability) -> Void = { writeWindow(.availability($0)) }
    // Each init sets the sink. The standalone one needs `self` to build it.
    private var presence: PanelPresence!
    // [LAW:types-are-the-program] The standalone page draws each frame as it
    // arrives, so once it has presented one it is always current. Until then
    // a report waits for it.
    private enum FirstFrame { case awaited([() -> Void]), presented }
    private var firstFrame = FirstFrame.awaited([])
    private var relatedMetrics: ((WindowMetrics, @escaping () -> Void) -> Void)?
    private var fitted = CGSize.zero
    private var viewers = [Viewer: WatchedViewer]()
    private var selected: Viewer?
    private var observation: TerminalObservation {
        guard let selected else { return .hidden("Claude's tmux pane is not on screen") }
        return viewers[selected]?.observation ?? .locating
    }
    private var placement: Placement = .hidden
    private var loaded = false
    private var revision = 0
    private var lastState = ""
    private var metrics = CGSize.zero
    init(page: URL, lockPath: String, configuration: WKWebViewConfiguration = WKWebViewConfiguration(),
         observeTerminal: @escaping ObserveTerminal = { pid, tty, report in
        try WindowObserver(client: AttachedClient(pid: pid, tty: tty), report: report)
    }) throws {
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
        web = WKWebView(frame: .zero, configuration: configuration)
        panel = BarPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                         backing: .buffered, defer: false)
        super.init()
        // [LAW:effects-at-boundaries] A covered panel reads as hidden on the
        // standalone page's own protocol.
        presence = { [weak self] state, reason, drawn in
            switch state {
            case .ready: writeWindow(.ready(WindowReady()))
            case .covered, .hidden: writeWindow(.hidden(WindowHidden(reason: reason)))
            case .unavailable: writeWindow(.unavailable(WindowUnavailable(reason: reason)))
            }
            guard let self else { return }
            switch self.firstFrame {
            case let .awaited(waiting): self.firstFrame = .awaited(waiting + [drawn])
            case .presented: drawn()
            }
        }
        preparePanel()
        web.navigationDelegate = self
        configuration.userContentController.add(self, name: "panel")
        web.loadFileURL(page, allowingReadAccessTo: page.deletingLastPathComponent())
        writeWindow(.owned(WindowOwned()))
    }

    // The related child already owns its DOM and navigation policy. Both
    // kinds of panel use the same WindowServer ordering and terminal grid.
    init(related web: WKWebView, observeTerminal: @escaping ObserveTerminal,
         availability: @escaping (WindowAvailability) -> Void, presence: @escaping PanelPresence,
         metrics: @escaping (WindowMetrics, @escaping () -> Void) -> Void) {
        self.web = web
        self.page = nil
        self.observeTerminal = observeTerminal
        self.availability = availability
        self.presence = presence
        self.relatedMetrics = metrics
        panel = BarPanel(contentRect: web.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        super.init()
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
            case .presented:
                if case let .awaited(waiting) = firstFrame {
                    firstFrame = .presented
                    waiting.forEach { $0() }
                }
            case .press, .hover: break
            default: throw LocationFailure("Unexpected event from window page")
            }
            writeWindow(event)
        } catch { fail(error.localizedDescription) }
    }

    private func fail(_ reason: String) {
        panel.orderOut(nil)
        presence(.unavailable, reason) {}
        exit(EXIT_FAILURE)
    }

    // A repeated report asks nothing new of its receiver.
    private func state(_ state: WindowPanelStateState, _ reason: String, drawn: @escaping () -> Void = {}) {
        let token = state.rawValue + "\n" + reason
        guard token != lastState else { return drawn() }
        lastState = token
        presence(state, reason, drawn)
    }

    private func align() {
        func hide(_ state: WindowPanelStateState, _ reason: String) {
            stacking.hide()
            self.state(state, reason)
        }
        guard loaded else { return }
        switch observation {
        case .locating: hide(.hidden, "Locating terminal tab")
        case let .hidden(reason): hide(.hidden, reason)
        case let .unavailable(reason): hide(.unavailable, reason)
        case let .visible(id, _, grid):
            guard case let .inset(x, y, width, height) = placement else {
                hide(.hidden, "Claude's tmux pane is not on screen"); return
            }
            let cells: CellGrid
            switch grid {
            case let .remeasuring(reason): hide(.hidden, reason); return
            case let .unavailable(reason): hide(.unavailable, reason); return
            case let .measured(value): cells = value
            }
            guard let frame = cells.frame(column: x, row: y, width: width, height: height) else {
                hide(.hidden, "Reserved pane is outside the terminal viewport"); return
            }
            let cell = cells.firstCell.size
            guard let primary = NSScreen.screens.first else { hide(.unavailable, "No active display"); return }
            // NSPanel rounds its origin to whole points. Enclose the grid
            // so a half-point inset never leaves a strip of ANSI showing.
            let native = frame.flipped(within: primary.frame).integral
            if panel.frame != native { panel.setFrame(native, display: true, animate: false) }
            if cell != metrics {
                metrics = cell
                let value = WindowMetrics(height: cell.height, width: cell.width)
                if let relatedMetrics {
                    // Let WebKit fit the first picture before the window
                    // covers the terminal. Placement may move as it fits.
                    relatedMetrics(value) { [weak self] in
                        guard let self, self.metrics == cell else { return }
                        self.fitted = cell
                        self.align()
                    }
                } else { deliver(.metrics(value)) }
            }
            if relatedMetrics != nil && fitted != cell { return }
            stacking.attach(to: id, area: native.flipped(within: primary.frame))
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
        switch value {
        case .locating: state = .locating
        case let .hidden(why): state = .hidden; reason = why
        case let .unavailable(why): state = .unavailable; reason = why
        case let .visible(_, _, grid):
            switch grid {
            case let .measured(cells): state = .visible; columns = cells.columns; rows = cells.rows
            case .remeasuring: state = .remeasuring
            case let .unavailable(why): state = .visible; reason = why
            }
        }
        let message = WindowAvailability(pid: Int(viewer.pid), tty: viewer.tty, state: state,
                                         reason: reason, columns: columns, rows: rows)
        if watched.announced != message {
            watched.announced = message
            availability(message)
        }
        if selected == viewer { align() }
    }

    private func deliver(_ message: WindowWire) {
        message.deliver(to: web) { [weak self] result in
            if case let .failure(error) = result { self?.fail(error.localizedDescription) }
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
            selected = value.placement == .hidden ? nil : try Viewer(pid: value.pid, tty: value.tty)
            switch value.placement {
            case .hidden: placement = .hidden
            case .inset:
                guard let x = value.column, let y = value.row, let width = value.width, let height = value.height,
                      x >= 0, y >= 0, width > 0, height > 0 else { throw LocationFailure("Invalid statusline cell bounds") }
                placement = .inset(column: x, row: y, width: width, height: height)
            }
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
