import AppKit
import ApplicationServices

extension WindowStatusline {
    // AX ranges count UTF-16 units, including every combining scalar on a
    // single cell. A partial footer during a redraw cannot place the panel.
    func printed(in text: NSString, row: (Int) -> Int?) -> WindowPrinted? {
        func index(_ mark: String) -> Int? {
            let range = text.range(of: mark, options: [.literal, .backwards])
            return range.location == NSNotFound ? nil : range.location
        }
        let starts: [(String, WindowPrintedVia, Bool)] = [
            (poll, .poll, false), (juiced, .juiced, false),
            (onePoll, .poll, true), (oneJuiced, .juiced, true)
        ]
        let hits = starts.compactMap { mark, via, single in
            index(mark).map { ($0, via, single) }
        }
        guard hits.count == 1, let (start, via, single) = hits.first,
              let top = row(start) else { return nil }
        if single { return WindowPrinted(via: via, top: top, rows: 1) }
        guard let last = index(end), last > start, let bottom = row(last), bottom > top else { return nil }
        return WindowPrinted(via: via, top: top, rows: bottom - top + 1)
    }
}

struct DirectPlacement: Equatable {
    let observation: TerminalObservation
    var printed: WindowPrinted? = nil
}

private extension TextViewport {
    func visibleText() -> (NSString, Int)? {
        var range = CFRange()
        guard !showingHistory, attribute(text, kAXNumberOfCharactersAttribute) != nil,
              let visible = attribute(text, kAXVisibleCharacterRangeAttribute),
              unpack(visible, .cfRange, into: &range), range.length > 0,
              let value = parameter(text, kAXStringForRangeParameterizedAttribute, visible) as? NSString
        else { return nil }
        return (value, range.location)
    }

    func row(at index: Int, in grid: CellGrid) -> Int? {
        var range = CFRange(location: index, length: 1)
        var rect = CGRect.zero
        guard let ax = AXValueCreate(.cfRange, &range),
              unpack(parameter(text, kAXBoundsForRangeParameterizedAttribute, ax), .cgRect, into: &rect)
        else { return nil }
        let offset = (rect.minY - grid.firstCell.minY) / grid.firstCell.height
        guard offset.isFinite, offset >= -0.05, offset < CGFloat(grid.rows),
              abs(offset.rounded() - offset) < 0.05 else { return nil }
        return Int(offset.rounded())
    }
}

// [LAW:effects-at-boundaries] A direct statusline identifies its own text
// area. The process supplies the tty dimensions, Accessibility supplies the
// printed edges and WindowServer supplies the window to order above.
final class DirectStatusline {
    private let target: WindowStatusline
    private let client: AttachedClient
    private let app: AXUIElement
    private let report: (DirectPlacement) -> Void
    private var window: AXUIElement?
    private var timer: Timer?
    private var observer: AXObserver?
    private var pending = false
    private var last: DirectPlacement?

    init(_ target: WindowStatusline, report: @escaping (DirectPlacement) -> Void) throws {
        guard let pid = pid_t(exactly: target.pid), pid > 1 else { throw LocationFailure("Invalid Claude PID") }
        self.target = target
        self.report = report
        client = try AttachedClient(pid: pid)
        app = AXUIElementCreateApplication(client.terminalPID)
        AXUIElementSetMessagingTimeout(app, 0.3)
    }

    func start() {
        // Terminals can omit AX notifications for a screen update or a tab
        // switch. Recheck the visible text even when no event arrived.
        let timer = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in self?.refresh() }
        timer.tolerance = 0.05
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
        refresh()
    }

    deinit {
        timer?.invalidate()
        if let observer {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .commonModes)
        }
    }

    private func listen() {
        guard observer == nil else { return }
        let notify: AXObserverCallback = { _, _, _, context in
            guard let context else { return }
            Unmanaged<DirectStatusline>.fromOpaque(context).takeUnretainedValue().invalidate()
        }
        var made: AXObserver?
        guard AXObserverCreate(client.terminalPID, notify, &made) == .success, let made else { return }
        for notice in [kAXWindowMovedNotification, kAXWindowResizedNotification, kAXWindowMiniaturizedNotification,
                       kAXWindowDeminiaturizedNotification, kAXFocusedUIElementChangedNotification,
                       kAXSelectedChildrenChangedNotification, kAXValueChangedNotification] {
            AXObserverAddNotification(made, app, notice as CFString, Unmanaged.passUnretained(self).toOpaque())
        }
        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(made), .commonModes)
        observer = made
    }

    private func invalidate() {
        guard !pending else { return }
        pending = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in
            self?.pending = false
            self?.refresh()
        }
    }

    private func refresh() {
        let placement: DirectPlacement
        do { placement = try sample() }
        catch { placement = DirectPlacement(observation: .unavailable(error.localizedDescription)) }
        guard last != placement else { return }
        last = placement
        report(placement)
    }

    private func sample() throws -> DirectPlacement {
        try client.verify()
        guard AXIsProcessTrusted() else {
            throw LocationFailure("Allow Candybar in System Settings → Privacy & Security → Accessibility to place the WebKit window")
        }
        listen()
        let hidden = DirectPlacement(observation: .hidden("Claude's statusline is off screen"))
        guard SessionLockState.parse(session: CGSessionCopyCurrentDictionary() as? [String: Any]) == .unlocked,
              let windows = attribute(app, kAXWindowsAttribute) as? [AXUIElement],
              let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                                     kCGNullWindowID) as? [[String: Any]] else { return hidden }
        let onScreen = list.filter {
            $0[kCGWindowOwnerPID as String] as? pid_t == client.terminalPID &&
            $0[kCGWindowLayer as String] as? Int == NSWindow.Level.normal.rawValue
        }
        // Try the previous window first. Walking its current children again
        // excludes a background tab whose old AX text area is still alive.
        var candidates = windows
        if let window, let i = candidates.firstIndex(of: window) { candidates.swapAt(i, 0) }
        for candidate in candidates {
            guard let frame = frameOf(candidate) else { continue }
            let ids = onScreen.compactMap { entry -> CGWindowID? in
                guard let bounds = entry[kCGWindowBounds as String] as? NSDictionary,
                      let actual = CGRect(dictionaryRepresentation: bounds),
                      abs(actual.minX - frame.minX) < 1, abs(actual.minY - frame.minY) < 1,
                      abs(actual.width - frame.width) < 1, abs(actual.height - frame.height) < 1
                else { return nil }
                return entry[kCGWindowNumber as String] as? CGWindowID
            }
            guard ids.count == 1, let id = ids.first else { continue }
            for view in textViewports(in: candidate, frame: frame) {
                guard let (text, base) = view.visibleText() else { continue }
                var measured: CellGrid?
                let printed = target.printed(in: text) { index in
                    if measured == nil, let size = TTYGrid(tty: client.terminalTTY, display: Display.containing(frame)) {
                        measured = view.measure(size, terminal: client.terminal)
                    }
                    return measured.flatMap { view.row(at: base + index, in: $0) }
                }
                guard let grid = measured, let printed else { continue }
                window = candidate
                return DirectPlacement(observation: .visible(window: id, frame: frame, grid: .measured(grid)),
                                       printed: printed)
            }
        }
        return hidden
    }
}
