import AppKit
import WebKit

private func rendererSocket(_ path: String) throws -> FileHandle {
    let bytes = Array(path.utf8CString)
    var address = sockaddr_un()
    guard bytes.count <= MemoryLayout.size(ofValue: address.sun_path) else { throw LocationFailure("Renderer socket path is too long") }
    let size = socklen_t(MemoryLayout<sockaddr_un>.size)
    address.sun_len = UInt8(size)
    address.sun_family = sa_family_t(AF_UNIX)
    withUnsafeMutableBytes(of: &address.sun_path) { target in target.copyBytes(from: bytes.map(UInt8.init(bitPattern:))) }
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { throw LocationFailure("Cannot create renderer socket: " + String(cString: strerror(errno))) }
    let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    var on: Int32 = 1
    guard setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout.size(ofValue: on))) == 0,
          withUnsafePointer(to: &address, { pointer in
              pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, size) }
          }) == 0 else { throw LocationFailure("Cannot connect renderer socket: " + String(cString: strerror(errno))) }
    return file
}

private final class RelatedPanel {
    let source: WindowAttachPanel
    let web: WKWebView
    let panel: NSPanel
    init(_ source: WindowAttachPanel, configuration: WKWebViewConfiguration) {
        self.source = source
        let frame = NSRect(x: 0, y: 0, width: 640, height: 24)
        web = WKWebView(frame: frame, configuration: configuration)
        panel = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.contentView = web
    }
    func close() { panel.close() }
}

