// Test-only observer for the packaged renderer. The daemon starts this private
// helper with its ordinary renderer arguments and owns the relay and windows.
import AppKit
import WebKit

private struct Probe: Decodable {
    let marker: String
    let lose: Bool?
    let script: String
}
private final class Driver {
    let folder: URL
    var busy = false
    let lose: (WKWebView) -> Void
    init(_ folder: URL, lose: @escaping (WKWebView) -> Void) { self.folder = folder; self.lose = lose }

    func poll() {
        let request = folder.appendingPathComponent("probe.json")
        guard !busy, let bytes = try? Data(contentsOf: request) else { return }
        busy = true
        do {
            let probe = try JSONDecoder().decode(Probe.self, from: bytes)
            try FileManager.default.removeItem(at: request)
            let views = NSApp.windows.compactMap { $0.contentView as? WKWebView }
            inspect(views[...], probe)
        } catch { finish(["error": error.localizedDescription]) }
    }

    private func inspect(_ views: ArraySlice<WKWebView>, _ probe: Probe) {
        guard let view = views.first else { finish(["missing": true]); return }
        view.callAsyncJavaScript("return document.body?.textContent.includes(marker) === true",
                                 arguments: ["marker":probe.marker], in: nil, in: .page) { result in
            guard case let .success(found) = result, found as? Bool == true else {
                self.inspect(views.dropFirst(), probe)
                return
            }
            if probe.lose == true { self.lose(view); self.finish(["value": true]); return }
            view.callAsyncJavaScript(probe.script, arguments: [:], in: nil, in: .page) { result in
                switch result {
                case let .success(value): self.finish(["value": value])
                case let .failure(error):
                    self.finish(["error": (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription])
                }
            }
        }
    }
    private func finish(_ payload: [String: Any]) {
        do {
            let bytes = try JSONSerialization.data(withJSONObject: payload)
            try bytes.write(to: folder.appendingPathComponent("reply.json"), options: .atomic)
        } catch { fputs("direct panel fixture: " + error.localizedDescription + "\n", stderr); exit(1) }
        busy = false
    }
}
let args = CommandLine.arguments
guard args.count == 5, args[1] == "renderer" else { exit(EX_USAGE) }
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let page = URL(fileURLWithPath: args[2])
do {
    let peer = try RendererPeer(page: page, path: args[3], generation: args[4])
    let driver = Driver(page.deletingLastPathComponent(), lose: peer.webViewWebContentProcessDidTerminate)
    let timer = Timer.scheduledTimer(withTimeInterval: 0.025, repeats: true) { _ in driver.poll() }
    withExtendedLifetime((peer,driver,timer)) { app.run() }
} catch { fputs("direct panel fixture: " + error.localizedDescription + "\n", stderr); exit(1) }
