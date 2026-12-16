import AppKit
import WebKit

// The private host drives a real WindowPanel, WKWebView and WebContent process.
// Each response carries the request ID even if WebKit wakes after its deadline.
private final class Peer: NSObject, WKUIDelegate, WKScriptMessageHandler {
    private var owner: WindowPanel!
    private var page: WKWebView!
    private var window: NSPanel!
    private var cover: NSPanel?
    private var related: WKWebView?
    private var childPanel: NSPanel?
    private var activity: NSObjectProtocol?
    private let box = NSRect(x: 64, y: 90, width: 350, height: 80)

    init(file: URL, lock: String, policy: String, active: Bool) throws {
        super.init()
        let config = WKWebViewConfiguration()
        config.preferences.javaScriptCanOpenWindowsAutomatically = true
        #if HAS_INACTIVE_POLICY
        if #available(macOS 14, *) {
            switch policy {
            case "default": break
            case "none": config.preferences.inactiveSchedulingPolicy = .none
            case "throttle": config.preferences.inactiveSchedulingPolicy = .throttle
            default: throw LocationFailure("Unknown inactive scheduling policy")
            }
        } else if policy != "default" { throw LocationFailure("Inactive scheduling policy requires macOS 14") }
        #else
        guard policy == "default" else { throw LocationFailure("SDK has no inactive scheduling policy") }
        #endif
        config.userContentController.add(self, name: "lifetime")
        owner = try WindowPanel(page: file, lockPath: lock, configuration: config)
        guard let panel = NSApp.windows.compactMap({ $0 as? NSPanel }).first(where: { $0.contentView is WKWebView }),
              let web = panel.contentView as? WKWebView else { throw LocationFailure("WindowPanel has no page") }
        page = web
        window = panel
        page.uiDelegate = self
        if active { activity = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "Measure renderer service during a terminal subscription") }
    }

    private func panel() -> NSPanel {
        let panel = NSPanel(contentRect: box, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        return panel
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if let ready = message.body as? [String: Any], message.frameInfo.isMainFrame { writeMessage(ready) }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard webView === page, navigationAction.request.url?.absoluteString == "about:blank", related == nil else { return nil }
        let child = WKWebView(frame: box, configuration: configuration)
        let panel = panel()
        panel.contentView = child
        panel.orderFrontRegardless()
        related = child
        childPanel = panel
        return child
    }

    private func evaluate(_ view: WKWebView, _ code: String, _ args: [String: Any], id: Int) {
        view.callAsyncJavaScript(code, arguments: args, in: nil, in: .page) { result in
            switch result {
            case .success(let value): writeMessage(["id": id, "value": value])
            case .failure(let error): writeMessage(["id": id, "error": error.localizedDescription])
            }
        }
    }

    private func windowState() -> [String: Bool] {
        // [LAW:verifiable-goals] Ordering a panel front can succeed on a locked display.
        let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        let order = rows.compactMap { $0[kCGWindowNumber as String] as? Int }
        let covered = cover.flatMap { blocker -> Bool? in
            guard let front = order.firstIndex(of: blocker.windowNumber),
                  let back = order.firstIndex(of: window.windowNumber) else { return nil }
            return front < back && blocker.isOpaque && blocker.frame.contains(window.frame)
        } ?? false
        let session = CGSessionCopyCurrentDictionary() as? [String: Any]
        return ["attached": page.window != nil, "ordered": window.isVisible,
                "screenLocked": (session?["CGSSessionScreenIsLocked"] as? Bool) ?? false,
                "onScreen": order.contains(window.windowNumber), "covered": covered,
                "occluded": !window.occlusionState.contains(.visible)]
    }

    func receive(_ cmd: [String: Any]) throws {
        guard let id = cmd["id"] as? Int, let op = cmd["op"] as? String else { throw LocationFailure("Expected id and op") }
        switch op {
        case "visible": window.setFrame(box, display: true); window.level = .floating; window.orderFrontRegardless()
        case "covered":
            let blocker = panel()
            blocker.backgroundColor = .darkGray
            blocker.isOpaque = true
            blocker.level = window.level
            blocker.order(.above, relativeTo: window.windowNumber)
            cover = blocker
        case "hidden": cover?.close(); cover = nil; window.orderOut(nil)
        case "closed": window.contentView = nil; window.close()
        case "reopen": window = panel(); window.level = .floating; window.contentView = page; window.orderFrontRegardless()
        case "windowState": break
        case "closeChild":
            guard let child = related else { throw LocationFailure("No related view") }
            evaluate(child, "window.close(); return true", [:], id: id)
            childPanel?.close(); childPanel = nil; related = nil
            return
        case "childRead":
            guard let child = related else { throw LocationFailure("No related view") }
            evaluate(child, "return { value: document.body.textContent, revision: window.rendererStore.revision, opener: !!window.opener, visibility: document.visibilityState }", [:], id: id)
            return
        case "separate":
            let other = WKWebView(frame: box, configuration: page.configuration)
            other.callAsyncJavaScript("return { store: typeof window.turn, opener: !!window.opener }", arguments: [:], in: nil, in: .page) { result in
                withExtendedLifetime(other) {
                    switch result {
                    case .success(let value): writeMessage(["id": id, "value": value])
                    case .failure(let error): writeMessage(["id": id, "error": error.localizedDescription])
                    }
                }
            }
            return
        case "start", "child", "read": evaluate(page, "return window.turn(input)", ["input": cmd], id: id); return
        default: throw LocationFailure("Unknown probe operation: \(op)")
        }
        writeMessage(["id": id, "value": windowState()])
    }
}

private func run() throws {
    let args = CommandLine.arguments
    if args.count == 3, args[1] == "suppression", let pid = Int32(args[2]) {
        // Observe the native peer from outside, before sending the request that might wake it.
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout.size(ofValue: info))
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size else {
            throw LocationFailure("Cannot sample GUI process suppression")
        }
        writeMessage(["suppressed": (info.pbi_flags & UInt32(PROC_FLAG_SUPPRESSED)) != 0])
        return
    }
    guard args.count == 5 else { throw LocationFailure("Expected page, lock, policy, activity") }
    TestDisplay.requireIsolated()
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    guard NSScreen.main != nil else { throw LocationFailure("No active display") }
    let peer = try Peer(file: URL(fileURLWithPath: args[1]), lock: args[2], policy: args[3], active: args[4] == "active")
    DispatchQueue.global().async {
        while let line = readLine() {
            do {
                guard let command = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { throw LocationFailure("Expected object") }
                try DispatchQueue.main.sync { try peer.receive(command) }
            } catch { writeMessage(["fatal": error.localizedDescription]); exit(1) }
        }
        exit(0)
    }
    withExtendedLifetime(peer) { app.run() }
}

do { try run() } catch { fputs("lifetime: \(error.localizedDescription)\n", stderr); exit(1) }