// [LAW:single-enforcer] One owner per socket generation, with an independent
// about:blank child for each live session attachment. Only the owner speaks
// renderer lines. Removing a child leaves the owner's heap and socket alive.
final class RendererPeer: NSObject, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    private let page: URL
    private let socket: FileHandle
    private let generation: String
    private let web: WKWebView
    private var opening: WindowAttachPanel?
    private var panels = [String: RelatedPanel]()
    private let writes = DispatchQueue(label: "cc-candybar.renderer-writes")
    private var pendingWriteBytes = 0
    private let control = WindowControlOutput()
    private var started = false
    private var ending = false

    init(page: URL, path: String, generation: String) throws {
        guard !generation.isEmpty, FileManager.default.isReadableFile(atPath: page.path) else {
            throw LocationFailure("Renderer needs a generation and a readable local page")
        }
        self.generation = generation
        self.page = page.standardizedFileURL
        socket = try rendererSocket(path)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = true
        web = WKWebView(frame: .zero, configuration: config)
        super.init()
        config.userContentController.add(self, name: "renderer")
        web.uiDelegate = self
        web.navigationDelegate = self
        web.loadFileURL(self.page, allowingReadAccessTo: self.page.deletingLastPathComponent())
    }

    private func fail(_ reason: String) {
        guard !ending else { return }
        ending = true
        control.send(.unavailable(WindowUnavailable(reason: reason))) { exit(EXIT_FAILURE) }
        // EOF retires the owner even if the controller never drains stdout.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { exit(EXIT_FAILURE) }
    }

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let blank = action.request.url?.absoluteString == "about:blank"
        let main = action.targetFrame?.isMainFrame == true
        let owner = view === web
        let allowed = owner && main && !started && action.request.url?.standardizedFileURL == page
            || blank && (owner && opening != nil && action.targetFrame == nil || !owner && main)
        decisionHandler(allowed ? .allow : .cancel)
    }
    func webView(_ view: WKWebView, createWebViewWith config: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard view === web, let source = opening, panels[source.attachment] == nil,
              action.request.url?.absoluteString == "about:blank", action.targetFrame == nil else { return nil }
        let child = RelatedPanel(source, configuration: config)
        child.web.navigationDelegate = self
        panels[source.attachment] = child
        return child.web
    }
    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { fail(error.localizedDescription) }
    func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { fail(error.localizedDescription) }
    func webViewWebContentProcessDidTerminate(_ view: WKWebView) { fail("WebKit renderer content process ended") }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        guard view === web, !started else { return }
        started = true
        web.evaluateJavaScript("window.rendererIsBound === true") { result, error in
            guard error == nil, result as? Bool == true else {
                self.fail(error?.localizedDescription ?? "Window page has no renderer engine"); return
            }
            self.serve()
        }
    }

    private func serve() {
        control.send(.engineReady(WindowEngineReady(generation: generation)))
        follow(socket.fileDescriptor) { bytes, done in
            let line = String(decoding: bytes, as: UTF8.self)
            guard line.utf8.elementsEqual(bytes) else { throw LocationFailure("Invalid UTF-8 renderer line") }
            self.deliver(.rendererLine(WindowRendererLine(line: line)), done)
        }
        follow(STDIN_FILENO) { bytes, done in
            let command = try JSONDecoder().decode(WindowWire.self, from: bytes)
            switch command {
            case let .attachPanel(source):
                guard source.generation == self.generation else { done(); return }
                guard !source.attachment.isEmpty, !source.session.isEmpty, self.panels[source.attachment] == nil else {
                    throw LocationFailure("Invalid or duplicate renderer attachment")
                }
                self.opening = source
                self.deliver(command) {
                    self.opening = nil
                    guard self.panels[source.attachment] != nil else { self.fail("WebKit did not create the requested panel"); return }
                    done()
                }
            case let .detachPanel(source):
                guard source.generation == self.generation, let panel = self.panels[source.attachment],
                      panel.source.session == source.session else { done(); return }
                self.panels.removeValue(forKey: source.attachment)
                self.deliver(command) {
                    panel.close()
                    self.control.send(.panelDetached(source))
                    done()
                }
            default: throw LocationFailure("Unexpected renderer control command")
            }
        }
    }

    private func deliver(_ message: WindowWire, _ done: @escaping () -> Void) {
        message.deliver(to: web) { result in
            if case let .failure(error) = result {
                let detail = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String
                self.fail(detail ?? error.localizedDescription)
                return
            }
            done()
        }
    }
    // Backpressure is per input stream. The next line is read only once the
    // main thread has received this line's WebKit completion.
    private func follow(_ fd: Int32, receive: @escaping (Data, @escaping () -> Void) throws -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                try readWindowLines(fd) { bytes in
                    let consumed = DispatchSemaphore(value: 0)
                    DispatchQueue.main.async {
                        do { try receive(bytes) { consumed.signal() } }
                        catch { self.fail(error.localizedDescription) }
                    }
                    consumed.wait()
                }
                DispatchQueue.main.async { self.fail(fd == STDIN_FILENO ? "Renderer control closed" : "Renderer socket closed") }
            } catch { DispatchQueue.main.async { self.fail(error.localizedDescription) } }
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame else { return }
        do {
            let event = try WindowWire(object: message.body)
            if message.webView === web, message.frameInfo.request.url?.standardizedFileURL == page {
                guard case let .rendererLine(payload) = event, !payload.line.utf8.contains(10),
                      payload.line.utf8.count <= windowLineLimit else { throw LocationFailure("Invalid outbound renderer line") }
                var bytes = Data(payload.line.utf8)
                bytes.append(10)
                let outbound = bytes
                // A peer that stops reading cannot retain unlimited output.
                guard pendingWriteBytes + outbound.count <= 2 * (windowLineLimit + 1) else {
                    throw LocationFailure("Renderer socket output backlog exceeded 32 MiB")
                }
                pendingWriteBytes += outbound.count
                writes.async {
                    do {
                        try self.socket.write(contentsOf: outbound)
                        DispatchQueue.main.async { self.pendingWriteBytes -= outbound.count }
                    }
                    catch { DispatchQueue.main.async { self.fail(error.localizedDescription) } }
                }
            } else if let panel = panels.values.first(where: { $0.web === message.webView }) {
                let source = panel.source
                switch event {
                case let .press(press):
                    control.send(.attachedPress(WindowAttachedPress(generation: generation, attachment: source.attachment, session: source.session, press: press)))
                case let .hover(hover):
                    control.send(.attachedHover(WindowAttachedHover(generation: generation, attachment: source.attachment, session: source.session, hover: hover)))
                case let .presented(presented):
                    control.send(.attachedPresented(WindowAttachedPresented(generation: generation, attachment: source.attachment, session: source.session, presented: presented)))
                case let .contentHeight(height):
                    guard height.rows >= 0, height.generation == generation,
                          height.attachment == source.attachment, height.session == source.session else {
                        throw LocationFailure("Unexpected content height source")
                    }
                    control.send(event)
                default: throw LocationFailure("Unexpected event from attached panel")
                }
            }
        } catch { fail(error.localizedDescription) }
    }
}
