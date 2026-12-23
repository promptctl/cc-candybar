import AppKit

func writeObservation(_ observation: TerminalObservation) {
    func rect(_ value: CGRect) -> [String: CGFloat] {
        ["x": value.minX, "y": value.minY, "width": value.width, "height": value.height]
    }
    let output: [String: Any]
    switch observation {
    case .locating: output = ["kind": "hidden", "reason": "Locating terminal tab"]
    case let .visible(window, frame, measurement, keyboard):
        let grid: [String: Any]
        switch measurement {
        case let .measured(cells):
            grid = ["kind": "measured", "cell": rect(cells.firstCell), "rows": cells.rows, "columns": cells.columns]
        case let .remeasuring(reason), let .unavailable(reason): grid = ["kind": "unavailable", "reason": reason]
        case .history: grid = ["kind": "history", "reason": scrolledBack]
        }
        output = ["kind": "visible", "window": window, "frame": rect(frame), "grid": grid,
                  "keyboard": keyboard.rawValue]
    case let .hidden(reason): output = ["kind": "hidden", "reason": reason]
    case let .unavailable(reason): output = ["kind": "unavailable", "reason": reason]
    }
    writeMessage(output)
}

let args = CommandLine.arguments
if args.count == 6, args[1] == "restart", let pid = pid_t(args[2]), pid > 1, let owner = pid_t(args[4]) {
    do {
        try restartClaude(pid: pid, birth: args[3], owner: owner, command: args[5])
        exit(EXIT_SUCCESS)
    } catch {
        fputs("\(error.localizedDescription)\n", stderr)
        exit(EXIT_FAILURE)
    }
}
if args.count == 5, args[1] == "renderer" {
    do {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let peer = try RendererPeer(page: URL(fileURLWithPath: args[2]), path: args[3], generation: args[4])
        withExtendedLifetime(peer) { app.run() }
    } catch {
        writeWindow(.unavailable(WindowUnavailable(reason: error.localizedDescription)))
        exit(EXIT_FAILURE)
    }
}
if args.count == 4, args[1] == "panel" {
    do {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let panel = try WindowPanel(page: URL(fileURLWithPath: args[2]), lockPath: args[3])
        panel.followCommands()
        withExtendedLifetime(panel) { app.run() }
    } catch {
        writeWindow(.unavailable(WindowUnavailable(reason: error.localizedDescription)))
        exit(EXIT_FAILURE)
    }
}
// [LAW:no-silent-failure] The trace names who reads the client's rows, as the
// host does: a tmux client's are tmux's, Claude's own are read off its screen
// and each read is written beside the observations.
let readings: [String: RowReading] = [
    "tmux": .tmux,
    "screen": .screen(printed: { writeMessage(["kind": "printedMarks"].merging($0.webFields) { kind, _ in kind }) }),
]
guard args.count == 5, args[1] == "observe", let pid = pid_t(args[3]), pid > 1, let reading = readings[args[4]] else {
    fputs("usage: cc-candybar-window observe <client-tty> <client-pid> <tmux|screen>\n", stderr)
    exit(EX_USAGE)
}
do {
    let client = try AttachedClient(pid: pid, tty: args[2])
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let observer = WindowObserver(pid: pid, client: { client }, reading: reading, report: writeObservation)
    observer.start { exit(EXIT_SUCCESS) }
    withExtendedLifetime(observer) { app.run() }
} catch {
    writeObservation(.unavailable(error.localizedDescription))
    exit(EXIT_FAILURE)
}
