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
    let placement: WindowPanel
    var web: WKWebView? { placement.web }
    var failed = false
    var ready = false
    var returning: UUID?
    init(_ source: WindowAttachPanel, placement: WindowPanel) {
        self.source = source
        self.placement = placement
    }
    func leave() {
        ready = false
        returning = nil
        placement.removeDocument()
    }
    func close() {
        leave()
        placement.retire()
    }
}

// [LAW:single-enforcer] The socket owner outlives all documents. Attachments
// keep observing geometry even when no document is ordered in.
final class RendererPeer: NSObject, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
    private let page: URL
    private let socket: FileHandle
    private let generation: String
    private let observe: ObserveTerminal
    private let web: WKWebView
    private let turns: WKWebView
    private var opening: (panel: RelatedPanel, token: UUID)?
    private var waiting = [(panel: RelatedPanel, token: UUID, message: WindowWire, drawn: () -> Void)]()
    private var panels = [String: RelatedPanel]()
#if DIRECT_PANEL_TEST
    // [LAW:effects-at-boundaries] Expose owned views only to the isolated native test helper.
    var directPanelTestOpener: WKWebView { web }
    var directPanelTestRenderer: WKWebView { turns }
    var directPanelTestChildren: [(session: String, web: WKWebView)] {
        panels.values.compactMap { panel in panel.web.map { (panel.source.session, $0) } }
    }

    func directPanelTestDisplay(_ session: String, shown: Bool, done: @escaping (Bool) -> Void) {
        guard let panel = panels.values.first(where: { $0.source.session == session && !$0.failed }) else { return done(false) }
        let source = panel.source
        if !shown {
            presence(source, .hidden("Test terminal hidden"))
            done(true)
        } else if panel.ready {
            done(true)
        } else {
            presence(source, .returning { [weak self] in
                self?.presence(source, .ready)
                done(true)
            })
        }
    }
