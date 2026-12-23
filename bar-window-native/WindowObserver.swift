import AppKit
import ApplicationServices

// Ordered by how much of a sample each redoes: the window's position and
// keyboard focus, or everything from the grid up.
private enum Refresh: Int {
    case position, grid
}

// The notices that say keyboard focus moved within the terminal app.
private let focusNotices: Set<String> = [kAXFocusedWindowChangedNotification, kAXFocusedUIElementChangedNotification,
                                         kAXMainWindowChangedNotification]

// An attribute's value as an Accessibility element, when it is one.
private func element(_ value: CFTypeRef?) -> AXUIElement? {
    guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return unsafeBitCast(value, to: AXUIElement.self)
}

private let onAXEvent: AXObserverCallback = { _, element, notification, context in
    guard let context else { return }
    let observer = Unmanaged<TerminalSampler>.fromOpaque(context).takeUnretainedValue()
    observer.received(element, notification as String)
}

func screenFrame(_ id: CGWindowID, pid: pid_t, onscreenOnly: Bool = true) throws -> CGRect? {
    guard let info = CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [[String: Any]] else {
        throw LocationFailure("WindowServer could not list terminal window \(id)")
    }
    guard let row = info.first else { return nil }
    guard row[kCGWindowOwnerPID as String] as? pid_t == pid else { throw LocationFailure("Terminal window owner changed") }
    if onscreenOnly, row[kCGWindowIsOnscreen as String] as? Bool != true { return nil }
    guard let bounds = row[kCGWindowBounds as String] as? NSDictionary,
          let frame = CGRect(dictionaryRepresentation: bounds), !frame.isEmpty else {
        throw LocationFailure("WindowServer returned invalid bounds for terminal window \(id)")
    }
    return frame
}

// [LAW:types-are-the-program] Who reads a client's statusline rows: tmux,
// which the host asks itself, or this helper, off the terminal's screen,
// reporting each read to `printed`.
enum RowReading {
    case tmux
    case screen(printed: (WindowPrintedMarks) -> Void)
}

// [LAW:effects-at-boundaries] The main thread owns the viewer and AppKit
// event sources. Only the observation loop ever touches its sampler.
final class WindowObserver: TerminalObservationSource {
    private final class Subscription {
        var sampler: TerminalSampler?
    }

    private let pid: pid_t
    private let client: () throws -> AttachedClient
    private let reading: RowReading
    private let report: (TerminalObservation) -> Void
    private let subscription = Subscription()
    private var listeners = [(NotificationCenter, NSObjectProtocol)]()
    private var exitWatch: DispatchSourceProcess?
    private var drag: Any?

    init(pid: pid_t, client: @escaping () throws -> AttachedClient, reading: RowReading,
         report: @escaping (TerminalObservation) -> Void) {
        self.pid = pid
        self.client = client
        self.reading = reading
        self.report = report
    }

    static func observe(pid: pid_t, tty: String, reading: RowReading,
                        report: @escaping (TerminalObservation) -> Void) -> TerminalObservationSource {
        WindowObserver(pid: pid, client: { try AttachedClient(pid: pid, tty: tty) }, reading: reading, report: report)
    }

    func readRows(_ seq: Int) { send { $0.readRows(seq) } }

    private func listen(_ center: NotificationCenter, _ name: Notification.Name,
                        _ effect: @escaping (Notification) -> Void) {
        listeners.append((center, center.addObserver(forName: name, object: nil, queue: .main, using: effect)))
    }

    private func send(_ action: @escaping (TerminalSampler) -> Void) {
        ObservationLoop.submit { [subscription] in
            if let sampler = subscription.sampler { action(sampler) }
        }
    }

