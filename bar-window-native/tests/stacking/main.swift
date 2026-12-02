import AppKit

// Run with bar-window-native/check.sh --window-server. The fixture and both
// helpers are nonactivating. No terminal, Accessibility grant or input is used.
let app = NSApplication.shared
app.setActivationPolicy(.accessory)

func fixtureWindow() -> NSPanel {
    let window = NSPanel(contentRect: CGRect(x: 40, y: 40, width: 36, height: 18),
                         styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    window.hidesOnDeactivate = false
    window.animationBehavior = .none
    return window
}

if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "panel",
   let target = CGWindowID(CommandLine.arguments[2]) {
    let panel = fixtureWindow()
    weak var receiver: PanelStacking?
    var ready = false
    let stacking = PanelStacking(panel) { kind, _ in
        if kind == "ready", !ready { DispatchQueue.main.async { receiver?.framePresented() } }
        ready = kind == "ready"
    }
    receiver = stacking
    stacking.attach(to: target)
    // The parent owns the write end, including when a test timeout kills it.
    DispatchQueue.global().async {
        _ = FileHandle.standardInput.readDataToEndOfFile()
        exit(0)
    }
    withExtendedLifetime(stacking) { app.run() }
}

struct Failure: Error, CustomStringConvertible { let description: String }

func checkStacking(helper: URL) throws {
    let target = fixtureWindow()
    let cover = fixtureWindow()
    let targetID = target.windowNumber
    let coverID = cover.windowNumber
    var helpers = [Process]()
    defer {
        for child in helpers where child.isRunning { child.terminate(); child.waitUntilExit() }
        cover.orderOut(nil)
        target.orderOut(nil)
    }
    target.orderFrontRegardless()
    for _ in 0..<2 {
        let child = Process()
        child.executableURL = helper
        child.arguments = ["panel", String(targetID)]
        child.standardInput = Pipe()
        try child.run()
        helpers.append(child)
    }

    // Check the WindowServer output, including the owner of each panel.
    // "bar" twice must come from the two separate session helper processes.
    func expect(_ order: [String], _ level: NSWindow.Level, _ action: String) throws {
        let pids = Set(helpers.map(\.processIdentifier))
        let deadline = ProcessInfo.processInfo.systemUptime + 5
        var observed = [String]()
        repeat {
            guard let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                                        kCGNullWindowID) as? [[String: Any]],
                  helpers.allSatisfy(\.isRunning) else { throw Failure(description: "WindowServer or helper unavailable") }
            var owners = Set<pid_t>()
            observed = rows.compactMap { row in
                switch row[kCGWindowNumber as String] as? Int {
                case targetID: return "target"
                case coverID: return "cover"
                default:
                    guard let pid = row[kCGWindowOwnerPID as String] as? pid_t, pids.contains(pid) else { return nil }
                    owners.insert(pid)
                    return row[kCGWindowLayer as String] as? Int == level.rawValue ? "bar" : "wrong level"
                }
            }
            if observed == order && (order.contains("bar") ? owners == pids : owners.isEmpty) { return }
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.025))
        } while ProcessInfo.processInfo.systemUptime < deadline
        throw Failure(description: "\(action): expected \(order), observed \(observed)")
    }

    let front = ["bar", "bar", "target"]
    try expect(front, .floating, "initial presentation")
    target.orderFrontRegardless()
    try expect(front, .floating, "raise already-frontmost target")
    cover.orderFrontRegardless()
    try expect(["cover", "bar", "bar", "target"], .normal, "raise overlapping window")
    target.orderFrontRegardless()
    try expect(front + ["cover"], .floating, "raise covered target")
    target.orderOut(nil)
    try expect(["cover"], .normal, "hide target")
    target.orderFrontRegardless()
    try expect(front + ["cover"], .floating, "restore target")
}

do {
    guard CommandLine.arguments.count == 2 else { throw Failure(description: "expected path to test helper") }
    try checkStacking(helper: URL(fileURLWithPath: CommandLine.arguments[1]))
    print("WindowServer stacking checks passed")
} catch {
    fputs("\(error)\n", stderr)
    exit(1)
}
