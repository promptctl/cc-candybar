import AppKit

// Only terminal discovery is supplied by the fixture. Stacking, JS evaluation,
// acknowledgements and row projection still pass through the production panel.
final class FixtureTerminal: TerminalObservationSource {
    let window: NSPanel
    let rows: Int
    let report: (TerminalObservation) -> Void

    init(_ window: NSPanel, rows: Int = 8, _ report: @escaping (TerminalObservation) -> Void) {
        self.rows = rows
        self.window = window
        self.report = report
    }

    func start(onClientExit: @escaping () -> Void) {
        let screen = NSScreen.screens[0]
        let frame = window.frame
        let box = CGRect(x: frame.minX, y: screen.frame.maxY - frame.maxY, width: frame.width, height: frame.height)
        let grid = CellGrid(firstCell: CGRect(origin: box.origin, size: CGSize(width: 8, height: 16)), columns: 146, rows: rows)
        report(.visible(window: CGWindowID(window.windowNumber), frame: box, grid: .measured(grid)))
    }
}
