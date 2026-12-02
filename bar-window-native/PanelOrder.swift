import AppKit

enum PanelOrder: Equatable {
    case floating, relative(alreadyPlaced: Bool), hidden

    // WindowServer supplies front-to-back order. A sibling session's panel can
    // sit between us and the terminal without either session needing to move.
    static func resolve(windows: [[String: Any]], terminal: CGWindowID, panel: CGWindowID,
                        isHelper: (pid_t) -> Bool) -> PanelOrder {
        var sawPanel = false
        var windowAboveTerminal = false
        var windowBetween = false
        for row in windows {
            guard let id = row[kCGWindowNumber as String] as? CGWindowID else { continue }
            if id == terminal {
                if !windowAboveTerminal { return .floating }
                return .relative(alreadyPlaced: sawPanel && !windowBetween)
            }
            if id == panel { sawPanel = true; continue }
            guard row[kCGWindowLayer as String] as? Int == NSWindow.Level.normal.rawValue,
                  let pid = row[kCGWindowOwnerPID as String] as? pid_t, !isHelper(pid) else { continue }
            windowAboveTerminal = true
            if sawPanel { windowBetween = true }
        }
        return .hidden
    }
}

final class PanelStacking {
    private let panel: NSPanel
    private let executable = NSRunningApplication.current.executableURL
    private var timer: Timer?
    private var target: CGWindowID?

    init(_ panel: NSPanel) { self.panel = panel }
    deinit { timer?.invalidate() }

    func attach(to terminal: CGWindowID) {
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
        if panel.isVisible { panel.orderOut(nil) }
    }

    private func refresh() {
        guard let target else { return }
        let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
        let order = PanelOrder.resolve(windows: windows as? [[String: Any]] ?? [], terminal: target,
                                       panel: CGWindowID(panel.windowNumber)) { pid in
            guard let executable = self.executable else { return false }
            return NSRunningApplication(processIdentifier: pid)?.executableURL == executable
        }
        switch order {
        case .floating:
            if panel.level != .floating || !panel.isVisible {
                panel.level = .floating
                panel.orderFrontRegardless()
            }
        case let .relative(alreadyPlaced):
            if panel.level != .normal || !alreadyPlaced || !panel.isVisible {
                panel.level = .normal
                panel.order(.above, relativeTo: Int(target))
            }
        case .hidden:
            if panel.isVisible { panel.orderOut(nil) }
        }
    }
}
