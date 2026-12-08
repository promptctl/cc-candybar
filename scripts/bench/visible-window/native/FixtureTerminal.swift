import AppKit

// Only terminal discovery is supplied by the fixture. Stacking, JS evaluation,
// acknowledgements and row projection still pass through the production panel.
final class FixtureTerminal: NSObject, TerminalObservationSource {
    static let placed = Notification.Name("candybarTestTerminalPlaced")
    let window: NSPanel
    let report: (TerminalObservation) -> Void

    init(_ window: NSPanel, _ report: @escaping (TerminalObservation) -> Void) {
        self.window = window
        self.report = report
    }

    func start(onClientExit: @escaping () -> Void) {
        NotificationCenter.default.addObserver(self, selector: #selector(publish),
                                               name: Self.placed, object: window)
        publish()
    }

    @objc private func publish() {
        guard window.isVisible else { report(.hidden("Test terminal ordered out")); return }
        let screen = NSScreen.screens[0]
        let frame = window.frame
        let box = CGRect(x: frame.minX, y: screen.frame.maxY - frame.maxY, width: frame.width, height: frame.height)
        let grid = CellGrid(firstCell: CGRect(origin: box.origin, size: CGSize(width: 8, height: 16)), columns: Int(frame.width / 8), rows: Int(frame.height / 16))
        report(.visible(window: CGWindowID(window.windowNumber), frame: box, grid: .measured(grid)))
    }
}
