import AppKit

enum PanelOrder: Equatable {
    case floating, relative(alreadyPlaced: Bool), hidden, unavailable

    // WindowServer supplies front-to-back order. A sibling session's panel can
    // sit between us and the terminal without either session needing to move.
    static func resolve(windows: [[String: Any]]?, terminal: CGWindowID, panel: CGWindowID,
                        isHelper: (pid_t) -> Bool) -> PanelOrder {
        guard let windows else { return .unavailable }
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
    private let report: (String, String) -> Void
    private let executable = NSRunningApplication.current.executableURL
    private var timer: Timer?
    private var target: CGWindowID?
    private var presented = false
    private var contentReady = false

    init(_ panel: NSPanel, report: @escaping (String, String) -> Void) {
        self.panel = panel
        self.report = report
    }
    deinit { timer?.invalidate() }

    func framePresented() {
        guard !presented, target != nil else { return }
        presented = true
        refresh()
    }

    func attach(to terminal: CGWindowID, contentReady: Bool = false) {
        self.contentReady = contentReady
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
        contentReady = false
        presented = false
        if panel.isVisible { panel.orderOut(nil) }
    }

    private func refresh() {
        guard let target else { return }
        let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
        let order = PanelOrder.resolve(windows: windows as? [[String: Any]], terminal: target,
                                       panel: CGWindowID(panel.windowNumber)) { pid in
            guard let executable = self.executable else { return false }
            return NSRunningApplication(processIdentifier: pid)?.executableURL == executable
        }
        switch order {
        case .floating:
            if (presented || contentReady) && (panel.level != .floating || !panel.isVisible) {
                panel.level = .floating
                panel.orderFrontRegardless()
            }
        case let .relative(alreadyPlaced):
            if (presented || contentReady) && (panel.level != .normal || !alreadyPlaced || !panel.isVisible) {
                panel.level = .normal
                panel.order(.above, relativeTo: Int(target))
            }
        case .hidden, .unavailable:
            if panel.isVisible { panel.orderOut(nil) }
            presented = false
            if order == .hidden { report("hidden", "Terminal window is off screen") }
            else { report("unavailable", "WindowServer could not read window order") }
            return
        }
        // [LAW:effects-at-boundaries] Native occlusion, not NSWindow.isVisible, decides whether the child can present pixels.
        guard panel.occlusionState.contains(.visible) else {
            report("hidden", "Panel is fully obscured")
            return
        }
        report("ready", "")
    }
}
