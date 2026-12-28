import AppKit
import WebKit

// A real WebKit page with no desktop window. The page advances its own
// display clock, so AppKit focus and display refresh never pace the run.
final class Results: NSObject, WKScriptMessageHandler {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let json = message.body as? String else { exit(1) }
        print(json)
        exit(0)
    }
}

let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
config.userContentController.add(Results(), name: "measured")
let page = WKWebView(frame: NSRect(x: 0, y: 0, width: 1290, height: 66), configuration: config)
page.loadFileURL(root.appendingPathComponent("index.html"), allowingReadAccessTo: root)
DispatchQueue.main.asyncAfter(deadline: .now() + 90) {
    FileHandle.standardError.write(Data("WebKit did not report its measurement\n".utf8))
    exit(1)
}
app.run()
