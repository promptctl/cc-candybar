// Test-only observer for the packaged renderer. The daemon starts this private
// helper with its ordinary renderer arguments and owns the relay and windows.
import AppKit
import WebKit

// [LAW:types-are-the-program] The requests the suite sends. An opener carries the script it runs; a failure of an attached child carries none. Any other operation, or a script sent with a failure, fails to decode.
private struct Probe: Decodable {
    enum Request {
        case opener(script: String)
        case failChild
    }
    let id: String
    let marker: String
    let request: Request
    private enum Keys: String, CodingKey { case id, marker, operation, script }
    init(from decoder: Decoder) throws {
        let keys = try decoder.container(keyedBy: Keys.self)
        id = try keys.decode(String.self, forKey: .id)
        marker = try keys.decode(String.self, forKey: .marker)
        switch try keys.decode(String.self, forKey: .operation) {
        case "opener":
            request = .opener(script: try keys.decode(String.self, forKey: .script))
        case "failChild":
            guard !keys.contains(.script) else {
                throw DecodingError.dataCorruptedError(forKey: .script, in: keys, debugDescription: "a failChild probe takes no script")
            }
            request = .failChild
        default:
            throw DecodingError.dataCorruptedError(forKey: .operation, in: keys, debugDescription: "unknown probe operation")
        }
    }
}
private final class Driver {
    let folder: URL
    let opener: WKWebView
    let attachedPanels: () -> [(session: String, web: WKWebView)]
    var busy = false
    private var responseID: String?
    let lose: (WKWebView) -> Void
    init(_ folder: URL, opener: WKWebView,
         attachedPanels: @escaping () -> [(session: String, web: WKWebView)],
         lose: @escaping (WKWebView) -> Void) {
        self.folder = folder
        self.opener = opener
        self.attachedPanels = attachedPanels
        self.lose = lose
    }

    func poll() {
        let request = folder.appendingPathComponent("probe.json")
        guard !busy, let bytes = try? Data(contentsOf: request) else { return }
        busy = true
        do {
            let envelope = (try? JSONSerialization.jsonObject(with: bytes)) as? [String: Any]
            responseID = envelope?["id"] as? String
            try FileManager.default.removeItem(at: request)
            let probe = try JSONDecoder().decode(Probe.self, from: bytes)
            guard responseID == probe.id else {
                throw LocationFailure("Missing direct-panel probe ID")
            }
            switch probe.request {
            case let .opener(script): inspectOpener(probe, script: script)
            case .failChild: failChild(probe)
            }
        } catch { finish(["error": error.localizedDescription]) }
    }

    // The child's WebKit content process is ended here, as a real termination would end it. RendererPeer then reports the child lost, and the page keeps running until the daemon detaches it.
    private func failChild(_ probe: Probe) {
        // [LAW:one-source-of-truth] RendererPeer owns the attached child views; select that authoritative collection by session marker.
        guard let view = attachedPanel(for: probe.marker) else {
            finish(["missing": true]); return
        }
        // [LAW:no-silent-failure] exception: a child the peer already failed is still listed until the daemon detaches it, so this answers true for it and changes nothing. No suite probe does that, and excluding such children would change the shipped helper's source.
        lose(view)
        finish(["value": true])
    }
    private func inspectOpener(_ probe: Probe, script: String) {
        // [LAW:effects-at-boundaries] Run JavaScript diagnostics through RendererPeer's opener, which remains responsive while its child is hidden.
        let view = opener
        view.callAsyncJavaScript(script, arguments: ["marker": probe.marker], in: nil, in: .page) { result in
            switch result {
            case let .success(value) where value as? String == "__CANDYBAR_PROBE_MISSING__":
                self.finish(["missing": true])
            case let .success(value):
                self.finish(["value": value])
            case let .failure(error):
                self.finish(["error": (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription])
            }
        }
    }
    // [LAW:one-source-of-truth] A session marker selects its owned child. A session that is not attached is missing, never a different child.
    private func attachedPanel(for marker: String) -> WKWebView? {
        attachedPanels().first(where: { $0.session == marker })?.web
    }
    private func finish(_ payload: [String: Any]) {
        do {
            var response = payload
            if let responseID { response["id"] = responseID }
            let bytes = try JSONSerialization.data(withJSONObject: response)
            try bytes.write(to: folder.appendingPathComponent("reply.json"), options: .atomic)
        } catch { fputs("direct panel fixture: " + error.localizedDescription + "\n", stderr); exit(1) }
        responseID = nil
        busy = false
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
    // [LAW:effects-at-boundaries] A DOM-only test has no terminal. It
    // must never discover a window from the process running the suite.
    let peer = try RendererPeer(page: page, path: args[3], generation: args[4]) { _,_,_ in
        throw LocationFailure("The DOM fixture has no terminal window")
    }
    let driver = Driver(page.deletingLastPathComponent(), opener: peer.directPanelTestOpener,
                        attachedPanels: { peer.directPanelTestChildren },
                        lose: peer.webViewWebContentProcessDidTerminate)
    let timer = Timer.scheduledTimer(withTimeInterval: 0.025, repeats: true) { _ in driver.poll() }
    withExtendedLifetime((peer,driver,timer)) { app.run() }
} catch { fputs("direct panel fixture: " + error.localizedDescription + "\n", stderr); exit(1) }
