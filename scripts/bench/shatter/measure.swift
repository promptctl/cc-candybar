import AppKit
import WebKit

// A real WebKit page with no desktop window.
final class Results: NSObject, WKScriptMessageHandler {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let json = message.body as? String else { exit(1) }
        print(json)
        exit(0)
    }
}

// WebKit defers promise replies to a background page. Enter the page for
// each measurement so it can run even when no window is ordered in.
private func advance(_ view: WKWebView, at target: Double? = nil) {
    let argument = target.map { String($0) } ?? ""
    view.evaluateJavaScript("window.advance(\(argument))") { _, error in
        if let error { print(error); exit(1) }
    }
}

final class Pacer: NSObject, WKScriptMessageHandler {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let ms = message.body as? Double, let view = message.webView else { exit(1) }
        DispatchQueue.main.asyncAfter(deadline: .now() + max(0, ms) / 1000) {
            advance(view)
        }
    }
}

// Without a window the page has no view-bound display link. Give the
// production clock a screen as its source for this measurement.
@available(macOS 14, *)
final class DisplayPacer: NSObject, WKScriptMessageHandler {
    private let screen: NSScreen
    private var refresh: PanelRefresh?

    init(screen: NSScreen) { self.screen = screen }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let view = message.webView else { exit(1) }
        switch message.body as? String {
        case "next":
            if refresh == nil { refresh = PanelRefresh(displayLink: screen.displayLink) }
            refresh?.next { target in
                guard let target else { exit(1) }
                advance(view, at: target)
            }
        case "stop":
            refresh?.stop()
            refresh = nil
        default: exit(1)
        }
    }
}

let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
// This page never enters a window. Keep its WebContent process eligible
// to handle the timer reply just as it would for a visible panel.
if #available(macOS 14, *) { config.preferences.inactiveSchedulingPolicy = .none }
config.userContentController.add(Results(), name: "measured")
if CommandLine.arguments.contains("--display") {
    guard #available(macOS 14, *), let screen = NSScreen.screens.max(by: {
        $0.maximumFramesPerSecond < $1.maximumFramesPerSecond
    }) else {
        fputs("--display requires macOS 14 or later and an attached display\n", stderr)
        exit(1)
    }
    config.userContentController.add(DisplayPacer(screen: screen), name: "pace")
} else {
    config.userContentController.add(Pacer(), name: "pace")
}
let page = WKWebView(frame: NSRect(x: 0, y: 0, width: 1290, height: 66), configuration: config)
page.loadFileURL(root.appendingPathComponent("index.html"), allowingReadAccessTo: root)
let timeout = CommandLine.arguments.dropFirst(2).first.flatMap(Int.init) ?? 90
DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(timeout)) {
    FileHandle.standardError.write(Data("WebKit did not report its measurement\n".utf8))
    exit(1)
}
app.run()