#endif
    private let writes = DispatchQueue(label: "cc-candybar.renderer-writes")
    private var pendingWriteBytes = 0
    private let control = WindowControlOutput()
    private var bound = Set<ObjectIdentifier>()
    private var ending = false

    init(page: URL, path: String, generation: String, observe: @escaping ObserveTerminal = WindowObserver.observe) throws {
        self.observe = observe
        guard !generation.isEmpty, FileManager.default.isReadableFile(atPath: page.path) else {
            throw LocationFailure("Renderer needs a generation and a readable local page")
        }
        self.generation = generation
        self.page = page.standardizedFileURL
        socket = try rendererSocket(path)
        // [LAW:effects-at-boundaries] Unrelated data stores give the two
        // pages independent WebContent processes. Only the opener shares
        // its event loop and heap with the panels it creates.
        func owner(opensPanels: Bool) -> WKWebView {
            let config = WKWebViewConfiguration()
            config.websiteDataStore = .nonPersistent()
            config.preferences.javaScriptCanOpenWindowsAutomatically = opensPanels
            // [LAW:effects-at-boundaries] The socket owner still serves terminal polls
            // with no panel attached. Preparing to suspend between replies blocks main.
            if #available(macOS 14.0, *), !opensPanels {
                config.preferences.inactiveSchedulingPolicy = .none
            }
            return WKWebView(frame: .zero, configuration: config)
        }
        web = owner(opensPanels: true)
        turns = owner(opensPanels: false)
        super.init()
        web.uiDelegate = self
        for view in [web, turns] {
            let controller = view.configuration.userContentController
            controller.add(self, name: "renderer")
            controller.addScriptMessageHandler(self, contentWorld: .page, name: view === web ? "toRenderer" : "toPanels")
            view.navigationDelegate = self
            view.loadFileURL(self.page, allowingReadAccessTo: self.page.deletingLastPathComponent())
        }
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
        let owner = view === web || view === turns
        let allowed = owner && main && !bound.contains(ObjectIdentifier(view)) && action.request.url?.standardizedFileURL == page
            || blank && (view === web && opening != nil && action.targetFrame == nil || !owner && main)
        decisionHandler(allowed ? .allow : .cancel)
    }
    func webView(_ view: WKWebView, createWebViewWith config: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard view === web, let (panel, token) = opening, panel.returning == token,
              panel.web == nil, action.request.url?.absoluteString == "about:blank", action.targetFrame == nil else { return nil }
        let child = panel.placement.install(config)
        child.navigationDelegate = self
        // WebKit has identified this child. Its fonts and the renderer's
        // answer can load independently of the next window.open.
        opening = nil
        DispatchQueue.main.async { self.openNext() }
        return child
    }

    // [LAW:effects-at-boundaries] A detached WebContent process can defer
    // a socket completion by 100 ms. Associate the zero-sized owner with
    // one window it serves, without giving it pixels, input or a window
    // of its own. AppKit subviews do not share a WebKit document or VM.
    private func followVisiblePanel() {
        if panels.values.contains(where: { $0.ready && $0.web === turns.superview }) { return }
        turns.removeFromSuperview()
        panels.values.first(where: { $0.ready })?.web?.addSubview(turns)
    }

    private func observePanel(_ source: WindowAttachPanel) -> RelatedPanel {
        let placement = WindowPanel(observeTerminal: observe, availability: { [weak self] value in
            self?.control.send(.panelAvailability(WindowPanelAvailability(generation: source.generation, attachment: source.attachment, session: source.session, availability: value)))
        }, presence: { [weak self] report in
            self?.presence(source, report)
        }, metrics: { [weak self] value, fitted in
            self?.deliver(.panelMetrics(WindowPanelMetrics(generation: source.generation, attachment: source.attachment, session: source.session, metrics: value)),
                          onError: { self?.lost(source, $0) }, fitted)
        })
        return RelatedPanel(source, placement: placement)
    }

    private func presence(_ source: WindowAttachPanel, _ report: PanelPresence) {
        guard let panel = current(source.generation, source.session, source.attachment) else { return }
        let (state, reason) = report.message
        func message(_ state: WindowPanelStateState) -> WindowWire {
            .panelState(WindowPanelState(generation: generation, attachment: source.attachment,
                                         session: source.session, state: state, reason: reason))
        }
        // [LAW:locality-or-seam] Named renderers can serve an older three-state host. Only the
        // paired page distinguishes an imminent return from a hidden panel.
        control.send(message(state == .covered ? .hidden : state))
        switch report {
        case let .returning(drawn):
            let token = UUID()
            panel.returning = token
            waiting.append((panel, token, message(.covered), drawn))
            openNext()
        case .ready:
            guard let child = panel.web else { return }
            deliver(message(.ready), onError: { self.lost(source, $0) }) {
                guard panel.web === child else { return }
                panel.placement.acceptsInput(true)
            }
            panel.ready = true
            followVisiblePanel()
        case .obscured, .hidden, .unavailable:
            panel.leave()
            followVisiblePanel()
            waiting.removeAll { $0.panel === panel }
            deliver(message(state == .covered ? .hidden : state), onError: { self.lost(source, $0) }) {}
        }
    }

    // [LAW:no-ambient-temporal-coupling] WebKit supplies no attachment ID
    // when it calls createWebViewWith. Only one return can open a child at
    // once. A departure cancels even a return waiting for its stylesheet.
    private func openNext() {
        guard opening == nil else { return }
        while !waiting.isEmpty {
            let (panel, token, message, drawn) = waiting.removeFirst()
            guard panel.returning == token else { continue }
            opening = (panel, token)
            var failure: String?
            deliver(message, onError: { failure = $0 }) {
                if self.opening?.token == token {
                    self.opening = nil
                    self.openNext()
                }
                guard panel.returning == token else { return }
                panel.returning = nil
                if let failure { self.lost(panel.source, failure) }
                else if panel.web == nil { self.lost(panel.source, "WebKit did not create the requested panel") }
                else { drawn() }
            }
            return
        }
    }

    private func failed(_ view: WKWebView, _ reason: String) {
        if view === web || view === turns { fail(reason); return }
        guard let panel = panels.values.first(where: { $0.web === view }), !panel.failed else { return }
        lost(panel.source, reason)
    }
    private func lost(_ source: WindowAttachPanel, _ reason: String) {
        if let panel = panels[source.attachment] {
            guard !panel.failed else { return }
            panel.failed = true
            panel.close()
            followVisiblePanel()
        }
        control.send(.panelLost(WindowPanelLost(generation: generation, attachment: source.attachment, session: source.session, reason: reason)))
    }
    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(view, error.localizedDescription) }
    func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(view, error.localizedDescription) }
    func webViewWebContentProcessDidTerminate(_ view: WKWebView) { failed(view, "WebKit renderer content process ended") }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        guard view === web || view === turns else { return }
        view.evaluateJavaScript("window.rendererIsBound === true") { result, error in
            guard error == nil, result as? Bool == true else {
                self.fail(error?.localizedDescription ?? "Window page has no renderer engine"); return
            }
            // [LAW:no-ambient-temporal-coupling] No turn or attachment
            // can send to the other owner before both have bound the link.
            if self.bound.insert(ObjectIdentifier(view)).inserted && self.bound.count == 2 { self.serve() }
        }
    }

    private func serve() {
        control.send(.engineReady(WindowEngineReady(generation: generation)))
        follow(socket.fileDescriptor) { bytes, done in
            let line = String(decoding: bytes, as: UTF8.self)
            guard line.utf8.elementsEqual(bytes) else { throw LocationFailure("Invalid UTF-8 renderer line") }
            // [LAW:single-enforcer] The host mailbox waits for the page's
            // reply. WebKit can defer the call's completion long after that
            // reply, so use it only to report errors on this stream.
            self.deliver(.rendererLine(WindowRendererLine(line: line))) {}
            done()
        }
        follow(STDIN_FILENO) { bytes, done in
            let command = try JSONDecoder().decode(WindowWire.self, from: bytes)
            switch command {
            case let .attachPanel(source):
                guard source.generation == self.generation else { done(); return }
                guard !source.attachment.isEmpty, !source.session.isEmpty, self.panels[source.attachment] == nil else {
                    throw LocationFailure("Invalid or duplicate renderer attachment")
                }
                self.panels[source.attachment] = self.observePanel(source)
                self.deliver(command, onError: { self.lost(source, $0) }, done)
            case let .detachPanel(source):
                guard source.generation == self.generation, let panel = self.panels[source.attachment],
                      panel.source.session == source.session else { done(); return }
                self.panels.removeValue(forKey: source.attachment)
                panel.leave()
                self.followVisiblePanel()
                self.waiting.removeAll { $0.panel === panel }
                self.deliver(command, onError: { reason in
                    fputs("Retiring WebKit panel: " + reason + "\n", stderr)
                }) {
                    panel.close()
                    self.control.send(.panelDetached(source))
                    done()
                }
            case let .panelClients(value):
                try self.current(value.generation, value.session, value.attachment)?.placement.receive(.clients(WindowClients(clients: value.clients)))
                done()
            case let .panelLayout(value):
                try self.current(value.generation, value.session, value.attachment)?.placement.receive(.layout(value.layout))
                done()
            case let .panelHandoff(value):
                guard let panel = self.current(value.generation, value.session, value.attachment) else { done(); return }
                self.deliver(command, onError: { self.lost(panel.source, $0) }, done)
            case let .panelPointer(value):
                guard let panel = self.current(value.generation, value.session, value.attachment) else { done(); return }
                self.deliver(command, onError: { self.lost(panel.source, $0) }, done)
            default: throw LocationFailure("Unexpected renderer control command")
            }
        }
    }

    private func current(_ generation: String, _ session: String, _ attachment: String) -> RelatedPanel? {
        guard generation == self.generation, let panel = panels[attachment], !panel.failed, panel.source.session == session else { return nil }
        return panel
    }

    private func deliver(_ message: WindowWire, onError: ((String) -> Void)? = nil, _ done: @escaping () -> Void) {
        let destination: WKWebView
        if case .rendererLine = message { destination = turns } else { destination = web }
        message.deliver(to: destination) { result in
            if case let .failure(error) = result {
                let detail = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String
                let reason = detail ?? error.localizedDescription
                if let onError = onError { onError(reason) } else { self.fail(reason); return }
            }
            done()
        }
    }
    // Each stream waits independently for its main-thread receiver. Panel
    // commands can hold their reader until WebKit finishes the operation.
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

    // The two pages are from one build. Swift passes their private messages
    // through unchanged. The socket never waits for a panel to consume one.
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, message.webView === web || message.webView === turns,
              let text = message.body as? String else { replyHandler(nil, "Expected an owner message"); return }
        let destination = message.webView === turns ? web : turns
        destination.callAsyncJavaScript("return window.receiveLink(text)", arguments: ["text": text], in: nil, in: .page) { result in
            switch result {
            case .success(let value): replyHandler(value, nil)
            case .failure(let error):
                let reason = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription
                replyHandler(nil, reason)
                // A lost invalidation can strand a static picture forever.
                if message.webView === self.turns { self.fail(reason) }
            }
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame else { return }
        do {
            let event = try WindowWire(object: message.body)
            if message.webView === web || message.webView === turns, message.frameInfo.request.url?.standardizedFileURL == page {
                if message.webView === web, case let .contentHeight(height) = event {
                    guard let panel = current(height.generation, height.session, height.attachment), height.rows >= 0 else { return }
                    panel.placement.contentPresented()
                    control.send(event)
                    return
                }
                guard message.webView === turns, case let .rendererLine(payload) = event else {
                    let kind = (message.body as? [String: Any])?["kind"] as? String ?? "unknown"
                    throw LocationFailure("Expected an outbound renderer line, received \(kind)")
                }
                let lineBytes = payload.line.utf8
                guard !lineBytes.contains(10) else {
                    throw LocationFailure("Outbound renderer line contains a raw LF (\(lineBytes.count) bytes)")
                }
                guard lineBytes.count <= windowLineLimit else {
                    throw LocationFailure("Outbound renderer line exceeds 16 MiB (\(lineBytes.count) bytes)")
                }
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
            } else if let view = message.webView, let panel = panels.values.first(where: { !$0.failed && $0.web === view }) {
                let source = panel.source
                switch event {
                case let .press(press):
                    guard panel.ready else { return }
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
                    panel.placement.contentPresented()
                    control.send(event)
                case let .handoffEnded(ended):
                    guard current(ended.generation, ended.session, ended.attachment) === panel else { return }
                    control.send(event)
                case let .panelActivate(input):
                    guard panel.ready else { return }
                    guard current(input.generation, input.session, input.attachment) === panel,
                          input.sequence > 0, input.revision > 0 else { return }
                    control.send(event)
                case let .panelPointer(input):
                    guard current(input.generation, input.session, input.attachment) === panel else { return }
                    control.send(event)
                default: throw LocationFailure("Unexpected event from attached panel")
                }
            }
        } catch {
            if let view = message.webView { failed(view, error.localizedDescription) }
        }
    }
}
