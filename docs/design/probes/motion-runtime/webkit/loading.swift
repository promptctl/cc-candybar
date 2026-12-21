// What a WKWebView page can load beside itself, by how the native side loads
// it. The bar uses loadFileURL with default preferences; the other two are
// settings native code could choose. The view sits in no window, as the
// bar's owner page does, and needs no display frames.
// Run: swiftc -o /tmp/motion-loading loading.swift && /tmp/motion-loading <consumer out>/esm
import AppKit
import WebKit

let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let checks = """
const outcome = (p) => p.then((v) => "ok " + v, (e) => e.name + ": " + e.message);
return JSON.stringify({
  origin: location.origin,
  moduleImport: await outcome(import("./bare.js").then((m) => Object.keys(m).length + " exports")),
  fetchWasmStreaming: await outcome(WebAssembly.instantiateStreaming(fetch("add.wasm")).then(({ instance }) => instance.exports.add(2, 3))),
  fetchWasmBytes: await outcome(fetch("add.wasm").then((r) => r.arrayBuffer()).then((b) => WebAssembly.instantiate(b)).then(({ instance }) => instance.exports.add(2, 3))),
  workerScript: await outcome(new Promise((done, fail) => {
    const worker = new Worker("worker.js");
    worker.onmessage = ({ data }) => done(data);
    worker.onerror = (e) => fail(new Error(e.message || "worker error"));
  })),
});
"""

// Serves the directory under a custom scheme, with the MIME types a web
// server would send.
final class Directory: NSObject, WKURLSchemeHandler {
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let file = directory.appendingPathComponent(task.request.url!.path)
        guard let data = try? Data(contentsOf: file) else {
            task.didFailWithError(URLError(.fileDoesNotExist)); return
        }
        let types = ["html": "text/html", "js": "text/javascript", "wasm": "application/wasm"]
        task.didReceive(HTTPURLResponse(url: task.request.url!, statusCode: 200, httpVersion: "HTTP/1.1",
                                        headerFields: ["Content-Type": types[file.pathExtension] ?? "application/octet-stream"])!)
        task.didReceive(data)
        task.didFinish()
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

final class Loaded: NSObject, WKNavigationDelegate {
    var done: ((Error?) -> Void)?
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { done?(nil) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { done?(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { done?(error) }
}

enum Load: String, CaseIterable {
    case fileDefault = "loadFileURL, default preferences (the bar)"
    case fileAccess = "loadFileURL, file access from file URLs enabled"
    case scheme = "custom scheme handler"
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
var results = [String: String]()
var keep: [AnyObject] = []

func run(_ remaining: [Load]) {
    guard let load = remaining.first else {
        print(String(data: try! JSONSerialization.data(withJSONObject: results, options: [.prettyPrinted, .sortedKeys]), encoding: .utf8)!)
        exit(0)
    }
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    let handler = Directory()
    if load == .fileAccess {
        // Private keys, read by WebKit through key-value coding.
        config.preferences.setValue(true, forKey: "allowFileAccessFromFileURLs")
        config.setValue(true, forKey: "allowUniversalAccessFromFileURLs")
    }
    if load == .scheme { config.setURLSchemeHandler(handler, forURLScheme: "motion-probe") }
    let web = WKWebView(frame: .zero, configuration: config)
    let loaded = Loaded()
    web.navigationDelegate = loaded
    keep = [web, loaded, handler, config]
    loaded.done = { error in
        loaded.done = nil
        if let error {
            results[load.rawValue] = "page did not load: \(error.localizedDescription)"
            run(Array(remaining.dropFirst())); return
        }
        web.callAsyncJavaScript(checks, arguments: [:], in: nil, in: .page) { result in
            switch result {
            case let .success(value): results[load.rawValue] = value as? String ?? "\(value)"
            case let .failure(error): results[load.rawValue] = "probe threw: \(error.localizedDescription)"
            }
            run(Array(remaining.dropFirst()))
        }
    }
    switch load {
    case .fileDefault, .fileAccess:
        let page = directory.appendingPathComponent("blank.html")
        web.loadFileURL(page, allowingReadAccessTo: directory)
    case .scheme:
        web.load(URLRequest(url: URL(string: "motion-probe://probe/blank.html")!))
    }
}

run(Load.allCases)
app.run()