    func start(onClientExit: @escaping () -> Void) {
        let watch = DispatchSource.makeProcessSource(identifier: pid, eventMask: .exit, queue: .main)
        // [LAW:single-enforcer] Either a failed attachment or the end of
        // its client retires the viewer's event monitors and pending reports.
        let finish = { [weak self] (reason: String) in
            guard let self, let watch = self.exitWatch else { return }
            watch.cancel()
            self.exitWatch = nil
            self.report(.unavailable(reason))
            onClientExit()
        }
        watch.setEventHandler { finish("The client process exited") }
        watch.activate()
        exitWatch = watch
        let deliver: (TerminalObservation) -> Void = { [weak self] value in
            DispatchQueue.main.async { [weak self] in
                guard let self, self.exitWatch != nil else { return }
                self.report(value)
            }
        }
        // A screen's marks reach the host the way its observations do: on main,
        // and only while this viewer stands.
        let reading: RowReading
        switch self.reading {
        case .tmux: reading = .tmux
        case let .screen(printed):
            reading = .screen(printed: { [weak self] marks in
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.exitWatch != nil else { return }
                    printed(marks)
                }
            })
        }
        let displays = Display.screens()
        ObservationLoop.submit { [client, subscription] in
            do {
                let sampler = try TerminalSampler(client: client(), reading: reading, displays: displays, report: deliver)
                subscription.sampler = sampler
                sampler.start()
            } catch {
                let reason = error.localizedDescription
                DispatchQueue.main.async { finish(reason) }
            }
        }
        let workspace = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.didLaunchApplicationNotification, NSWorkspace.didTerminateApplicationNotification,
                     NSWorkspace.didHideApplicationNotification, NSWorkspace.didUnhideApplicationNotification,
                     NSWorkspace.didActivateApplicationNotification, NSWorkspace.didDeactivateApplicationNotification] {
            listen(workspace, name) { [weak self] note in
                guard let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
                self?.send { $0.applicationChanged(app) }
            }
        }
        for name in [NSWorkspace.activeSpaceDidChangeNotification, NSWorkspace.sessionDidBecomeActiveNotification,
                     NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.screensDidWakeNotification] {
            listen(workspace, name) { [weak self] _ in self?.send { $0.tabMayHaveMoved() } }
        }
        listen(.default, NSApplication.didChangeScreenParametersNotification) { [weak self] _ in
            let displays = Display.screens()
            self?.send { $0.screensChanged(displays) }
        }
        for name in ["com.apple.screenIsLocked", "com.apple.screenIsUnlocked"] {
            listen(DistributedNotificationCenter.default(), Notification.Name(name)) { [weak self] _ in
                self?.send { $0.tabMayHaveMoved() }
            }
        }
        drag = NSEvent.addGlobalMonitorForEvents(matching: .leftMouseDragged) { [weak self] _ in
            let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
            self?.send { $0.dragged(front) }
        }
    }

    deinit {
        for (center, token) in listeners { center.removeObserver(token) }
        exitWatch?.cancel()
        if let drag { NSEvent.removeMonitor(drag) }
        // [LAW:no-ambient-temporal-coupling] AX holds an unretained
        // context. Retire it on its own loop after the current callback.
        ObservationLoop.submit { [subscription] in subscription.sampler = nil }
    }
}

private final class TerminalSampler {
    private let client: AttachedClient
    // The tab's device, which the terminal names its tab by.
    private var tabTTY: String { client.tabTTY }
    private var terminal: LocalTerminal { client.terminal }
    private var previousDisplay: Display?
    // [LAW:one-source-of-truth] The Accessibility window at this tab's frame,
    // found when the grid was last measured. A move or a focus change leaves
    // it the same window, and only its notices can move the tab's grid.
    private var targetWindow: AXUIElement?
    private var scrollBar: AXUIElement?
    private let report: (TerminalObservation) -> Void
    private var poll: Timer?
    private var ax: AXObserver?
    private var axApp: AXUIElement?
    // The terminal process its AX observer and lookups follow.
    private var pid: pid_t? { tab.process }
    private var tab = TabQuestion<TerminalLocation>()
    // The window the standing answer names, tried first by the next lookup.
    private var preferred: CGWindowID? { (try? tab.answer?.get())?.windowID }
    private var remeasurementStarted: TimeInterval?
    private var last: TerminalObservation?
    private var scheduled: Refresh?
    private var lockRetry: Timer?
    private var displays: [Display]
    // Reads of the screen's marked rows, for a client whose rows this helper
    // reads, and the text area they are read from while the tab is measured.
    private var rows: ScreenRows?
    private var text: AXUIElement?

