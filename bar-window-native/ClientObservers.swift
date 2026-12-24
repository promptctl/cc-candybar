import Foundation

private final class WatchedViewer {
    var observer: TerminalObservationSource?
    var observation: TerminalObservation = .locating
    var announced: WindowAvailability?
}

// [LAW:one-source-of-truth] What one display sees of each client it watches:
// one observer per client, kept while the client stays on the list, whichever
// session's bar the display shows over it. A switch between two sessions in
// one tmux client keeps its observer and its last measurement.
final class ClientObservers {
    private let observeTerminal: ObserveTerminal
    private let availability: (WindowAvailability) -> Void
    private let printed: (WindowPrintedMarks) -> Void
    // Told each change a client's observer sees.
    var changed: (Viewer) -> Void = { _ in }
    private var viewers = [Viewer: WatchedViewer]()

    init(observeTerminal: @escaping ObserveTerminal, availability: @escaping (WindowAvailability) -> Void,
         printed: @escaping (WindowPrintedMarks) -> Void) {
        self.observeTerminal = observeTerminal
        self.availability = availability
        self.printed = printed
    }

    func observation(_ viewer: Viewer) -> TerminalObservation {
        viewers[viewer]?.observation ?? .locating
    }

    // The clients to watch: an observer starts for each new one and stops for
    // each one gone.
    func watch(_ clients: [WindowClient]) throws {
        let requested = try clients.map { (viewer: try Viewer(pid: $0.pid, tty: $0.tty), statusline: $0.statusline) }
        let current = Set(requested.map(\.viewer))
        viewers = viewers.filter { current.contains($0.key) }
        for (viewer, statusline) in requested where viewers[viewer] == nil {
            let watched = WatchedViewer()
            viewers[viewer] = watched
            // [LAW:one-source-of-truth] The host says who reads each client's
            // rows; the marks this helper reads go back to it.
            let reading: RowReading
            switch statusline {
            case .tmux: reading = .tmux
            case .screen: reading = .screen(printed: { [weak self, weak watched] marks in
                    guard let self, let watched, self.viewers[viewer] === watched else { return }
                    self.printed(marks)
                })
            }
            do {
                let observer = try observeTerminal(viewer.pid, viewer.tty, reading) { [weak self, weak watched] value in
                    guard let self, let watched, self.viewers[viewer] === watched else { return }
                    self.update(viewer, watched, value)
                }
                watched.observer = observer
                observer.start { [weak watched] in watched?.observer = nil }
            } catch { update(viewer, watched, .unavailable(error.localizedDescription)) }
        }
    }

    // Asks every screen client for a read of its rows begun after now.
    func readRows(_ seq: Int) {
        for watched in viewers.values { watched.observer?.readRows(seq) }
    }

    private func update(_ viewer: Viewer, _ watched: WatchedViewer, _ value: TerminalObservation) {
        watched.observation = value
        let state: WindowAvailabilityState
        var reason: String?
        var columns: Int?
        var rows: Int?
        switch value {
        case .locating: state = .locating
        case let .hidden(why): state = .hidden; reason = why
        case let .unavailable(why): state = .unavailable; reason = why
        case let .visible(_, _, .measured(cells)):
            state = .visible; columns = cells.columns; rows = cells.rows
        case .visible(_, _, .remeasuring): state = .remeasuring
        case .visible(_, _, .history): state = .hidden; reason = scrolledBack
        case let .visible(_, _, .unavailable(why)): state = .visible; reason = why
        }
        let message = WindowAvailability(pid: Int(viewer.pid), tty: viewer.tty, state: state,
                                         reason: reason, columns: columns, rows: rows)
        if watched.announced != message {
            watched.announced = message
            availability(message)
        }
        changed(viewer)
    }
}
