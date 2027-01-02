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
    private let display: PanelDisplay
    var web: WKWebView? { placement.web }
    var failed = false
    private(set) var ready = false
    private var exposure: PanelExposureWatch?
    private var refresh: FrameRequests?
    // The last image can outlive the clock while the controls repaint.
    var canvas: MetalCanvas? {
        didSet {
            guard oldValue !== canvas else { return }
            // [LAW:no-ambient-temporal-coupling] A display link owns its Metal
            // layer even after the canvas is removed. Retire it before the
            // next canvas (or WebKit itself) starts serving frame requests.
            stopRefresh()
            oldValue?.cancelPresentations()
            oldValue?.removeFromSuperview()
        }
    }
    var returning: UUID?
    init(_ source: WindowAttachPanel, placement: WindowPanel, display: PanelDisplay) {
        self.source = source
        self.placement = placement
        self.display = display
    }
    @available(macOS 14.0, *)
    func nextFrame(in view: WKWebView, reply: @escaping (Double?) -> Void) {
        guard ready, let window = view.window, window.isVisible else {
#if SHATTER_TIMING
            reportShatterTiming("frame request declined, panel ready=\(ready) window visible=\(view.window?.isVisible ?? false)")
#endif
            endFrames()
            canvas = nil
            reply(nil)
            return
        }
        guard window.occlusionState.contains(.visible) else {
#if SHATTER_TIMING
            reportShatterTiming("frame request declined, window occluded")
#endif
            endFrames()
            reply(nil)
            return
        }
#if SHATTER_TIMING
        if refresh == nil {
            reportShatterTiming(canvas.map { "starting Metal clock \($0.token)" } ?? "starting WebKit clock")
        }
#endif
        let frames = refresh ?? canvas?.frames() ?? PanelRefresh(displayLink: view.displayLink)
        refresh = frames
        frames.next(reply)
    }
    func becomeReady(in window: NSWindow?, send: @escaping (Bool, @escaping () -> Void) -> Void) {
        ready = true
        guard let window, window.isVisible else { return }
        let watch = PanelExposureWatch(window: window, read: { window.occlusionState.contains(.visible) }, send: send)
        exposure = watch
        watch.update()
    }
    private func stopRefresh() {
        refresh?.stop()
        refresh = nil
    }
    func endFrames() {
        stopRefresh()
        canvas?.cancelPresentations()
    }
    func leave() {
        exposure = nil
        endFrames()
        canvas = nil
        ready = false
        returning = nil
        display.remove(placement)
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
    // [LAW:one-source-of-truth] One window shows the bar of the one session
    // the host binds the display to.
    private let display = PanelDisplay(PanelWindow())
    // [LAW:one-source-of-truth] The display's one observer of each client it
    // watches, kept across the attachments it shows.
    private lazy var observers: ClientObservers = {
        let observers = ClientObservers(observeTerminal: observe, availability: { [weak self] value in
            guard let self else { return }
            self.control.send(.displayAvailability(WindowDisplayAvailability(generation: self.generation, availability: value)))
        }, printed: { [weak self] value in
            guard let self else { return }
            self.control.send(.displayPrinted(WindowDisplayPrinted(generation: self.generation, printed: value)))
        })
        observers.changed = { [weak self] viewer in
            guard let self else { return }
            self.attached?.placement.changed(viewer)
        }
        return observers
    }()
    // [LAW:one-source-of-truth] Where the keyboard is, watched once for every
    // session the host serves, by the one helper the host asks.
    private lazy var keyboard = KeyboardWatch { [weak self] at in
        guard let self else { return }
        let report: WindowKeyboardAt
        switch at {
        case let .at(clients): report = WindowKeyboardAt(generation: self.generation, clients: clients, why: "")
        case let .none(why): report = WindowKeyboardAt(generation: self.generation, clients: [], why: why)
        }
        self.control.send(.keyboardAt(report))
    }
    private var terminal: TerminalRenderer?
    private var opening: (panel: RelatedPanel, token: UUID)?
    private var waiting = [(panel: RelatedPanel, token: UUID, message: WindowWire, drawn: () -> Void)]()
    // [LAW:types-are-the-program] The one attachment the host holds in the
    // display, failed or not, until it detaches it.
    private var attached: RelatedPanel?
#if DIRECT_PANEL_TEST
    // [LAW:effects-at-boundaries] Expose owned views only to the isolated native test helper.
    var directPanelTestOpener: WKWebView { web }
    var directPanelTestChildren: [(session: String, web: WKWebView)] {
        attached.flatMap { panel in panel.web.map { [(panel.source.session, $0)] } } ?? []
    }

    func directPanelTestDisplay(_ session: String, shown frame: NSRect?, done: @escaping (Bool) -> Void) {
        guard let panel = attached, panel.source.session == session, !panel.failed else { return done(false) }
        // [LAW:single-enforcer] The test reports through the placement's own
        // state, as stacking does, so a later displacement is not taken for a
        // repeat of an older one.
        let placement = panel.placement
        guard let frame else {
            display.release(placement)
            placement.state(.hidden("Test terminal hidden"))
            return done(true)
        }
        display.directPanelTestShow(placement, frame: frame)
        if panel.ready { return done(true) }
        placement.state(.returning { [weak placement] in
            placement?.state(.ready)
            done(true)
        })
    }

    // The display as a person would meet it, and which session holds it.
    var directPanelTestWindow: [String: Any] {
        let holder = display.directPanelTestHolder
        let session = attached.flatMap { $0.placement === holder ? $0.source.session : nil }
        return display.directPanelTestFacts.merging(["holder": session ?? NSNull()]) { $1 }
    }
    func directPanelTestHit(_ screen: NSPoint) -> [String: Any]? {
        guard let (web, point) = display.directPanelTestHit(screen),
              let panel = attached, panel.web === web else { return nil }
        return ["session": panel.source.session, "x": point.x, "y": point.y]
    }
#endif
    private let control = WindowControlOutput()
    private var starting = false
    private var ending = false

    init(page: URL, path: String, generation: String, observe: @escaping ObserveTerminal = WindowObserver.observe) throws {
        self.observe = observe
        guard !generation.isEmpty, FileManager.default.isReadableFile(atPath: page.path) else {
            throw LocationFailure("Renderer needs a generation and a readable local page")
        }
        self.generation = generation
        self.page = page.standardizedFileURL
        socket = try rendererSocket(path)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = true
        let frames = CanvasUploads()
        if #available(macOS 14.0, *) {
            config.setURLSchemeHandler(frames, forURLScheme: CanvasUploads.scheme)
        }
        web = WKWebView(frame: .zero, configuration: config)
        super.init()
        web.uiDelegate = self
        web.navigationDelegate = self
        let controller = web.configuration.userContentController
        controller.add(self, name: "renderer")
        controller.addScriptMessageHandler(self, contentWorld: .page, name: "toRenderer")
        if #available(macOS 14.0, *) {
            controller.addScriptMessageHandler(self, contentWorld: .page, name: "displayFrame")
            controller.addScriptMessageHandler(self, contentWorld: .page, name: "metalFrame")
            frames.destination = { [weak self] view in
                guard let panel = self?.attached, panel.web === view, panel.ready else { return nil }
                return panel.canvas
            }
        }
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
        let allowed = owner && main && !starting && action.request.url?.standardizedFileURL == page
            || blank && (view === web && opening != nil && action.targetFrame == nil || !owner && main)
        decisionHandler(allowed ? .allow : .cancel)
    }
    func webView(_ view: WKWebView, createWebViewWith config: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard view === web, let (panel, token) = opening, panel.returning == token,
              panel.web == nil, action.request.url?.absoluteString == "about:blank", action.targetFrame == nil else { return nil }
        let child = display.install(config, for: panel.placement)
        child.navigationDelegate = self
        // WebKit has identified this child. Its fonts and the renderer's
        // answer can load independently of the next window.open.
        opening = nil
        DispatchQueue.main.async { self.openNext() }
        return child
    }

    private func observePanel(_ source: WindowAttachPanel) -> RelatedPanel {
        let placement = WindowPanel(display: display, observers: observers, presence: { [weak self] report in
            self?.presence(source, report)
        }, metrics: { [weak self] value, fitted in
            self?.deliver(.panelMetrics(WindowPanelMetrics(generation: source.generation, attachment: source.attachment, session: source.session, metrics: value)),
                          onError: { self?.lost(source, $0) }, fitted)
        })
        return RelatedPanel(source, placement: placement, display: display)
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
            // [LAW:no-silent-failure] Ready follows the session's own drawing,
            // which only a document in the display can make.
            guard let child = panel.web else { return lost(source, "The bar was ready with no document in the display") }
            // [LAW:no-ambient-temporal-coupling] The ordered-in window's
            // initial exposure reaches the opener before ready starts time.
            panel.becomeReady(in: child.window) { [weak self, weak panel, weak child] exposed, done in
                guard let self, let panel, let child, self.attached === panel, panel.web === child else { return }
                self.exposure(exposed, for: panel, child: child, done)
            }
            deliver(message(.ready), onError: { [weak self, weak panel, weak child] reason in
                guard let self, let panel, let child, self.attached === panel, panel.web === child else { return }
                self.lost(source, reason)
            }) { self.display.acceptsInput(child) }
        case .hidden, .unavailable:
            panel.leave()
            waiting.removeAll { $0.panel === panel }
            deliver(message(state), onError: { self.lost(source, $0) }) {}
        }
    }

    private func exposure(_ exposed: Bool, for panel: RelatedPanel, child: WKWebView, _ done: @escaping () -> Void) {
        let source = panel.source
        deliver(.panelExposure(WindowPanelExposure(generation: generation, attachment: source.attachment,
                                                   session: source.session, exposed: exposed)),
                onError: { [weak self, weak panel, weak child] reason in
            guard let self, let panel, let child, self.attached === panel, panel.web === child else { return }
            self.lost(source, reason)
        }, done)
        // Settle an old frame after publishing the occlusion. Its last image
        // stays in the panel until a visible drawing takes over.
        if !exposed { panel.endFrames() }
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
        if view === web { fail(reason); return }
        guard let panel = attached, panel.web === view, !panel.failed else { return }
        lost(panel.source, reason)
    }
    private func lost(_ source: WindowAttachPanel, _ reason: String) {
        if let panel = attached, panel.source.attachment == source.attachment {
            guard !panel.failed else { return }
            panel.failed = true
            panel.close()
        }
        control.send(.panelLost(WindowPanelLost(generation: generation, attachment: source.attachment, session: source.session, reason: reason)))
    }
    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(view, error.localizedDescription) }
    func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(view, error.localizedDescription) }
    func webViewWebContentProcessDidTerminate(_ view: WKWebView) { failed(view, "WebKit renderer content process ended") }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        guard view === web, !starting else { return }
        starting = true
        view.evaluateJavaScript("window.rendererIsBound === true") { result, error in
            guard error == nil, result as? Bool == true else {
                self.fail(error?.localizedDescription ?? "Window page has no renderer engine"); return
            }
            TerminalRenderer.start(folder: self.page.deletingLastPathComponent(), socket: self.socket,
                                   generation: self.generation, notify: self.notify, failed: self.fail, ready: self.serve)
        }
    }

    private func serve(_ renderer: TerminalRenderer) {
        // [LAW:no-ambient-temporal-coupling] Both ends of the view link are
        // ready before the host can send a turn or attach a panel.
        terminal = renderer
        control.send(.engineReady(WindowEngineReady(generation: generation)))
        followControl { bytes, done in
            let command = try JSONDecoder().decode(WindowWire.self, from: bytes)
            switch command {
            case let .attachPanel(source):
                guard source.generation == self.generation else { done(); return }
                guard !source.attachment.isEmpty, !source.session.isEmpty else {
                    throw LocationFailure("Invalid renderer attachment")
                }
                // [LAW:single-enforcer] The host binds the display to one
                // session and detaches the last before it attaches the next.
                guard self.attached == nil else {
                    throw LocationFailure("The display already shows an attachment")
                }
                self.attached = self.observePanel(source)
                self.deliver(command, onError: { self.lost(source, $0) }, done)
            case let .detachPanel(source):
                guard source.generation == self.generation else { done(); return }
                // [LAW:no-silent-failure] Every detach is answered: the host
                // waits for its window to be clear. One for an attachment not
                // held finds the window already without it.
                guard let panel = self.attached, panel.source.attachment == source.attachment,
                      panel.source.session == source.session else {
                    self.control.send(.panelDetached(source))
                    done()
                    return
                }
                self.attached = nil
                panel.leave()
                self.waiting.removeAll { $0.panel === panel }
                self.deliver(command, onError: { reason in
                    fputs("Retiring WebKit panel: " + reason + "\n", stderr)
                }) {
                    panel.close()
                    self.control.send(.panelDetached(source))
                    done()
                }
            case let .displayClients(value):
                guard value.generation == self.generation else { done(); return }
                try self.observers.watch(value.clients)
                self.attached?.placement.realign()
                done()
            case let .panelLayout(value):
                try self.current(value.generation, value.session, value.attachment)?.placement.receive(.layout(value.layout))
                done()
            case let .displayReadRows(value):
                guard value.generation == self.generation else { done(); return }
                self.observers.readRows(value.seq)
                done()
            case let .panelHandoff(value):
                guard let panel = self.current(value.generation, value.session, value.attachment) else { done(); return }
                self.deliver(command, onError: { self.lost(panel.source, $0) }, done)
            case let .watchKeyboard(value):
                guard value.generation == self.generation else { done(); return }
                self.keyboard.watch(value.clients)
                done()
            default: throw LocationFailure("Unexpected renderer control command")
            }
        }
    }

    private func current(_ generation: String, _ session: String, _ attachment: String) -> RelatedPanel? {
        guard generation == self.generation, let panel = attached, panel.source.attachment == attachment, !panel.failed,
              panel.source.session == session else { return nil }
        return panel
    }

    private func deliver(_ message: WindowWire, onError: ((String) -> Void)? = nil, _ done: @escaping () -> Void) {
        message.deliver(to: web) { result in
            if case let .failure(error) = result {
                let detail = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String
                let reason = detail ?? error.localizedDescription
                if let onError = onError { onError(reason) } else { self.fail(reason); return }
            }
            done()
        }
    }
    // AppKit finishes one command before the control reader admits the next.
    private func followControl(_ receive: @escaping (Data, @escaping () -> Void) throws -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                try readWindowLines(STDIN_FILENO) { bytes in
                    let consumed = DispatchSemaphore(value: 0)
                    DispatchQueue.main.async {
                        do { try receive(bytes) { consumed.signal() } }
                        catch { self.fail(error.localizedDescription) }
                    }
                    consumed.wait()
                }
                // Only a complete control stream reaches EOF here. An earlier
                // failure owns the exit while its diagnostic drains.
                DispatchQueue.main.async {
                    guard !self.ending else { return }
                    self.ending = true
                    self.attached?.close()
                    exit(EXIT_SUCCESS)
                }
            } catch { DispatchQueue.main.async { self.fail(error.localizedDescription) } }
        }
    }

    private func notify(_ text: String, done: @escaping () -> Void) {
        web.callAsyncJavaScript("return window.receiveLink(text)", arguments: ["text": text], in: nil, in: .page) { result in
            switch result {
            case .success: done()
            case .failure(let error):
                // A lost invalidation can strand a static picture forever.
                self.fail((error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription)
            }
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        if #available(macOS 14.0, *), message.name == "metalFrame" {
            guard message.frameInfo.isMainFrame, let view = message.webView, let panel = attached,
                  panel.web === view, panel.ready else { replyHandler(NSNull(), nil); return }
            if let size = message.body as? [String: Int], let width = size["width"], let height = size["height"] {
                panel.canvas = MetalCanvas(view: view, width: width, height: height)
#if SHATTER_TIMING
                let exposed = view.window?.occlusionState.contains(.visible) ?? false
                let rate = view.window?.screen?.maximumFramesPerSecond ?? 0
                let result = panel.canvas?.token ?? "declined"
                reportShatterTiming("canvas \(width)x\(height) exposed=\(exposed) display=\(rate) Hz result=\(result)")
#endif
                guard let token = panel.canvas?.token else {
                    replyHandler(NSNull(), nil)
                    return
                }
                // A string remains the grant for older panel bundles.
                if size["canDrain"] == 1 { replyHandler(["token": token], nil) }
                else { replyHandler(token, nil) }
            } else if let draining = (message.body as? [String: String])?["drain"] {
                guard let canvas = panel.canvas, canvas.token == draining else {
                    replyHandler(NSNull(), nil)
                    return
                }
                canvas.drain { replyHandler(NSNull(), nil) }
            } else if let end = (message.body as? [String: String])?["end"] {
                if panel.canvas?.token == end { panel.canvas = nil }
                replyHandler(NSNull(), nil)
            } else { replyHandler(nil, "Unknown canvas request") }
            return
        }
        if #available(macOS 14.0, *), message.name == "displayFrame" {
            guard message.frameInfo.isMainFrame, let view = message.webView, let panel = attached,
                  panel.web === view else { replyHandler(NSNull(), nil); return }
            switch message.body as? String {
            case "next":
                panel.nextFrame(in: view) { replyHandler($0, nil) }
            case "stop":
                panel.endFrames()
                replyHandler(NSNull(), nil)
            default: replyHandler(nil, "Unknown display request")
            }
            return
        }
        guard message.frameInfo.isMainFrame, message.webView === web, let renderer = terminal,
              let text = message.body as? String else { replyHandler(nil, "Expected an owner message"); return }
        renderer.query(text, reply: replyHandler)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame else { return }
        do {
            let event = try WindowWire(object: message.body)
            if message.webView === web, message.frameInfo.request.url?.standardizedFileURL == page {
                guard case let .contentHeight(height) = event else { throw LocationFailure("Unexpected event from panel opener") }
                guard let panel = current(height.generation, height.session, height.attachment), height.rows >= 0 else { return }
                panel.placement.contentPresented()
                control.send(event)
            } else if let view = message.webView, let panel = attached, !panel.failed, panel.web === view {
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
                case let .panelLost(failure):
                    guard current(failure.generation, failure.session, failure.attachment) === panel else { return }
                    lost(source, failure.reason)
                case let .handoffEnded(ended):
                    guard current(ended.generation, ended.session, ended.attachment) === panel else { return }
                    control.send(event)
                case let .panelActivate(input):
                    guard panel.ready else { return }
                    guard current(input.generation, input.session, input.attachment) === panel,
                          input.sequence > 0, input.revision > 0 else { return }
                    control.send(event)
                default: throw LocationFailure("Unexpected event from attached panel")
                }
            }
        } catch {
            if let view = message.webView { failed(view, error.localizedDescription) }
        }
    }
}
