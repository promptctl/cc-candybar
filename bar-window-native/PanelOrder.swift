import AppKit

enum PanelOrder: Equatable {
    // `statuslineCovered`: normal windows above the terminal cover all of the statusline.
    case floating, relative(alreadyPlaced: Bool), statuslineCovered, hidden, unavailable

    // WindowServer supplies front-to-back order. A sibling session's panel can
    // sit between us and the terminal without either session needing to move.
    // `area` is the statusline the panel covers, in WindowServer coordinates.
    static func resolve(windows: [[String: Any]]?, terminal: CGWindowID, panel: Int, area: CGRect,
                        isHelper: (pid_t) -> Bool) -> PanelOrder {
        guard let windows else { return .unavailable }
        // [LAW:one-source-of-truth] Neighbours in normal-window order
        // have the same number of ordinary windows above them.
        var above = 0
        var abovePanel: Int?
        var covers = [CGRect]()
        for row in windows {
            guard let id = row[kCGWindowNumber as String] as? CGWindowID else { continue }
            if id == terminal {
                if above == 0 { return .floating }
                // [LAW:types-are-the-program] Rows that normal windows hide are
                // no place for a panel. Ordered out, it costs nothing and shows
                // nothing stale. Anything else that hides an ordered-in panel,
                // such as a sibling session's panel, is read from its occlusion.
                if area.isHidden(by: covers) { return .statuslineCovered }
                return .relative(alreadyPlaced: abovePanel == above)
            }
            // [LAW:types-are-the-program] A deferred AppKit panel can still
            // have windowNumber -1. It matches no row until first ordered in.
            if Int(id) == panel { abovePanel = above; continue }
            guard row[kCGWindowLayer as String] as? Int == NSWindow.Level.normal.rawValue,
                  let pid = row[kCGWindowOwnerPID as String] as? pid_t, !isHelper(pid) else { continue }
            // Every such window stands above the terminal and orders the panel.
            // Only opaque windows with known bounds can hide every pixel.
            above += 1
            if let alpha = row[kCGWindowAlpha as String] as? Double, alpha == 1,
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

// [LAW:types-are-the-program] Only a return asks the page for a drawing.
// A panel already ordered in behind another panel owes no reply.
enum PanelPresence {
    case ready, obscured, returning(drawn: () -> Void), hidden(String), unavailable(String)

    var message: (state: WindowPanelStateState, reason: String) {
        switch self {
        case .ready: return (.ready, "")
        case .obscured: return (.covered, "Panel is fully obscured")
        case .returning: return (.covered, "Panel is returning")
        case let .hidden(reason): return (.hidden, reason)
        case let .unavailable(reason): return (.unavailable, reason)
        }
    }
}

// [LAW:types-are-the-program] A change from A to B and back to A still
// needs the last fit. Only its reply can release the panel for placement.
final class PanelFit {
    typealias Send = (WindowMetrics, @escaping () -> Void) -> Void
    private enum State: Equatable { case unmeasured, fitting(CGSize, UUID), fitted(CGSize) }
    private var state = State.unmeasured
    private let send: Send

    init(_ send: @escaping Send) { self.send = send }

    func ready(_ cell: CGSize, realign: @escaping () -> Void) -> Bool {
        switch state {
        case .fitted(cell): return true
        case .fitting(cell, _): return false
        default:
            let request = State.fitting(cell, UUID())
            state = request
            send(WindowMetrics(height: cell.height, width: cell.width)) { [weak self] in
                guard let self, self.state == request else { return }
                self.state = .fitted(cell)
                realign()
            }
            return false
        }
    }
}

// [LAW:types-are-the-program] One outstanding WindowServer query per
// panel. Timer ticks can share it. A move, hide or finished drawing needs
// a fresh answer even when the panel returns to exactly the same position.
final class PanelOrderReader {
    private enum State { case idle, reading, superseded }
    private var state = State.idle

    func invalidate() {
        if state == .reading { state = .superseded }
    }

    func read(_ query: @escaping () -> PanelOrder, then apply: @escaping (PanelOrder?) -> Void) {
        guard state == .idle else { return }
        state = .reading
        DispatchQueue.global(qos: .userInitiated).async {
            let answer = query()
            DispatchQueue.main.async {
                let current = self.state == .reading
                self.state = .idle
                apply(current ? answer : nil)
            }
        }
    }
}

final class PanelStacking {
    // [LAW:types-are-the-program] How far the page has come toward the panel's
    // next return. An ordered-out or fully obscured panel needs a fresh
    // drawing, including when the native window remains ordered in.
    private enum Return: Equatable { case unasked, drawing(UUID), drawn }

    // [LAW:single-enforcer] Where the panel is stacked, and the placement that
    // attached it, which alone hears how that goes. A hide drops both, so no
    // report from an earlier attach can reach another session.
    private struct Target {
        let terminal: CGWindowID
        let area: CGRect
        let report: (PanelPresence) -> Void
    }

    private let panel: NSPanel
    private let executable = NSRunningApplication.current.executableURL
    private let orders = PanelOrderReader()
    private var timer: Timer?
    private var target: Target?
    private var comeback = Return.unasked

    init(_ panel: NSPanel) { self.panel = panel }
    deinit { timer?.invalidate() }

    // `area` is where the panel sits, in WindowServer coordinates. The fit is
    // the holder's own: each session's page hears its cell size once.
    func attach(to terminal: CGWindowID, area: CGRect, cell: CGSize, fit: PanelFit,
                report: @escaping (PanelPresence) -> Void, realign: @escaping () -> Void) {
        // [LAW:no-ambient-temporal-coupling] Neither an earlier drawing
        // reply nor the ordering timer can show a grid still being fitted.
        guard fit.ready(cell, realign: realign) else {
            hide()
            return report(.hidden("Fitting terminal cells"))
        }
        if let target, target.terminal == terminal, target.area == area { return }
        // The old terminal may float above a window that covers the new one.
        // Keep its fitted drawing off screen until the new order is known.
        if let target, target.terminal != terminal, panel.isVisible { panel.orderOut(nil) }
        orders.invalidate()
        target = Target(terminal: terminal, area: area, report: report)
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
        orders.invalidate()
        target = nil
        leave()
    }

    private func leave() {
        if panel.isVisible { panel.orderOut(nil) }
        comeback = .unasked
    }

    private func refresh() {
        guard let target else { return }
        // [LAW:effects-at-boundaries] Only the main thread reads the panel.
        let number = panel.windowNumber
        orders.read { [executable] in
            let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
            return PanelOrder.resolve(windows: windows as? [[String: Any]], terminal: target.terminal,
                                      panel: number, area: target.area) { pid in
                guard let executable else { return false }
                return NSRunningApplication(processIdentifier: pid)?.executableURL == executable
            }
        } then: { [weak self] order in
            guard let self else { return }
            guard let order else { return self.refresh() }
            self.apply(order, to: target)
        }
    }

    private func apply(_ order: PanelOrder, to target: Target) {
        let report = target.report
        switch order {
        case .floating: show(.floating, placed: true, report: report) { $0.orderFrontRegardless() }
        case let .relative(alreadyPlaced):
            show(.normal, placed: alreadyPlaced, report: report) { $0.order(.above, relativeTo: Int(target.terminal)) }
        case .statuslineCovered: depart(.hidden("Claude's statusline is covered by another window"), report)
        case .hidden: depart(.hidden("Terminal window is off screen"), report)
        case .unavailable: depart(.unavailable("WindowServer could not read window order"), report)
        }
    }

    private func depart(_ presence: PanelPresence, _ report: (PanelPresence) -> Void) {
        leave()
        report(presence)
    }

    private func show(_ level: NSWindow.Level, placed: Bool, report: (PanelPresence) -> Void,
                      order: (NSPanel) -> Void) {
        let visible = panel.isVisible
        if !visible || panel.occlusionState.contains(.visible) {
            switch comeback {
            case .unasked:
                let request = Return.drawing(UUID())
                comeback = request
                return report(.returning { [weak self] in
                    guard let self, self.comeback == request else { return }
                    self.comeback = .drawn
                    self.orders.invalidate()
                    self.refresh()
                })
            case .drawing: return
            case .drawn: break
            }
        }
        if !visible || !placed || panel.level != level {
            panel.level = level
            order(panel)
        }
        // [LAW:effects-at-boundaries] A sibling can uncover the panel without moving the terminal.
        // Keep the order observation even after releasing its document.
        if !panel.occlusionState.contains(.visible) {
            comeback = .unasked
            report(.obscured)
        } else if comeback == .drawn {
            report(.ready)
        }
    }
}
