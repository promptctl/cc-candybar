// The packaged renderer's relay and DOM run without a terminal observation.
import AppKit
import WebKit

private final class Driver: NSObject, WKUIDelegate {
    let folder: URL
    let peer: RendererPeer
    private var responseID: String?
    private var releasePaint: ((Bool) -> Void)?

    init(_ folder: URL, peer: RendererPeer) {
        self.folder = folder
        self.peer = peer
    }

    func poll() {
        if let release = releasePaint, FileManager.default.fileExists(atPath: folder.appendingPathComponent("release-paint").path) {
            releasePaint = nil
            release(true)
        }
        let request = folder.appendingPathComponent("probe.json")
        guard responseID == nil, let bytes = try? Data(contentsOf: request) else { return }
        do {
            try FileManager.default.removeItem(at: request)
            let probe = try JSONDecoder().decode(Probe.self, from: bytes)
            responseID = probe.id
            switch probe.request {
            case let .opener(marker, script):
                peer.directPanelTestOpener.callAsyncJavaScript(script, arguments: ["marker": marker], in: nil, in: .page, completionHandler: answer)
            case .children:
                finish(["value": peer.directPanelTestChildren.map { $0.session }.sorted()])
            case let .show(session): peer.directPanelTestDisplay(session, shown: true, done: displayed)
            case let .hide(session): peer.directPanelTestDisplay(session, shown: false, done: displayed)
            case let .acceptsInput(session):
                guard let window = child(session)?.window else { return finish(["missing": true]) }
                finish(["value": !window.ignoresMouseEvents])
            case let .failChild(session):
                guard let view = child(session) else { return finish(["missing": true]) }
                peer.webViewWebContentProcessDidTerminate(view)
                finish(["value": true])
            case let .blockPaint(session):
                guard let view = child(session) else { return finish(["missing": true]) }
                view.uiDelegate = self
                view.callAsyncJavaScript("return window.confirm('paint')", arguments: [:], in: nil, in: .page) { result in
                    view.uiDelegate = nil
                    self.answer(result)
                }
            }
        } catch {
            responseID = (try? JSONSerialization.jsonObject(with: bytes) as? [String: Any])?["id"] as? String
            finish(["error": String(describing: error)])
        }
    }

    // [LAW:no-ambient-temporal-coupling] WebKit waits synchronously for this
    // delegate's answer. No dialog is presented. The renderer must answer
    // the changed request before the test releases the child.
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        do {
            try Data().write(to: folder.appendingPathComponent("paint-started"), options: .atomic)
            releasePaint = completionHandler
        } catch {
            fputs("Paint signal: " + error.localizedDescription + "\n", stderr)
            exit(EXIT_FAILURE)
        }
    }

    // [LAW:one-source-of-truth] A missing session never selects a sibling.
    private func child(_ session: String) -> WKWebView? {
        peer.directPanelTestChildren.first { $0.session == session }?.web
    }
    private func displayed(_ found: Bool) {
        finish(found ? ["value": true] : ["missing": true])
    }
    private func answer(_ result: Result<Any, Error>) {
        switch result {
        case let .success(value):
            finish(["value": value])
        case let .failure(error):
            finish(["error": (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription])
        }
    }
    private func finish(_ payload: [String: Any]) {
        do {
            var response = payload
            if let responseID { response["id"] = responseID }
            let bytes = try JSONSerialization.data(withJSONObject: response)
            try bytes.write(to: folder.appendingPathComponent("reply.json"), options: .atomic)
        } catch { fputs("direct panel fixture: " + error.localizedDescription + "\n", stderr); exit(1) }
        responseID = nil
    }
}

let args = CommandLine.arguments
guard args.count == 5, args[1] == "renderer" else {
    fputs("usage: direct-panel renderer <page> <socket> <generation>\n", stderr)
    exit(EX_USAGE)
}
let page = URL(fileURLWithPath: args[2])
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
do {
    let peer = try RendererPeer(page: page, path: args[3], generation: args[4], observe: noTerminal)
    if #available(macOS 14.0, *) {
        // [LAW:behavior-not-structure] Check the effective policies on the detached views.
        guard peer.directPanelTestRenderer.configuration.preferences.inactiveSchedulingPolicy == .none else {
            throw LocationFailure("Detached statusline renderer can be throttled or suspended")
        }
        guard peer.directPanelTestOpener.configuration.preferences.inactiveSchedulingPolicy ==
                WKWebViewConfiguration().preferences.inactiveSchedulingPolicy else {
            throw LocationFailure("Panel opener lost WebKit's default scheduling policy")
        }
    }
    let folder = page.deletingLastPathComponent()
    // [LAW:nothing-unseen] The two pages run in unrelated WebContent processes.
    // A cost measurement (scripts/bench/webkit-terminal) asks for each one's
    // pid, so it charges the page that did the work.
    if FileManager.default.fileExists(atPath: folder.appendingPathComponent("processes.wanted").path) {
        _ = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { timer in
            func pid(_ view: WKWebView) -> Int32 { (view.value(forKey: "_webProcessIdentifier") as? NSNumber)?.int32Value ?? 0 }
            let opener = pid(peer.directPanelTestOpener), renderer = pid(peer.directPanelTestRenderer)
            guard opener > 0, renderer > 0 else { return }
            timer.invalidate()
            do {
                let bytes = try JSONSerialization.data(withJSONObject: ["opener": opener, "renderer": renderer])
                try bytes.write(to: folder.appendingPathComponent("processes.json"), options: .atomic)
            } catch { fputs("direct panel fixture: " + error.localizedDescription + "\n", stderr); exit(1) }
        }
    }
    if FileManager.default.fileExists(atPath: folder.appendingPathComponent("probe-scope.js").path) {
        let driver = Driver(folder, peer: peer)
        _ = Timer.scheduledTimer(withTimeInterval: 0.025, repeats: true) { _ in driver.poll() }
    }
    withExtendedLifetime(peer) { app.run() }
} catch { fputs("direct panel fixture: " + error.localizedDescription + "\n", stderr); exit(1) }
