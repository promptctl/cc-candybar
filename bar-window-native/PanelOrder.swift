import AppKit

enum PanelOrder: Equatable {
    case floating, relative(alreadyPlaced: Bool), hidden, unavailable

    // WindowServer supplies front-to-back order. A sibling session's panel can
    // sit between us and the terminal without either session needing to move.
    static func resolve(windows: [[String: Any]]?, terminal: CGWindowID, panel: Int,
                        isHelper: (pid_t) -> Bool) -> PanelOrder {
        guard let windows else { return .unavailable }
        // [LAW:one-source-of-truth] Neighbours in normal-window order
        // have the same number of ordinary windows above them.
        var above = 0
        var abovePanel: Int?
        for row in windows {
            guard let id = row[kCGWindowNumber as String] as? CGWindowID else { continue }
            if id == terminal {
                if above == 0 { return .floating }
                // WindowServer clips the panel along with its terminal, even under a full cover.
                return .relative(alreadyPlaced: abovePanel == above)
            }
            // [LAW:types-are-the-program] A deferred AppKit panel can still
            // have windowNumber -1. It matches no row until first ordered in.
            if Int(id) == panel { abovePanel = above; continue }
            guard row[kCGWindowLayer as String] as? Int == NSWindow.Level.normal.rawValue,
                  let pid = row[kCGWindowOwnerPID as String] as? pid_t, !isHelper(pid) else { continue }
            above += 1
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
}

// [LAW:types-are-the-program] Only a return asks the page for a drawing.
// A panel already ordered in behind another panel owes no reply.
enum PanelPresence {
    case ready, returning(drawn: () -> Void), hidden(String), unavailable(String)

    var message: (state: WindowPanelStateState, reason: String) {
        switch self {
        case .ready: return (.ready, "")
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
    // The drawing belongs to the attachment through every change of window order.
    private enum Return: Equatable { case unasked, drawing(UUID), drawn }

    // [LAW:single-enforcer] Where the panel is stacked, and the placement that
    // attached it, which alone hears how that goes. A hide drops both, so no
    // report from an earlier attach can reach another session.
    private struct Target {
        let terminal: CGWindowID
        let report: (PanelPresence) -> Void
    }

    private let panel: NSPanel
    private let executable = NSRunningApplication.current.executableURL
    private let orders = PanelOrderReader()
    private var timer: Timer?
    private var target: Target?
    private var comeback = Return.unasked

    private var activation: NSObjectProtocol?

    init(_ panel: NSPanel) {
        self.panel = panel
        // A raised terminal can jump ahead of its panel between timer ticks.
        activation = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
        ) { [weak self] _ in
            self?.orders.invalidate()
            self?.refresh()
        }
    }

    deinit {
        timer?.invalidate()
        if let activation { NSWorkspace.shared.notificationCenter.removeObserver(activation) }
    }

    func attach(to terminal: CGWindowID, cell: CGSize, fit: PanelFit,
                report: @escaping (PanelPresence) -> Void, realign: @escaping () -> Void) {
        // A new attachment needs its first fit. A mounted document can
        // keep its drawing while it refits to the same terminal's cells.
        guard fit.ready(cell, realign: realign) else {
            if target?.terminal == terminal, comeback == .drawn { return }
            hide()
            return report(.hidden("Fitting terminal cells"))
        }
        if let target, target.terminal == terminal { return }
        // The old terminal may float above a window that covers the new one.
        // Keep its fitted drawing off screen until the new order is known.
        if let target, target.terminal != terminal, panel.isVisible { panel.orderOut(nil) }
        orders.invalidate()
        target = Target(terminal: terminal, report: report)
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
                                      panel: number) { pid in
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
        if !panel.isVisible || !placed || panel.level != level {
            panel.level = level
            order(panel)
        }
        report(.ready)
    }
}
