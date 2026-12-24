import AppKit
import ApplicationServices

// The notices that say the keyboard may have moved within the terminal app:
// to another window, tab or element.
private let focusNotices = [kAXFocusedWindowChangedNotification, kAXFocusedUIElementChangedNotification,
                            kAXMainWindowChangedNotification, kAXSelectedChildrenChangedNotification,
                            kAXTitleChangedNotification, kAXWindowCreatedNotification,
                            kAXUIElementDestroyedNotification]

private let onFocusNotice: AXObserverCallback = { _, _, _, context in
    guard let context else { return }
    Unmanaged<FocusNotices>.fromOpaque(context).takeUnretainedValue().watch?.noticed()
}

// [LAW:no-ambient-temporal-coupling] What Accessibility holds, unretained, as
// its notices' context: it outlives the watch until the observer leaves the
// observation loop, so a notice already queued finds no watch, never a freed one.
private final class FocusNotices {
    weak var watch: KeyboardWatch?
}

// An attribute's value as an Accessibility element, when it is one.
private func element(_ value: CFTypeRef?) -> AXUIElement? {
    guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return unsafeBitCast(value, to: AXUIElement.self)
}

// [LAW:types-are-the-program] Where the keyboard is, among the watched
// clients: in the tab of these, or in none of them, and why.
enum KeyboardAt: Equatable {
    case at([WindowViewer])
    case none(String)
}

// A watched client, resolved once to its terminal and to how that terminal's
// focused tab names it.
struct WatchedClient {
    let viewer: WindowViewer
    let terminalPID: pid_t
    let member: TabMember
}

// [LAW:effects-at-boundaries] Where the keyboard is among the watched clients,
// from what Accessibility shows of the terminal at `pid` and the tab that
// terminal says is focused.
func keyboardAt(_ focus: KeyboardFocus, terminal: String, pid: pid_t, tab: FocusedTab,
                watched: [WatchedClient]) -> KeyboardAt {
    switch focus {
    case .elsewhere: return .none("Keyboard focus is in another \(terminal) window")
    case .unknown: return .none("Accessibility cannot tell which \(terminal) split has the keyboard")
    case .focused:
        let clients = watched.filter { $0.terminalPID == pid && tab.members.contains($0.member) }.map(\.viewer)
        return clients.isEmpty ? .none("Keyboard focus is in a \(terminal) tab no WebKit session prints in") : .at(clients)
    }
}

// [LAW:one-source-of-truth] Where the keyboard is is one fact about the
// machine, so one watch reads it for every client: it follows only the
// frontmost terminal, and each change there costs one read of that terminal's
// focused tab, however many sessions are watched.
// [LAW:effects-at-boundaries] Workspace notices arrive on main; everything
// else runs on the observation loop, and the report is delivered on main.
final class KeyboardWatch {
    private let report: (KeyboardAt) -> Void
    private var listeners = [(NotificationCenter, NSObjectProtocol)]()
    // Observation loop state.
    private var watched = [WatchedClient]()
    // [LAW:no-silent-failure] Clients asked for whose terminal is not found
    // yet, with the reason last logged for each: tried again whenever the
    // frontmost app changes, when one of them could take the keyboard.
    private var unresolved = [(viewer: WindowViewer, why: String?)]()
    private var followed: (app: NSRunningApplication, terminal: LocalTerminal, ax: AXObserver, element: AXUIElement)?
    private var poll: Timer?
    private var asking = false
    private var again = false
    private var last: KeyboardAt?
    private let notices = FocusNotices()

