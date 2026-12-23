// The packaged renderer's relay and DOM run without a terminal observation.
import AppKit
import WebKit

private final class Driver: NSObject, WKUIDelegate {
    let folder: URL
    let peer: RendererPeer
    private var responseID: String?

    init(_ folder: URL, peer: RendererPeer) {
        self.folder = folder
        self.peer = peer
    }

    func poll() {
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
            case .window: finish(["value": peer.directPanelTestWindow])
            case let .hit(x, y):
                guard let hit = peer.directPanelTestHit(NSPoint(x: x, y: y)) else { return finish(["missing": true]) }
                finish(["value": hit])
            case let .show(session, frame): peer.directPanelTestDisplay(session, shown: frame.rect, done: displayed)
            case let .hide(session): peer.directPanelTestDisplay(session, shown: nil, done: displayed)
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

    // [LAW:behavior-not-structure] Hold both the child and AppKit itself.
    // The client releases the UI only after its changed terminal poll returns.
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        do {
            try Data().write(to: folder.appendingPathComponent("paint-started"), options: .atomic)
            let release = folder.appendingPathComponent("release-paint")
            let limit = ProcessInfo.processInfo.systemUptime + 10
            while !FileManager.default.fileExists(atPath: release.path) {
                guard ProcessInfo.processInfo.systemUptime < limit else {
                    throw LocationFailure("No terminal answer while the UI was held")
                }
                Thread.sleep(forTimeInterval: 0.005)
            }
            completionHandler(true)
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
        guard peer.directPanelTestOpener.configuration.preferences.inactiveSchedulingPolicy ==
                WKWebViewConfiguration().preferences.inactiveSchedulingPolicy else {
            throw LocationFailure("Panel opener lost WebKit's default scheduling policy")
        }
    }
    let folder = page.deletingLastPathComponent()
    // [LAW:nothing-unseen] Charge the opener's WebContent process separately.
    // Terminal work already counts toward the helper's CPU time.
    if FileManager.default.fileExists(atPath: folder.appendingPathComponent("processes.wanted").path) {
        _ = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { timer in
            func pid(_ view: WKWebView) -> Int32 { (view.value(forKey: "_webProcessIdentifier") as? NSNumber)?.int32Value ?? 0 }
            let opener = pid(peer.directPanelTestOpener)
            guard opener > 0 else { return }
            timer.invalidate()
            do {
                let bytes = try JSONSerialization.data(withJSONObject: ["opener": opener])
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
