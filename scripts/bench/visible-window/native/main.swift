import AppKit
import ScreenCaptureKit
import WebKit

private func fail(_ error: Error) -> Never {
    fputs("visible-window: \(error.localizedDescription)\n", stderr)
    exit(EXIT_FAILURE)
}

private enum Invocation {
    case render(page: URL, lockPath: String)
    case capture(window: CGWindowID, displayID: UInt32?)

    // [LAW:parse-dont-validate] Turn command-line text into a complete command once; an invalid requested display cannot become an unconstrained capture.
    static func parse(_ arguments: [String]) throws -> Invocation {
        guard arguments.count > 1 else {
            throw LocationFailure("expected page and scratch lock path")
        }
        if arguments[1] == "capture" {
            guard arguments.count == 3 || arguments.count == 4 else {
                throw LocationFailure("expected capture window ID and optional display ID")
            }
            guard let window = CGWindowID(arguments[2]) else {
                throw LocationFailure("invalid capture window ID: \(arguments[2])")
            }
            let displayID: UInt32?
            if arguments.count == 4 {
                guard let requested = UInt32(arguments[3]) else {
                    throw LocationFailure("invalid capture display ID: \(arguments[3])")
                }
                displayID = requested
            } else {
                displayID = nil
            }
            return .capture(window: window, displayID: displayID)
        }
        guard arguments.count == 3 else {
            throw LocationFailure("expected page and scratch lock path")
        }
        return .render(page: URL(fileURLWithPath: arguments[1]), lockPath: arguments[2])
    }
}

private func run(page: URL, lockPath: String) throws {
    TestDisplay.requireIsolated()
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    guard let screen = NSScreen.screens.first, screen.frame.width >= 1168, screen.frame.height >= 180 else {
        throw LocationFailure("requires a visible display at least 1168 points wide")
    }
    let target = NSPanel(contentRect: CGRect(x: screen.frame.minX + 8, y: screen.frame.maxY - 180, width: 1168, height: 128),
                         styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    target.hidesOnDeactivate = false
    target.orderFrontRegardless()
    let panel = try WindowPanel(page: page, lockPath: lockPath) { _, _, report in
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
    // [LAW:one-source-of-truth] The same helper owns both the panel and capture command.
    observer.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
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

do {
    switch try Invocation.parse(CommandLine.arguments) {
    case let .capture(window, displayID):
        observeWindow(window, displayID: displayID)
    case let .render(page, lockPath):
        try run(page: page, lockPath: lockPath)
    }
} catch { fail(error) }
