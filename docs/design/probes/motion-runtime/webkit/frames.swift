// Does a WKWebView get display frames in a window nobody can see? Counts
// requestAnimationFrame callbacks for one second in each placement, one at a
// time. Nothing it opens can be seen or clicked: alpha is 0 before a window
// is ordered in, or the window lies outside every display.
// Then, at alpha 0, the one placement with frames, it runs the consumer's
// whole probe and resizes the window under the page.
// Run: swiftc -o /tmp/motion-frames frames.swift && /tmp/motion-frames <consumer out>/iife/page.js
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
    guard let placement = remaining.first else { probeAtAlphaZero(); return }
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

func finish() {
    results["display maximum frames per second"] = "\(NSScreen.main!.maximumFramesPerSecond)"
    print(String(data: try! JSONSerialization.data(withJSONObject: results, options: [.prettyPrinted, .sortedKeys]), encoding: .utf8)!)
    exit(0)
}

// The consumer's probe in a frame-bearing system WebKit, then a resize: the
// window grows and the page reports the canvas box its observer delivered.
func probeAtAlphaZero() {
    let script = try! String(contentsOfFile: CommandLine.arguments[1], encoding: .utf8)
    let size = NSSize(width: 200, height: 40)
    let panel = NSPanel(contentRect: NSRect(origin: screen.origin, size: size),
                        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.isReleasedWhenClosed = false
    panel.hasShadow = false
    panel.ignoresMouseEvents = true
    panel.alphaValue = 0
    let web = WKWebView(frame: NSRect(origin: .zero, size: size))
    web.autoresizingMask = [.width, .height]
    panel.contentView = web
    panel.orderFrontRegardless()
    let loaded = Loaded()
    web.navigationDelegate = loaded
    keep = [panel, web, loaded]
    loaded.done = {
        let run = "return JSON.stringify(await window.motionProbe.run({ windows: [window, window], framesMs: 1000 }));"
        web.callAsyncJavaScript(run, arguments: [:], in: nil, in: .page) { result in
            results["probe at alpha 0"] = (try? result.get()) as? String ?? "probe failed: \(result)"
            let watch = """
            const box = document.getElementById("fill");
            const seen = new Promise((done) => new ResizeObserver(([e]) => done(e.contentRect.width + " x " + e.contentRect.height)).observe(box));
            window.resized = new Promise((done) => {
              const observer = new ResizeObserver(([e]) => { if (e.contentRect.width > 300) { observer.disconnect(); done(e.contentRect.width + " x " + e.contentRect.height); } });
              observer.observe(box);
            });
            return await seen;
            """
            web.callAsyncJavaScript(watch, arguments: [:], in: nil, in: .page) { before in
                panel.setFrame(NSRect(origin: screen.origin, size: NSSize(width: 400, height: 60)), display: true)
                web.callAsyncJavaScript("return await window.resized;", arguments: [:], in: nil, in: .page) { after in
                    results["resize at alpha 0"] = "before \((try? before.get()) ?? "none"), after \((try? after.get()) ?? "none")"
                    panel.close()
                    finish()
                }
            }
        }
    }
    web.loadHTMLString("<body style=margin:0><canvas id=fill style='display:block;width:100%;height:100vh'></canvas><script>\(script)</script></body>", baseURL: nil)
}

final class Loaded: NSObject, WKNavigationDelegate {
    var done: (() -> Void)?
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { done?(); done = nil }
}

measure(Placement.allCases)
app.run()
