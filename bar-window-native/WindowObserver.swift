import AppKit
import ApplicationServices

private enum Refresh: Int {
    case position, grid, session
}

private let onAXEvent: AXObserverCallback = { _, element, notification, context in
    guard let context else { return }
    let observer = Unmanaged<WindowObserver>.fromOpaque(context).takeUnretainedValue()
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

final class WindowObserver {
    private let client: AttachedClient
    private var tty: String { client.tty }
    private var terminal: LocalTerminal { client.terminal }
    private var previousDisplay: Display?
    private var targetWindow: AXUIElement?
    private var scrollBar: AXUIElement?
    private var exitWatch: DispatchSourceProcess?
    private let report: (TerminalObservation) -> Void
    private var listeners = [(NotificationCenter, NSObjectProtocol)]()
    private var poll: Timer?
    private var nextPoll = TimeInterval.zero
    private var drag: Any?
    private var ax: AXObserver?
    private var axApp: AXUIElement?
    private var pid: pid_t?
    private var tab = TabQuestion<Result<TerminalLocation, Error>>()
    // The window the standing answer names, tried first by the next lookup.
    private var preferred: CGWindowID? { (try? tab.answer?.get())?.windowID }
    private var remeasurementStarted: TimeInterval?
    private var last: TerminalObservation?
    private var scheduled: Refresh?

    init(client: AttachedClient, report: @escaping (TerminalObservation) -> Void) {
        self.client = client
        self.report = report
    }

    private func listen(_ center: NotificationCenter, _ name: Notification.Name,
                        _ effect: @escaping (Notification) -> Void) {
        listeners.append((center, center.addObserver(forName: name, object: nil, queue: .main, using: effect)))
    }

    func start(onClientExit: @escaping () -> Void) {
        let watch = DispatchSource.makeProcessSource(identifier: client.pid, eventMask: .exit, queue: .main)
        watch.setEventHandler { [weak self] in
            self?.report(.unavailable("Attaching tmux client exited"))
            onClientExit()
        }
        watch.activate()
        exitWatch = watch
        let workspace = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.didLaunchApplicationNotification, NSWorkspace.didTerminateApplicationNotification,
                     NSWorkspace.didHideApplicationNotification, NSWorkspace.didUnhideApplicationNotification,
                     NSWorkspace.didActivateApplicationNotification, NSWorkspace.didDeactivateApplicationNotification] {
            listen(workspace, name) { [weak self] note in
                guard let self, let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
                      app.bundleIdentifier == self.terminal.rawValue else { return }
                self.invalidate(.session)
            }
        }
        for name in [NSWorkspace.activeSpaceDidChangeNotification, NSWorkspace.sessionDidBecomeActiveNotification,
                     NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.screensDidWakeNotification] {
            listen(workspace, name) { [weak self] _ in self?.invalidate(.session) }
        }
        listen(.default, NSApplication.didChangeScreenParametersNotification) { [weak self] _ in self?.invalidate(.grid) }
        for name in ["com.apple.screenIsLocked", "com.apple.screenIsUnlocked"] {
            listen(DistributedNotificationCenter.default(), Notification.Name(name)) { [weak self] _ in self?.invalidate(.session) }
        }
        drag = NSEvent.addGlobalMonitorForEvents(matching: .leftMouseDragged) { [weak self] _ in
            guard let self, self.preferred != nil, self.pid == NSWorkspace.shared.frontmostApplication?.processIdentifier
            else { return }
            self.invalidate(.position)
        }
        if terminal.requiresSessionPolling {
            // Native GPU tabs and scrollback are not consistently exposed as AX
            // events. Refresh their authoritative session data without hiding
            // a correctly placed panel while the read-only query is in flight.
            let timer = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in
                guard let self, let pid = self.pid, self.tab.answer != nil, ProcessInfo.processInfo.systemUptime >= self.nextPoll,
                      (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool != true
                else { return }
                self.lookup(self.tab.recheck(), pid: pid)
            }
            timer.tolerance = 0.05
            RunLoop.main.add(timer, forMode: .common)
            poll = timer
        }
        refresh(.session)
    }

    deinit {
        for (center, token) in listeners { center.removeObserver(token) }
        exitWatch?.cancel()
        poll?.invalidate()
        if let drag { NSEvent.removeMonitor(drag) }
        detachAX()
    }

    fileprivate func invalidate(_ change: Refresh) {
        // The question moves when the event arrives, whatever the sample it
        // schedules then finds.
        if change == .session { tab.moved() }
        if let previous = scheduled {
            if change.rawValue > previous.rawValue { scheduled = change }
            return
        }
        scheduled = change
        DispatchQueue.main.async { [weak self] in
            guard let self, let change = self.scheduled else { return }
            self.scheduled = nil
            self.refresh(change)
        }
    }

    private func detachAX() {
        if let ax { CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(ax), .commonModes) }
        scrollBar = nil
        targetWindow = nil
        ax = nil
        axApp = nil
        pid = nil
        tab.forget()
    }

    private func observe(_ app: NSRunningApplication) throws {
        if pid == app.processIdentifier { return }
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
        pid = app.processIdentifier
        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .commonModes)
    }

    fileprivate func received(_ element: AXUIElement, _ notice: String) {
        if let targetWindow {
            let notifiedWindow: AXUIElement?
            if attribute(element, kAXRoleAttribute) as? String == kAXWindowRole {
                notifiedWindow = element
            } else if let window = attribute(element, kAXWindowAttribute), CFGetTypeID(window) == AXUIElementGetTypeID() {
                notifiedWindow = unsafeBitCast(window, to: AXUIElement.self)
            } else { notifiedWindow = nil }
            if let notifiedWindow, !CFEqual(targetWindow, notifiedWindow) { return }
        }
        switch notice {
        case kAXWindowMovedNotification: invalidate(.position)
        case kAXValueChangedNotification, kAXWindowResizedNotification: invalidate(.grid)
        default: invalidate(.session)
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

    // Runs the lookup for the question the tab owes, if it owes one.
    private func lookup(_ question: UInt64?, pid: pid_t) {
        guard let question else { return }
        let (terminal, tty, preferred, client) = (self.terminal, self.tty, self.preferred, self.client)
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let result = Result {
                try client.verify()
                return try terminal.session(tty: tty, clientPID: client.pid, pid: pid, preferred: preferred)
            }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.tab.land(result, question: question) else { return }
                if case .failure = result { self.nextPoll = ProcessInfo.processInfo.systemUptime + 5 }
                else { self.nextPoll = 0 }
                // The sample this schedules asks again if events moved the
                // question while this one ran.
                self.invalidate(.grid)
            }
        }
    }

    private func sample(_ change: Refresh) throws -> TerminalObservation {
        if (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool == true {
            return .hidden("Screen locked")
        }
        guard AXIsProcessTrusted() else { throw LocationFailure("Accessibility permission required for the bar window") }
        guard let app = NSRunningApplication(processIdentifier: client.terminalPID), app.bundleIdentifier == terminal.rawValue else {
            detachAX()
            throw LocationFailure("\(terminal.name) is not running")
        }
        try observe(app)
        lookup(tab.ask(), pid: app.processIdentifier)
        guard let answer = tab.answer else { return .locating }
        let session: TerminalSession
        switch try answer.get() {
        case let .window(located): session = located
        case let .hidden(reason): return .hidden(reason)
        case .missing: throw LocationFailure("\(terminal.name) has no local window for \(tty)")
        }
        guard session.selected else { return .hidden("Another terminal tab is selected") }
        guard !session.minimized, !app.isHidden, let frame = try screenFrame(session.window, pid: app.processIdentifier) else {
            return .hidden("Terminal window is hidden, minimized or on another Space")
        }
        let display = Display.containing(frame)
        let sameDisplay = previousDisplay == display
        previousDisplay = display
        if change == .position, sameDisplay, case let .visible(id, old, grid) = last,
           id == session.window, old.size == frame.size {
            let translated: GridMeasurement
            if case let .measured(measurement) = grid {
                translated = .measured(CellGrid(firstCell: measurement.firstCell.offsetBy(
                    dx: frame.minX - old.minX, dy: frame.minY - old.minY),
                    columns: measurement.columns, rows: measurement.rows))
            } else { translated = grid }
            return .visible(window: id, frame: frame, grid: translated)
        }
        guard let ttyGrid = TTYGrid(tty: tty, display: display) else {
            return .visible(window: session.window, frame: frame, grid: .unavailable("Cannot read attaching tty grid dimensions"))
        }
        if let reported = session.reportedGrid {
            return .visible(window: session.window, frame: frame,
                            grid: reported.measure(frame: frame, columns: ttyGrid.columns, rows: ttyGrid.rows))
        }
        if let size = session.wezPaneSize {
            return .visible(window: session.window, frame: frame,
                            grid: size.measure(in: frame, scale: ttyGrid.backingScale, columns: ttyGrid.columns, rows: ttyGrid.rows))
        }
        targetWindow = axApp.flatMap { accessibleWindow(app: $0, frame: frame) }
        let grid = targetWindow.map {
            measureGrid(window: $0, frame: frame, session: session, terminal: terminal, tty: ttyGrid, watchScroll: observeScroll)
        } ?? .unavailable("Accessibility could not identify this terminal's cell grid")
        return .visible(window: session.window, frame: frame, grid: grid)
    }

    private func refresh(_ change: Refresh) {
        var snapshot: TerminalObservation
        do { snapshot = try sample(change) }
        catch { snapshot = .unavailable(error.localizedDescription) }
        // A single frame may be sampled across a resize. kitty supplies a
        // fresh native layout every half second; repeated disagreement cannot
        // keep a blank reservation indefinitely.
        if case let .visible(id, frame, .remeasuring(reason)) = snapshot {
            let now = ProcessInfo.processInfo.systemUptime
            if let began = remeasurementStarted {
                if now - began >= 2 { snapshot = .visible(window: id, frame: frame, grid: .unavailable(reason)) }
            } else { remeasurementStarted = now }
        } else if case .locating = snapshot {
            // Discovery belongs to the same pending measurement.
        } else { remeasurementStarted = nil }
        if snapshot != last { last = snapshot; report(snapshot) }
    }
}