    init(client: AttachedClient, reading: RowReading, displays: [Display],
         report: @escaping (TerminalObservation) -> Void) throws {
        self.client = client
        self.displays = displays
        self.report = report
        // [LAW:no-silent-failure] A terminal whose screen cannot be read is
        // refused before anything is watched, with the reason the bar shows.
        if case let .screen(printed) = reading {
            if case let .refused(reason) = client.terminal.screenRows { throw LocationFailure(reason) }
            rows = ScreenRows { [weak self] served in self?.readScreen(served, to: printed) }
        }
    }

    func readRows(_ seq: Int) { rows?.ask(seq) }

    func applicationChanged(_ app: NSRunningApplication) {
        if app.bundleIdentifier == terminal.rawValue { tabMayHaveMoved() }
    }

    func screensChanged(_ displays: [Display]) {
        self.displays = displays
        invalidate(.grid)
    }

    func dragged(_ front: pid_t?) {
        if preferred != nil, pid == front { invalidate(.position) }
    }

    func start() {
        if terminal.requiresSessionPolling {
            // Native GPU tabs and scrollback are not consistently exposed as AX
            // events. Refresh their authoritative session data without hiding
            // a correctly placed panel while the read-only query is in flight.
            let timer = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in
                guard let self else { return }
                self.lookup(self.tab.poll(at: self.moment()))
            }
            timer.tolerance = 0.05
            RunLoop.current.add(timer, forMode: .common)
            poll = timer
        }
        refresh(.grid)
    }

    deinit {
        lockRetry?.invalidate()
        poll?.invalidate()
        detachAX()
    }

    // Asks the terminal again and samples meanwhile from the standing answer.
    func tabMayHaveMoved() {
        lookup(tab.moved(at: moment()))
        invalidate(.grid)
    }

    private func invalidate(_ change: Refresh) {
        if let previous = scheduled {
            if change.rawValue > previous.rawValue { scheduled = change }
            return
        }
        scheduled = change
        ObservationLoop.submit { [weak self] in
            guard let self, let change = self.scheduled else { return }
            self.scheduled = nil
            self.refresh(change)
        }
    }

    private func detachAX() {
        if let ax { CFRunLoopRemoveSource(CFRunLoopGetCurrent(), AXObserverGetRunLoopSource(ax), .commonModes) }
        scrollBar = nil
        text = nil
        targetWindow = nil
        ax = nil
        axApp = nil
        tab.detach()
    }

    // Follows the terminal process, and returns the lookup its tab owes.
    private func observe(_ app: NSRunningApplication, at moment: Moment) throws -> Question? {
        if pid != app.processIdentifier { try watch(app) }
        return tab.attach(app.processIdentifier, at: moment)
    }

    private func watch(_ app: NSRunningApplication) throws {
        detachAX()
        let element = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(element, 0.5)
        var observer: AXObserver?
        let created = AXObserverCreate(app.processIdentifier, onAXEvent, &observer)
        guard created == .success, let observer else { throw LocationFailure("Accessibility observer: \(created.rawValue)") }
        let notices = [kAXWindowMovedNotification, kAXWindowResizedNotification, kAXWindowMiniaturizedNotification,
                       kAXWindowDeminiaturizedNotification, kAXMainWindowChangedNotification,
                       kAXFocusedWindowChangedNotification, kAXFocusedUIElementChangedNotification,
                       kAXSelectedChildrenChangedNotification, kAXLayoutChangedNotification,
                       kAXUIElementDestroyedNotification, kAXWindowCreatedNotification]
        for notice in notices {
            let result = AXObserverAddNotification(observer, element, notice as CFString,
                                                   Unmanaged.passUnretained(self).toOpaque())
            guard result == .success || result == .notificationUnsupported else {
                throw LocationFailure("\(terminal.name) Accessibility \(notice): \(result.rawValue)")
            }
        }
        ax = observer
        axApp = element
        CFRunLoopAddSource(CFRunLoopGetCurrent(), AXObserverGetRunLoopSource(observer), .commonModes)
    }

    fileprivate func received(_ element: AXUIElement, _ notice: String) {
        if let targetWindow {
            let notifiedWindow: AXUIElement?
            if attribute(element, kAXRoleAttribute) as? String == kAXWindowRole {
                notifiedWindow = element
            } else if let window = attribute(element, kAXWindowAttribute), CFGetTypeID(window) == AXUIElementGetTypeID() {
                notifiedWindow = unsafeBitCast(window, to: AXUIElement.self)
            } else { notifiedWindow = nil }
            // [LAW:carrying-cost] Focus moving to another window of the
            // terminal changes only where the keyboard is, so it measures no
            // grid.
            if let notifiedWindow, !CFEqual(targetWindow, notifiedWindow) {
                if focusNotices.contains(notice) { invalidate(.position) }
                return
            }
        }
        // The screen's text changed: its marks may have moved, its grid has not.
        if notice == kAXValueChangedNotification, let text, CFEqual(text, element) {
            rows?.want()
            return
        }
        switch notice {
        case kAXWindowMovedNotification: invalidate(.position)
        case kAXValueChangedNotification, kAXWindowResizedNotification: invalidate(.grid)
        default: tabMayHaveMoved()
        }
    }

    private func observeScroll(_ element: AXUIElement) -> Bool {
        guard let ax else { return false }
        if scrollBar.map({ CFEqual($0, element) }) == true { return true }
        if let scrollBar { AXObserverRemoveNotification(ax, scrollBar, kAXValueChangedNotification as CFString) }
        let result = AXObserverAddNotification(ax, element, kAXValueChangedNotification as CFString,
                                               Unmanaged.passUnretained(self).toOpaque())
        scrollBar = result == .success ? element : nil
        return scrollBar != nil
    }

    // Follows changes to the text a screen's rows are read from. nil is a
    // text area followed, or a client whose rows this helper does not read;
    // otherwise why its changes cannot be followed.
    // [LAW:no-silent-failure] A screen whose changes go unheard would leave
    // the host's asks waiting on reads that never run, so a failed watch fails
    // the measurement the bar sits on, with Accessibility's error.
    private func watchText(_ element: AXUIElement) -> String? {
        guard rows != nil else { return nil }
        guard let ax else { return "Accessibility is not observing \(terminal.name), so its screen text cannot be followed" }
        if text.map({ CFEqual($0, element) }) == true { return nil }
        unwatchText()
        let result = AXObserverAddNotification(ax, element, kAXValueChangedNotification as CFString,
                                               Unmanaged.passUnretained(self).toOpaque())
        guard result == .success else {
            return "Accessibility would not report changes in \(terminal.name)'s screen text (AXError \(result.rawValue))"
        }
        text = element
        return nil
    }

    private func unwatchText() {
        if let ax, let text { AXObserverRemoveNotification(ax, text, kAXValueChangedNotification as CFString) }
        text = nil
    }

    // [LAW:one-source-of-truth] The marks are read against the grid the
    // panel is placed on, from the text area that grid was measured in. A tab
    // not measured has no grid to read against; measuring one wants a read.
    // [LAW:no-silent-failure] A read that fails is reported as itself, and
    // still serves the asks it began after, so the host shows why rather than
    // waiting. The grid it was read against stands.
    private func readScreen(_ served: Int, to printed: (WindowPrintedMarks) -> Void) {
        guard case let .visible(_, _, .measured(grid), _) = last else { return }
        let runs = text.flatMap { text in
            visibleText(text).flatMap { visible in
                markRuns(text: visible.string, location: visible.location, grid: grid, bounds: { boundsOf(text, $0) })
            }
        }
        printed(WindowPrintedMarks(pid: Int(client.pid), tty: client.tty, runs: runs ?? [], served: served,
                                   failure: runs == nil ? "Accessibility could not read \(terminal.name)'s screen text" : nil))
    }

    // Runs the lookup the tab question decided on, if it decided on one.
    private func lookup(_ question: Question?) {
        guard let question else { return }
        let pid = question.process
        let (terminal, tty, preferred, client) = (self.terminal, self.tabTTY, self.preferred, self.client)
        let land = { [weak self] (result: Result<TerminalLocation, Error>) in
            guard let self, case let .landed(next) = self.tab.land(result, for: question, at: self.moment())
            else { return }
            self.lookup(next)
            self.invalidate(.grid)
        }
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result {
                try client.verify()
                return try terminal.session(tty: tty, clientPID: client.pid, pid: pid, preferred: preferred)
            }
            ObservationLoop.submit { land(result) }
        }
    }

    private func moment() -> Moment {
        let session = CGSessionCopyCurrentDictionary() as? [String: Any]
        let sessionLock = SessionLockState.parse(session: session)
        return Moment(now: ProcessInfo.processInfo.systemUptime, sessionLock: sessionLock)
    }

    private func sample(_ change: Refresh, at moment: Moment) throws -> TerminalObservation {
        switch moment.sessionLock {
        case .locked: return .hidden("Screen locked")
        case .unknown: throw LocationFailure("Cannot determine whether the screen is locked")
        case .unlocked: break
        }
        guard AXIsProcessTrusted() else { throw LocationFailure("Accessibility permission required for the bar window") }
        guard let app = NSRunningApplication(processIdentifier: client.terminalPID), app.bundleIdentifier == terminal.rawValue else {
            detachAX()
            throw LocationFailure("\(terminal.name) is not running")
        }
        lookup(try observe(app, at: moment))
        guard let answer = tab.answer else { return .locating }
        let session: TerminalSession
        switch try answer.get() {
        case let .window(located): session = located
        case let .hidden(reason): return .hidden(reason)
        case .missing: throw LocationFailure("\(terminal.name) has no local window for \(tabTTY)")
        }
        guard session.selected else { return .hidden("Another terminal tab is selected") }
        guard !session.minimized, !app.isHidden, let frame = try screenFrame(session.window, pid: app.processIdentifier) else {
            return .hidden("Terminal window is hidden, minimized or on another Space")
        }
        let display = Display.containing(frame, in: displays)
        let sameDisplay = previousDisplay == display
        previousDisplay = display
        // [LAW:carrying-cost] A move or a focus change reads only the focus
        // attributes, of the window found when the grid was measured.
        if change != .grid, sameDisplay, case let .visible(id, old, grid, _) = last,
           id == session.window, old.size == frame.size {
            let translated: GridMeasurement
            if case let .measured(measurement) = grid {
                translated = .measured(CellGrid(firstCell: measurement.firstCell.offsetBy(
                    dx: frame.minX - old.minX, dy: frame.minY - old.minY),
                    columns: measurement.columns, rows: measurement.rows))
            } else { translated = grid }
            return .visible(window: id, frame: frame, grid: translated,
                            keyboard: self.keyboard(app: app, window: targetWindow, splits: session.nativeSplits))
        }
        targetWindow = axApp.flatMap { accessibleWindow(app: $0, frame: frame) }
        let keyboard = self.keyboard(app: app, window: targetWindow, splits: session.nativeSplits)
        guard let ttyGrid = TTYGrid(tty: tabTTY, display: display) else {
            return .visible(window: session.window, frame: frame, grid: .unavailable("Cannot read the terminal tab's grid dimensions"),
                            keyboard: keyboard)
        }
        if let reported = session.reportedGrid {
            return .visible(window: session.window, frame: frame,
                            grid: reported.measure(frame: frame, columns: ttyGrid.columns, rows: ttyGrid.rows),
                            keyboard: keyboard)
        }
        if let size = session.wezPaneSize {
            return .visible(window: session.window, frame: frame,
                            grid: size.measure(in: frame, scale: ttyGrid.backingScale, columns: ttyGrid.columns, rows: ttyGrid.rows),
                            keyboard: keyboard)
        }
        let grid = targetWindow.map {
            measureGrid(window: $0, frame: frame, session: session, terminal: terminal, tty: ttyGrid,
                        watchScroll: observeScroll, watchText: watchText)
        } ?? .unavailable("Accessibility could not identify this terminal's cell grid")
        return .visible(window: session.window, frame: frame, grid: grid, keyboard: keyboard)
    }

    // Where the terminal's keyboard focus is, read from Accessibility: the
    // focused window against the window at this tab's frame, and
    // whether the focused element is text in it.
    private func keyboard(app: NSRunningApplication, window: AXUIElement?, splits: Int) -> WindowAvailabilityKeyboard {
        let frontmost = NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier
        let focusedWindow = axApp.flatMap { element(attribute($0, kAXFocusedWindowAttribute)) }
        let focused = axApp.flatMap { element(attribute($0, kAXFocusedUIElementAttribute)) }
        let isTarget = window.flatMap { target in focusedWindow.map { CFEqual(target, $0) } }
        let isText = focused.map { node in
            attribute(node, kAXRoleAttribute) as? String == kAXTextAreaRole &&
                window.map { target in element(attribute(node, kAXWindowAttribute)).map { CFEqual(target, $0) } ?? false } ?? false
        } ?? false
        return keyboardFocus(frontmost: frontmost, splits: splits, focusedWindowIsTarget: isTarget, focusedIsText: isText)
    }

    private func refresh(_ change: Refresh) {
        let moment = moment()
        if moment.sessionLock == .unknown {
            scheduleLockRetry()
        } else {
            lockRetry?.invalidate()
            lockRetry = nil
        }
        var snapshot: TerminalObservation
        do { snapshot = try sample(change, at: moment) }
        catch { snapshot = .unavailable(error.localizedDescription) }
        // A single frame may be sampled across a resize. kitty supplies a
        // fresh native layout every half second; repeated disagreement cannot
        // keep a blank reservation indefinitely.
        if case let .visible(id, frame, .remeasuring(reason), keyboard) = snapshot {
            let now = ProcessInfo.processInfo.systemUptime
            if let began = remeasurementStarted {
                if now - began >= 2 { snapshot = .visible(window: id, frame: frame, grid: .unavailable(reason), keyboard: keyboard) }
            } else { remeasurementStarted = now }
        } else if case .locating = snapshot {
            // Discovery belongs to the same pending measurement.
        } else { remeasurementStarted = nil }
        let wasMeasured = last?.measured == true
        if snapshot != last { last = snapshot; report(snapshot) }
        // [LAW:carrying-cost] A newly measured grid can move the marks' rows:
        // a remeasure, or a tab that comes back measured however it was
        // refreshed. A move of a measured tab carries its grid, and the rows
        // with it. A tab no longer measured has no text to follow.
        if snapshot.measured {
            if change == .grid || !wasMeasured { rows?.want() }
        } else { unwatchText() }
    }

    // [LAW:no-silent-failure] Keep an unknown lock snapshot unavailable, then retry until the system provides a classifiable state.
    private func scheduleLockRetry() {
        guard lockRetry == nil else { return }
        let retry = Timer(timeInterval: 0.5, repeats: false) { [weak self] _ in
            guard let self else { return }
            self.lockRetry = nil
            self.refresh(.grid)
        }
        lockRetry = retry
        RunLoop.current.add(retry, forMode: .common)
    }
}