    init(report: @escaping (KeyboardAt) -> Void) {
        self.report = report
        notices.watch = self
        let workspace = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.didDeactivateApplicationNotification,
                     NSWorkspace.didHideApplicationNotification, NSWorkspace.didTerminateApplicationNotification,
                     NSWorkspace.activeSpaceDidChangeNotification, NSWorkspace.sessionDidBecomeActiveNotification,
                     NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.screensDidWakeNotification] {
            listen(workspace, name)
        }
        for name in ["com.apple.screenIsLocked", "com.apple.screenIsUnlocked"] {
            listen(DistributedNotificationCenter.default(), Notification.Name(name))
        }
    }

    private func listen(_ center: NotificationCenter, _ name: Notification.Name) {
        let token = center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
            ObservationLoop.submit { self?.frontmostChanged() }
        }
        listeners.append((center, token))
    }

    deinit {
        for (center, token) in listeners { center.removeObserver(token) }
        // No loop work holds the watch once it ends, so its loop state is read
        // here and retired on the loop it was installed on.
        let (ax, poll, notices) = (followed?.ax, self.poll, self.notices)
        ObservationLoop.submit {
            poll?.invalidate()
            if let ax { CFRunLoopRemoveSource(CFRunLoopGetCurrent(), AXObserverGetRunLoopSource(ax), .commonModes) }
            withExtendedLifetime(notices) {}
        }
    }

    // The clients the keyboard may be in. None stops the watch.
    func watch(_ clients: [WindowViewer]) {
        ObservationLoop.submit { [self] in
            watched = []
            unresolved = clients.map { ($0, nil) }
            frontmostChanged()
        }
    }

    // A client with no local terminal (over SSH, or gone) is in no tab the
    // keyboard can be in. Each new reason one is not is logged.
    private func resolve() {
        unresolved = unresolved.compactMap { viewer, logged in
            do {
                guard let pid = pid_t(exactly: viewer.pid) else { throw LocationFailure("Invalid client pid") }
                let client = try AttachedClient(pid: pid, tty: viewer.tty)
                watched.append(WatchedClient(viewer: viewer, terminalPID: client.terminalPID,
                                             member: client.terminal.member(of: client)))
                return nil
            } catch {
                let why = error.localizedDescription
                if why != logged { fputs("Keyboard watch: client \(viewer.pid) \(viewer.tty): \(why)\n", stderr) }
                return (viewer, why)
            }
        }
    }

    fileprivate func noticed() { ask() }

    private func frontmostChanged() {
        resolve()
        let front = NSWorkspace.shared.frontmostApplication
        let terminal = front.flatMap { $0.bundleIdentifier }.flatMap(LocalTerminal.init(rawValue:))
        guard !watched.isEmpty else {
            unfollow()
            return say(.none(unresolved.isEmpty ? "No WebKit session's terminal is watched"
                                                : "No watched client's terminal is found"))
        }
        switch SessionLockState.parse(session: CGSessionCopyCurrentDictionary() as? [String: Any]) {
        case .locked:
            unfollow()
            return say(.none("Screen locked"))
        case .unknown, .unlocked: break
        }
        guard let front, let terminal else {
            unfollow()
            return say(.none("Keyboard focus is in \(front?.localizedName ?? "no application")"))
        }
        if followed?.app.processIdentifier != front.processIdentifier {
            unfollow()
            do { try follow(front, terminal) } catch { return say(.none(error.localizedDescription)) }
        }
        ask()
    }

    private func follow(_ app: NSRunningApplication, _ terminal: LocalTerminal) throws {
        let (observer, element) = try observeApplication(app.processIdentifier, terminal: terminal.name, notices: focusNotices,
                                                         callback: onFocusNotice,
                                                         context: Unmanaged.passUnretained(notices).toOpaque())
        followed = (app, terminal, observer, element)
        // A GPU terminal posts no notice when its tab changes, so its focused
        // tab is read again every half second, and only while it is frontmost.
        if terminal.requiresSessionPolling {
            let timer = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in self?.ask() }
            timer.tolerance = 0.05
            RunLoop.current.add(timer, forMode: .common)
            poll = timer
        }
    }

    private func unfollow() {
        poll?.invalidate()
        poll = nil
        if let ax = followed?.ax { CFRunLoopRemoveSource(CFRunLoopGetCurrent(), AXObserverGetRunLoopSource(ax), .commonModes) }
        followed = nil
    }

    // [LAW:no-ambient-temporal-coupling] One read at a time; a reason that
    // arrives during it is served by one read after it.
    private func ask() {
        guard let current = followed else { return }
        if asking { again = true; return }
        asking = true
        let (pid, terminal) = (current.app.processIdentifier, current.terminal)
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result { try terminal.focusedTab(pid: pid) }
            ObservationLoop.submit { [self] in
                asking = false
                if followed?.app.processIdentifier == pid { land(result, terminal: terminal, pid: pid) }
                if again { again = false; ask() }
            }
        }
    }

    private func land(_ result: Result<FocusedTab?, Error>, terminal: LocalTerminal, pid: pid_t) {
        let tab: FocusedTab
        switch result {
        case let .failure(error): return say(.none(error.localizedDescription))
        case .success(nil): return say(.none("\(terminal.name) has no window"))
        case let .success(found?): tab = found
        }
        let app = followed?.element
        let frame: CGRect?
        do { frame = try screenFrame(tab.window, pid: pid, onscreenOnly: false) }
        catch { return say(.none(error.localizedDescription)) }
        let target = frame.flatMap { frame in app.flatMap { accessibleWindow(app: $0, frame: frame) } }
        let focusedWindow = app.flatMap { element(attribute($0, kAXFocusedWindowAttribute)) }
        let focused = app.flatMap { element(attribute($0, kAXFocusedUIElementAttribute)) }
        let isText = focused.map { node in
            attribute(node, kAXRoleAttribute) as? String == kAXTextAreaRole &&
                target.map { target in element(attribute(node, kAXWindowAttribute)).map { CFEqual(target, $0) } ?? false } ?? false
        } ?? false
        let focus = keyboardFocus(frontmost: NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
                                  splits: tab.members.count,
                                  focusedWindowIsTarget: target.flatMap { t in focusedWindow.map { CFEqual(t, $0) } },
                                  focusedIsText: isText)
        say(keyboardAt(focus, terminal: terminal.name, pid: pid, tab: tab, watched: watched))
    }

    // [LAW:carrying-cost] Only a change is reported.
    private func say(_ at: KeyboardAt) {
        guard at != last else { return }
        last = at
        DispatchQueue.main.async { self.report(at) }
    }
}
