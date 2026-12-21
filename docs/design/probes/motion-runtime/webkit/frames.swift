// Does a WKWebView get display frames in a window nobody can see? Counts
// requestAnimationFrame callbacks for one second in each placement, one at a
// time. Nothing it opens can be seen or clicked: alpha is 0 before a window
// is ordered in, or the window lies outside every display.
// Run: swiftc -o /tmp/motion-frames frames.swift && /tmp/motion-frames
import AppKit
import WebKit

let page = """
<body style="margin:0;background:transparent"><canvas width=8 height=8></canvas><script>
let n = 0, first, last;
const tick = (t) => { first ??= t; last = t; n++; requestAnimationFrame(tick); };
requestAnimationFrame(tick);
setTimeout(() => webkit.messageHandlers.frames.postMessage(JSON.stringify({
  callbacks: n, spanMs: last - first, visibility: document.visibilityState })), 1000);
</script></body>
"""

final class Counter: NSObject, WKScriptMessageHandler {
    var answer: ((String) -> Void)?
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        answer?(message.body as? String ?? "\(message.body)")
    }
}

enum Placement: String, CaseIterable {
    case detached = "web view in no window"
    case orderedOut = "window never ordered in"
    case transparent = "on a display at alpha 0, ignoring the mouse"
    case offDisplay = "ordered in at alpha 1, outside every display"
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let screen = NSScreen.main!.frame
var results = [String: String]()
var keep: [AnyObject] = []

func measure(_ remaining: [Placement]) {
    guard let placement = remaining.first else {
        print(String(data: try! JSONSerialization.data(withJSONObject: results, options: [.prettyPrinted, .sortedKeys]), encoding: .utf8)!)
        exit(0)
    }
    let counter = Counter()
    let config = WKWebViewConfiguration()
    config.userContentController.add(counter, name: "frames")
    let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 200, height: 40), configuration: config)
    var panel: NSPanel?
    if placement != .detached {
        let origin = placement == .offDisplay
            ? NSPoint(x: NSScreen.screens.map(\.frame.minX).min()! - 10_000, y: screen.minY)
            : NSPoint(x: screen.minX, y: screen.minY)
        let p = NSPanel(contentRect: NSRect(origin: origin, size: web.frame.size),
                        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        p.isReleasedWhenClosed = false
        p.hasShadow = false
        p.ignoresMouseEvents = true
        p.alphaValue = placement == .transparent ? 0 : (placement == .offDisplay ? 1 : 0)
        p.contentView = web
        if placement != .orderedOut { p.orderFrontRegardless() }
        panel = p
    }
    keep = [counter, web, config] + (panel.map { [$0] } ?? [])
    var answered = false
    counter.answer = { body in
        guard !answered else { return }
        answered = true
        let onScreen = panel.map { "occlusion visible=\($0.occlusionState.contains(.visible))" } ?? "no window"
        results[placement.rawValue] = body + " " + onScreen
        panel?.close()
        measure(Array(remaining.dropFirst()))
    }
    // A suspended page may never answer; say so instead of waiting forever.
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) {
        guard !answered else { return }
        answered = true
        results[placement.rawValue] = "no answer within 5 s"
        panel?.close()
        measure(Array(remaining.dropFirst()))
    }
    web.loadHTMLString(page, baseURL: nil)
}

measure(Placement.allCases)
app.run()
