import AppKit
import ScreenCaptureKit
import WebKit

// Only terminal discovery is supplied by the fixture. Stacking, JS evaluation,
// acknowledgements and row projection still pass through the production panel.
private final class FixtureTerminal: TerminalObservationSource {
    let window: NSPanel
    let report: (TerminalObservation) -> Void

    init(_ window: NSPanel, _ report: @escaping (TerminalObservation) -> Void) {
        self.window = window
        self.report = report
    }

    func start(onClientExit: @escaping () -> Void) {
        let screen = NSScreen.screens[0]
        let frame = window.frame
        let box = CGRect(x: frame.minX, y: screen.frame.maxY - frame.maxY, width: frame.width, height: frame.height)
        let grid = CellGrid(firstCell: CGRect(origin: box.origin, size: CGSize(width: 8, height: 16)), columns: 146, rows: 8)
        report(.visible(window: CGWindowID(window.windowNumber), frame: box, grid: .measured(grid)))
    }
}

private func fail(_ error: Error) -> Never {
    fputs("visible-window: \(error.localizedDescription)\n", stderr)
    exit(EXIT_FAILURE)
}

private func run() throws {
    let args = CommandLine.arguments
    guard args.count == 3 else { throw LocationFailure("expected page and scratch lock path") }
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    guard let screen = NSScreen.screens.first, screen.frame.width >= 1168, screen.frame.height >= 180 else {
        throw LocationFailure("requires a visible display at least 1168 points wide")
    }
    let target = NSPanel(contentRect: CGRect(x: screen.frame.minX + 8, y: screen.frame.maxY - 180, width: 1168, height: 128),
                         styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    target.hidesOnDeactivate = false
    target.orderFrontRegardless()
    let panel = try WindowPanel(page: URL(fileURLWithPath: args[1]), lockPath: args[2]) { _, _, report in
        FixtureTerminal(target, report)
    }
    guard let bar = app.windows.first(where: { $0.contentView is WKWebView }),
          let web = bar.contentView as? WKWebView else { throw LocationFailure("cannot find the production WebKit window") }
    let pageClock = PageClock()
    web.configuration.userContentController.add(pageClock, name: "benchmark")
    let client: [String: Any] = ["pid": ProcessInfo.processInfo.processIdentifier, "tty": "/dev/fixture"]
    try panel.receive(["kind": "clients", "clients": [client]])
    try panel.receive(client.merging(["kind": "layout", "placement": "inset", "column": 0, "row": 0, "width": 146, "height": 8]) { _, v in v })
    writeMessage(["kind": "display", "maxHz": screen.maximumFramesPerSecond, "scale": screen.backingScaleFactor,
                  "minInterval": screen.minimumRefreshInterval, "maxInterval": screen.maximumRefreshInterval,
                  "clockOffsetMs": Double(clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)) / 1e6 - MarkerCapture.milliseconds(mach_absolute_time()), "window": bar.windowNumber])
    let observer = Process()
    observer.executableURL = URL(fileURLWithPath: args[0])
    observer.arguments = ["capture", String(bar.windowNumber)]
    let lifetime = Pipe()
    observer.standardInput = lifetime
    // A separate process samples the display so its callbacks and CPU do not
    // share the panel's event loop. Closing the parent's pipe releases it.
    let launch = Timer.scheduledTimer(withTimeInterval: 0.02, repeats: true) { timer in
        guard bar.isVisible else { return }
        timer.invalidate()
        do { try observer.run() } catch { fail(error) }
    }
    panel.followInput({ command in
        if command["kind"] as? String == "benchmarkClick", let label = command["label"] as? String {
            web.callAsyncJavaScript("window.benchmarkClick(label)", arguments: ["label": label], in: nil, in: .page) { result in
                if case let .failure(error) = result { fail(error) }
            }
        } else { try panel.receive(command) }
    }, ended: {
        launch.invalidate()
        lifetime.fileHandleForWriting.closeFile()
        web.callAsyncJavaScript("return window.benchmarkDrainClock()", arguments: [:], in: nil, in: .page) { result in
            do {
                guard let samples = try result.get() as? [[Double]] else {
                    throw LocationFailure("WebKit did not return its remaining clock samples")
                }
                writeMessage(["kind": "raf", "samples": samples])
                if observer.isRunning { observer.waitUntilExit() }
                exit(observer.processIdentifier > 0 ? observer.terminationStatus : 0)
            } catch { fail(error) }
        }
    })
    withExtendedLifetime((target, panel, pageClock)) { app.run() }
}

private final class PageClock: NSObject, WKScriptMessageHandler {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if let samples = message.body as? [[Double]] { writeMessage(["kind": "raf", "samples": samples]) }
    }
}

if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "capture",
   let id = CGWindowID(CommandLine.arguments[2]) {
    let capture = MarkerCapture()
    DispatchQueue.global().async {
        _ = FileHandle.standardInput.readDataToEndOfFile()
        CFRunLoopPerformBlock(CFRunLoopGetMain(), CFRunLoopMode.commonModes.rawValue) {
            capture.finish()
            _exit(EXIT_SUCCESS)
        }
        CFRunLoopWakeUp(CFRunLoopGetMain())
    }
    Task { @MainActor in
        do {
            guard let screen = NSScreen.screens.first else { throw LocationFailure("no visible display") }
            try await capture.start(window: id, screen: screen)
        } catch {
            writeMessage(["kind": "captureUnavailable", "reason": error.localizedDescription])
        }
    }
    withExtendedLifetime(capture) { RunLoop.main.run() }
} else {
    do { try run() } catch { fail(error) }
}
