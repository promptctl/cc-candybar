import AppKit

enum PanelOrder: Equatable {
    // `statuslineCovered`: normal windows above the terminal cover all of the statusline.
    case floating, relative(alreadyPlaced: Bool), statuslineCovered, hidden, unavailable

    // WindowServer supplies front-to-back order. A sibling session's panel can
    // sit between us and the terminal without either session needing to move.
    // `area` is the statusline the panel covers, in WindowServer coordinates.
    static func resolve(windows: [[String: Any]]?, terminal: CGWindowID, panel: CGWindowID, area: CGRect,
                        isHelper: (pid_t) -> Bool) -> PanelOrder {
        guard let windows else { return .unavailable }
        var sawPanel = false
        var windowAbove = false
        var windowBetween = false
        var covers = [CGRect]()
        for row in windows {
            guard let id = row[kCGWindowNumber as String] as? CGWindowID else { continue }
            if id == terminal {
                if !windowAbove { return .floating }
                // [LAW:types-are-the-program] Rows that normal windows hide are
                // no place for a panel. Ordered out, it costs nothing and shows
                // nothing stale. Anything else that hides an ordered-in panel,
                // such as a sibling session's panel, is read from its occlusion.
                if area.isHidden(by: covers) { return .statuslineCovered }
                return .relative(alreadyPlaced: sawPanel && !windowBetween)
            }
            if id == panel { sawPanel = true; continue }
            guard row[kCGWindowLayer as String] as? Int == NSWindow.Level.normal.rawValue,
                  let pid = row[kCGWindowOwnerPID as String] as? pid_t, !isHelper(pid) else { continue }
            // Every such window stands above the terminal and orders the panel.
            // Only one that can be seen, with bounds that can be read, covers.
            windowAbove = true
            if sawPanel { windowBetween = true }
            if let alpha = row[kCGWindowAlpha as String] as? Double, alpha > 0,
               let bounds = row[kCGWindowBounds as String] as? NSDictionary,
               let frame = CGRect(dictionaryRepresentation: bounds) { covers.append(frame) }
        }
        return .hidden
    }
}

extension CGRect {
    // AppKit puts the origin at the primary display's bottom-left corner and
    // WindowServer at its top-left. The flip is its own inverse.
    func flipped(within primary: CGRect) -> CGRect {
        CGRect(x: minX, y: primary.maxY - maxY, width: width, height: height)
    }

    // Whether the union of `windows` leaves no point of this rectangle showing.
    func isHidden(by windows: [CGRect]) -> Bool {
        windows.reduce([self]) { showing, window in showing.flatMap { $0.outside(window) } }.isEmpty
    }

    // The parts of this rectangle outside `window`: at most a band above and
    // below it and one on each side.
    private func outside(_ window: CGRect) -> [CGRect] {
        let cut = intersection(window)
        guard !cut.isEmpty else { return [self] }
        return [CGRect(x: minX, y: minY, width: width, height: cut.minY - minY),
                CGRect(x: minX, y: cut.maxY, width: width, height: maxY - cut.maxY),
                CGRect(x: minX, y: cut.minY, width: cut.minX - minX, height: cut.height),
                CGRect(x: cut.maxX, y: cut.minY, width: maxX - cut.maxX, height: cut.height)]
            .filter { !$0.isEmpty }
    }
}

// How the panel stands with the person, which decides what its page draws.
// `drawn` runs once the receiver has taken the report.
typealias PanelPresence = (WindowPanelStateState, String, _ drawn: @escaping () -> Void) -> Void

final class PanelStacking {
    // [LAW:types-are-the-program] How far the page has come toward the panel's
    // next return. An ordered-out panel still holds the picture it left with,
    // so it is ordered in only once its page has drawn the latest one.
    private enum Return: Equatable { case unasked, drawing(ask: Int), drawn }

    private let panel: NSPanel
    private let report: PanelPresence
    private let executable = NSRunningApplication.current.executableURL
    private var timer: Timer?
    private var target: CGWindowID?
    private var area = CGRect.null
    private var asks = 0
    private var comeback = Return.unasked

    init(_ panel: NSPanel, report: @escaping PanelPresence) {
        self.panel = panel
        self.report = report
    }
    deinit { timer?.invalidate() }

    // `area` is where the panel sits, in WindowServer coordinates.
    func attach(to terminal: CGWindowID, area: CGRect) {
        self.area = area
        guard target != terminal else { return }
        target = terminal
        refresh()
        if timer == nil {
            // Raises do not always change the focused window or deliver AX events.
            let timer = Timer(timeInterval: 0.15, repeats: true) { [weak self] _ in self?.refresh() }
            timer.tolerance = 0.025
            RunLoop.main.add(timer, forMode: .common)
            self.timer = timer
        }
    }

    func hide() {
        timer?.invalidate()
        timer = nil
        target = nil
        leave()
    }

    private func leave() {
        if panel.isVisible { panel.orderOut(nil) }
        comeback = .unasked
    }

    private func refresh() {
        guard let target else { return }
        let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
        let order = PanelOrder.resolve(windows: windows as? [[String: Any]], terminal: target,
                                       panel: CGWindowID(panel.windowNumber), area: area) { pid in
            guard let executable = self.executable else { return false }
            return NSRunningApplication(processIdentifier: pid)?.executableURL == executable
        }
        switch order {
        case .floating: show(.floating, placed: panel.level == .floating) { $0.orderFrontRegardless() }
        case let .relative(alreadyPlaced):
            show(.normal, placed: panel.level == .normal && alreadyPlaced) { $0.order(.above, relativeTo: Int(target)) }
        case .statuslineCovered: depart(.hidden, "Claude's statusline is covered by another window")
        case .hidden: depart(.hidden, "Terminal window is off screen")
        case .unavailable: depart(.unavailable, "WindowServer could not read window order")
        }
    }

    private func depart(_ state: WindowPanelStateState, _ reason: String) {
        leave()
        report(state, reason) {}
    }

    private func show(_ level: NSWindow.Level, placed: Bool, order: @escaping (NSPanel) -> Void) {
        guard panel.isVisible else { return comeBack(level, order) }
        if !placed {
            panel.level = level
            order(panel)
        }
        presentShown()
    }

    private func comeBack(_ level: NSWindow.Level, _ order: @escaping (NSPanel) -> Void) {
        switch comeback {
        case .unasked:
            asks += 1
            let ask = asks
            comeback = .drawing(ask: ask)
            report(.covered, "Panel is returning") { [weak self] in
                guard let self, self.comeback == .drawing(ask: ask) else { return }
                self.comeback = .drawn
                self.refresh()
            }
        case .drawing: return
        case .drawn:
            comeback = .unasked
            panel.level = level
            order(panel)
            presentShown()
        }
    }

    // [LAW:effects-at-boundaries] Native occlusion, not NSWindow.isVisible,
    // decides whether the child can present pixels. An occluded panel is still
    // ordered in, so its page keeps its picture current without a clock.
    private func presentShown() {
        panel.occlusionState.contains(.visible)
            ? report(.ready, "") {}
            : report(.covered, "Panel is fully obscured") {}
    }
}
