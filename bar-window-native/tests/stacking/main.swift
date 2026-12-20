import AppKit

// Run with pnpm test:webkit. The fixture and both helpers are nonactivating.
// No terminal, Accessibility grant or input is used.
TestDisplay.requireOptIn()
let app = NSApplication.shared
app.setActivationPolicy(.accessory)

func fixtureWindow(x: CGFloat = 40) -> NSPanel {
    let window = NSPanel(contentRect: CGRect(x: x, y: 40, width: 36, height: 18),
                         styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    window.hidesOnDeactivate = false
    window.animationBehavior = .none
    return window
}

if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "panel",
   let target = CGWindowID(CommandLine.arguments[2]) {
    let panel = fixtureWindow()
    // The parent can release a grid fit and a return drawing independently.
    var returns = [() -> Void]()
    var fits = [() -> Void]()
    var cell = CGSize(width: 8, height: 16)
    let fit = PanelFit { _, fitted in
        fits.append(fitted)
        FileHandle.standardOutput.write(Data("fit\n".utf8))
    }
    let stacking = PanelStacking(panel, fit: fit) { presence in
        let report: String
        if case let .returning(drawn) = presence {
            returns.append(drawn)
            report = "return"
        } else { report = presence.message.state.rawValue }
        FileHandle.standardOutput.write(Data((report + "\n").utf8))
    }
    func align() {
        stacking.attach(to: target, area: panel.frame.flipped(within: NSScreen.screens[0].frame),
                        cell: cell, realign: align)
    }
    align()
    // The parent owns the write end, including when a test timeout kills it.
    DispatchQueue.global().async {
        while let command = readLine() {
            DispatchQueue.main.async {
                switch command {
                case "resize": cell.width += 1; align()
                case "fit": fits.removeFirst()()
                case "draw": returns.removeFirst()()
                default: exit(2)
                }
            }
        }
        exit(0)
    }
    withExtendedLifetime(stacking) { app.run() }
}

struct Failure: Error, CustomStringConvertible { let description: String }

func checkStacking(helper: URL) throws {
    let target = fixtureWindow()
    let cover = fixtureWindow()
    let side = fixtureWindow(x: 58)
    let targetID = target.windowNumber
    let coverID = cover.windowNumber
    let sideID = side.windowNumber
    var helpers = [Process]()
    var pages = [FileHandle]()
    let told = NSLock()
    let sessions = 0..<2
    var reports = Array(repeating: [String](), count: sessions.count)
    defer {
        for child in helpers where child.isRunning { child.terminate(); child.waitUntilExit() }
        cover.orderOut(nil)
        side.orderOut(nil)
        target.orderOut(nil)
    }
    target.orderFrontRegardless()
    for index in sessions {
        let child = Process()
        child.executableURL = helper
        child.arguments = ["panel", String(targetID)]
        let page = Pipe(), said = Pipe()
        child.standardInput = page
        child.standardOutput = said
        said.fileHandleForReading.readabilityHandler = { handle in
            let lines = String(decoding: handle.availableData, as: UTF8.self).split(separator: "\n").map(String.init)
            told.lock()
            reports[index] += lines
            told.unlock()
        }
        try child.run()
        helpers.append(child)
        pages.append(page.fileHandleForWriting)
    }
    // Each session's page answers its oldest waiting return.
    func send(_ command: String) { for page in pages { page.write(Data((command + "\n").utf8)) } }
    func draw() { send("draw") }
    func count(_ report: String) -> [Int] {
        told.lock()
        defer { told.unlock() }
        return reports.map { $0.filter { $0 == report }.count }
    }
    // [LAW:no-ambient-temporal-coupling] Native rechecks the order on its own
    // timer. Wait until every helper has made a report, not for a duration.
    func reported(_ report: String, since before: [Int], _ action: String) throws {
        let deadline = ProcessInfo.processInfo.systemUptime + 5
        while zip(count(report), before).contains(where: { $0 <= $1 }) {
            if ProcessInfo.processInfo.systemUptime >= deadline {
                throw Failure(description: "\(action): no \(report) report from every helper")
            }
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.025))
        }
    }

    // Check the WindowServer output, including the owner of each panel.
    // "bar" twice must come from the two separate session helper processes.
    func observe(_ level: NSWindow.Level) throws -> (order: [String], owners: Set<pid_t>) {
        let pids = Set(helpers.map(\.processIdentifier))
        guard let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                                    kCGNullWindowID) as? [[String: Any]],
              helpers.allSatisfy(\.isRunning) else { throw Failure(description: "WindowServer or helper unavailable") }
        var owners = Set<pid_t>()
        let order = rows.compactMap { row -> String? in
            switch row[kCGWindowNumber as String] as? Int {
            case targetID: return "target"
            case coverID: return "cover"
            case sideID: return "side"
            default:
                guard let pid = row[kCGWindowOwnerPID as String] as? pid_t, pids.contains(pid) else { return nil }
                owners.insert(pid)
                return row[kCGWindowLayer as String] as? Int == level.rawValue ? "bar" : "wrong level"
            }
        }
        return (order, owners)
    }
    func matches(_ order: [String], _ level: NSWindow.Level) throws -> (Bool, [String]) {
        let observed = try observe(level)
        let pids = Set(helpers.map(\.processIdentifier))
        return (observed.order == order && (order.contains("bar") ? observed.owners == pids : observed.owners.isEmpty),
                observed.order)
    }
    func expect(_ order: [String], _ level: NSWindow.Level, _ action: String) throws {
        let deadline = ProcessInfo.processInfo.systemUptime + 5
        var observed = [String]()
        repeat {
            let (done, now) = try matches(order, level)
            if done { return }
            observed = now
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.025))
        } while ProcessInfo.processInfo.systemUptime < deadline
        throw Failure(description: "\(action): expected \(order), observed \(observed)")
    }
    // Native rechecks the order every 150 ms, so a panel that stays out for
    // several rechecks is waiting on its page.
    func holds(_ order: [String], _ action: String) throws {
        let deadline = ProcessInfo.processInfo.systemUptime + 0.6
        repeat {
            let (held, now) = try matches(order, .normal)
            if !held { throw Failure(description: "\(action): expected \(order) to hold, observed \(now)") }
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.025))
        } while ProcessInfo.processInfo.systemUptime < deadline
    }

    // Each return is asked of the page before anything is checked, so the
    // check sees a panel waiting on its page, not one native hasn't reached.
    func returning(_ order: [String], _ action: String, _ change: () -> Void) throws {
        let asked = count("return")
        change()
        try reported("return", since: asked, action)
        try holds(order, action)
    }

    let front = ["bar", "bar", "target"]
    try reported("fit", since: helpers.map { _ in 0 }, "initial grid fit")
    send("fit")
    try reported("return", since: helpers.map { _ in 0 }, "a new panel asks its page to draw")
    try holds(["target"], "a new panel waits for its page to draw")
    let fits = count("fit")
    send("resize")
    try reported("fit", since: fits, "the replacement grid requests a fit")
    draw()
    try holds(["target"], "the old drawing cannot show the replacement grid before it fits")
    try returning(["target"], "the fitted grid needs its own drawing") { send("fit") }
    draw()
    try expect(front, .floating, "initial presentation")
    target.orderFrontRegardless()
    try expect(front, .floating, "raise already-frontmost target")
    side.orderFrontRegardless()
    try expect(["side", "bar", "bar", "target"], .normal, "raise a window over part of the statusline")
    cover.orderFrontRegardless()
    try expect(["cover", "side", "target"], .normal, "cover the whole statusline")
    try returning(["target", "cover", "side"], "an uncovered panel waits for its page to draw") {
        target.orderFrontRegardless()
    }
    // It is covered again before its page answers, then uncovered. The late
    // answer is for the return it left, not the one it is waiting on.
    let left = count("hidden")
    cover.orderFrontRegardless()
    try reported("hidden", since: left, "cover the target again")
    try returning(["target", "cover", "side"], "a second return waits for its own page answer") {
        target.orderFrontRegardless()
    }
    draw()
    try holds(["target", "cover", "side"], "an answer for an earlier return orders nothing in")
    draw()
    try expect(front + ["cover", "side"], .floating, "raise covered target")
    target.orderOut(nil)
    try expect(["cover", "side"], .normal, "hide target")
    try returning(["target", "cover", "side"], "a returning terminal's panel waits for its page to draw") {
        target.orderFrontRegardless()
    }
    draw()
    try expect(front + ["cover", "side"], .floating, "restore target")
}

do {
    guard CommandLine.arguments.count == 2 else { throw Failure(description: "expected path to test helper") }
    try checkStacking(helper: URL(fileURLWithPath: CommandLine.arguments[1]))
    print("WindowServer stacking checks passed")
} catch {
    fputs("\(error)\n", stderr)
    exit(1)
}
