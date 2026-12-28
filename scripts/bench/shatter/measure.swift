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

// A hidden WebKit page cannot count on rAF or a short DOM timer. Return
// to the main loop between frames, even when the last frame was late.
final class Pacer: NSObject, WKScriptMessageHandler {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let ms = message.body as? Double, let view = message.webView else { exit(1) }
        DispatchQueue.main.asyncAfter(deadline: .now() + max(0, ms) / 1000) {
            view.evaluateJavaScript("window.advance()") { _, error in
                if let error { print(error); exit(1) }
            }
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
config.userContentController.add(Pacer(), name: "pace")
let page = WKWebView(frame: NSRect(x: 0, y: 0, width: 1290, height: 66), configuration: config)
page.loadFileURL(root.appendingPathComponent("index.html"), allowingReadAccessTo: root)
let timeout = CommandLine.arguments.dropFirst(2).first.flatMap(Int.init) ?? 90
DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(timeout)) {
    FileHandle.standardError.write(Data("WebKit did not report its measurement\n".utf8))
    exit(1)
}
app.run()
