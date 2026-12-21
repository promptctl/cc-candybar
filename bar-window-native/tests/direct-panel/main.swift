// Test-only observer for the packaged renderer. The daemon starts this private
// helper with its ordinary renderer arguments and owns the relay and windows.
import AppKit
import WebKit

private enum Operation: Equatable {
    case painted, reference, close, geometry, opener, child, show, hide, children
    case placeTerminal(PlacementRequest)

    var rawValue: String {
        switch self {
        case .painted: return "painted"
        case .reference: return "reference"
        case .close: return "close"
        case .geometry: return "geometry"
        case .opener: return "opener"
        case .child: return "child"
        case .show: return "show"
        case .hide: return "hide"
        case .children: return "children"
        case .placeTerminal: return "placeTerminal"
        }
    }
}
private struct PlacementRequest: Codable, Equatable {
    enum State: String, Codable, Equatable { case visible, covered, hidden }
    let dx: Int, dy: Int, columns: Int, rows: Int
    let state: State
}
private final class TestTerminal {
    let target: NSPanel
    let initial: NSRect
    private let pose: URL
    private var cover: (process: Process, input: FileHandle)?

    init(_ target: NSPanel, folder: URL) throws {
        self.target = target
        initial = target.frame
        pose = folder.appendingPathComponent("fixture-terminal-pose.json")
        if FileManager.default.fileExists(atPath: pose.path) {
            try apply(JSONDecoder().decode(PlacementRequest.self, from: Data(contentsOf: pose)))
        } else {
            order(.visible)
        }
    }
    func place(_ request: PlacementRequest) throws {
        try apply(request)
        try JSONEncoder().encode(request).write(to: pose, options: .atomic)
    }
    // [LAW:one-source-of-truth] A visible fixture sits above ordinary apps
    // and below the floating bar, including after a move or a GUI restart.
    // The cover fixture needs both windows back at normal level.
    private func order(_ state: PlacementRequest.State) {
        switch state {
        case .hidden:
            target.orderOut(nil)
            return
        case .visible:
            target.level = NSWindow.Level(rawValue: NSWindow.Level.normal.rawValue + 1)
        case .covered:
            target.level = .normal
        }
        target.orderFrontRegardless()
    }
    private func apply(_ request: PlacementRequest) throws {
        let box = NSRect(x: initial.minX + CGFloat(request.dx), y: initial.maxY + CGFloat(request.dy - request.rows * 16),
                         width: CGFloat(request.columns * 8), height: CGFloat(request.rows * 16))
        target.setFrame(box, display:true)
        try cover?.input.close()
        cover = nil
        order(request.state)
        if request.state == .covered {
            let app = Process()
            app.executableURL = Bundle.main.executableURL!.deletingLastPathComponent().appendingPathComponent("fixture-cover")
            // WindowServer may inset or scale an ordinary window at the screen
            // edge. Use a larger cover, then check its actual compositor bounds.
            app.arguments = [NSStringFromRect(box.insetBy(dx: -48, dy: -48))]
            let lifetime = Pipe()
            app.standardInput = lifetime
            try app.run()
            cover = (app, lifetime.fileHandleForWriting)
        }
        NotificationCenter.default.post(name: FixtureTerminal.placed, object:target)
    }
    func covers(_ panel: NSWindow) -> Bool {
        guard let cover, cover.process.isRunning, panel.level == .normal,
              let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]] else { return false }
        let ids = windows.map { $0[kCGWindowNumber as String] as? Int }
        guard let c = windows.firstIndex(where: {
                  $0[kCGWindowOwnerPID as String] as? pid_t == cover.process.processIdentifier &&
                  $0[kCGWindowLayer as String] as? Int == NSWindow.Level.normal.rawValue
              }), let p = ids.firstIndex(of:panel.windowNumber), let t = ids.firstIndex(of:target.windowNumber),
              let front = windows[c][kCGWindowBounds as String] as? [String: Any],
              let behind = windows[p][kCGWindowBounds as String] as? [String: Any],
              let coverBox = CGRect(dictionaryRepresentation: front as CFDictionary),
              let panelBox = CGRect(dictionaryRepresentation: behind as CFDictionary) else { return false }
        return c < p && p < t && coverBox.contains(panelBox)
    }
}
private struct Probe: Decodable {
    let id: String
    let marker: String
    let operation: Operation
    let script: String

    private enum CodingKeys: String, CodingKey {
        case id, marker, operation, placement, script
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        marker = try values.decode(String.self, forKey: .marker)
        script = try values.decode(String.self, forKey: .script)
        let name = try values.decode(String.self, forKey: .operation)
        let placement = try values.decodeIfPresent(PlacementRequest.self, forKey: .placement)
        switch name {
        case "painted": operation = .painted
        case "reference": operation = .reference
        case "close": operation = .close
        case "geometry": operation = .geometry
        case "opener": operation = .opener
        case "child": operation = .child
        case "show": operation = .show
        case "hide": operation = .hide
        case "children": operation = .children
        case "placeTerminal":
            guard let placement else {
                throw DecodingError.dataCorruptedError(
                    forKey: .placement,
                    in: values,
                    debugDescription: "placeTerminal requires a placement",
                )
            }
            operation = .placeTerminal(placement)
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .operation,
                in: values,
                debugDescription: "unknown direct-panel operation: \(name)",
            )
        }
        if name != "placeTerminal", placement != nil {
            throw DecodingError.dataCorruptedError(
                forKey: .placement,
                in: values,
                debugDescription: "placement is only valid for placeTerminal",
            )
        }
    }
}
private enum CaptureInvocation {
    case window(CGWindowID, displayID: UInt32?)

    // [LAW:parse-dont-validate] A supplied display ID is part of the command, not an optional hint that can be discarded.
    static func parse(_ arguments: [String]) throws -> CaptureInvocation? {
        guard arguments.count > 1 else { return nil }
        switch arguments[1] {
        case "capture":
            guard arguments.count == 3 || arguments.count == 4 else {
                throw LocationFailure("expected capture window ID and optional display ID")
            }
            guard let window = CGWindowID(arguments[2]) else {
                throw LocationFailure("invalid capture window ID: \(arguments[2])")
            }
            let displayID: UInt32?
            if arguments.count == 4 {
                guard let parsed = UInt32(arguments[3]) else {
                    throw LocationFailure("invalid capture display ID: \(arguments[3])")
                }
                displayID = parsed
            } else {
                displayID = nil
            }
            return .window(window, displayID: displayID)
        default:
            return nil
        }
    }
}

// Signal the start of the interval from the panel event loop itself. The
// test can ask the daemon for a changed frame while that loop is blocked.
private final class PaintSignal: NSObject, WKScriptMessageHandler {
    let file: URL
    init(folder: URL) { file = folder.appendingPathComponent("paint-started") }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        do { try Data().write(to: file, options: .atomic) }
        catch { fputs("Paint signal: " + error.localizedDescription + "\n", stderr); exit(EXIT_FAILURE) }
    }
}

private final class Driver {
    let folder: URL
    let opener: WKWebView
    let attachedPanels: () -> [(session: String, web: WKWebView)]
    var busy = false
    private var painted: CGImage?
    private var responseID: String?
    let terminal: TestTerminal?
    let lose: (WKWebView) -> Void
    let display: (String, Bool, @escaping (Bool) -> Void) -> Void
    init(_ folder: URL, opener: WKWebView,
         attachedPanels: @escaping () -> [(session: String, web: WKWebView)],
         display: @escaping (String, Bool, @escaping (Bool) -> Void) -> Void,
         terminal: TestTerminal?, lose: @escaping (WKWebView) -> Void) {
        self.folder = folder
        self.opener = opener
        self.attachedPanels = attachedPanels
        self.terminal = terminal
        self.lose = lose
        self.display = display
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
            if case let .placeTerminal(placement) = probe.operation {
                guard let terminal else { throw LocationFailure("Missing test terminal") }
                try terminal.place(placement)
                finish(["value": true])
                return
            }
            if probe.operation == .children {
                finish(["value": attachedPanels().map { $0.session }.sorted()])
                return
            }
            if probe.operation == .show || probe.operation == .hide {
                display(probe.marker, probe.operation == .show) { found in
                    self.finish(found ? ["value": true] : ["missing": true])
                }
                return
            }
            if probe.operation == .opener {
                inspectOpener(probe)
                return
            }
            if probe.operation == .child {
                inspectChild(probe)
                return
            }
            inspect(probe)
        } catch { finish(["error": error.localizedDescription]) }
    }

    private func inspect(_ probe: Probe) {
        // [LAW:one-source-of-truth] RendererPeer owns the attached child views; inspect that authoritative collection directly.
        guard let view = attachedPanel(for: probe.marker) else {
            finish(["missing": true]); return
        }
        if probe.operation == .painted || probe.operation == .reference {
            let picture = probe.operation
                view.takeSnapshot(with:nil) { image,error in
                    guard let data=image?.tiffRepresentation, let bitmap=NSBitmapImageRep(data:data),
                          let png=bitmap.representation(using:.png,properties:[:]) else {
                        self.finish(["error": error?.localizedDescription ?? "Missing pixels in WebKit snapshot"]); return
                    }
                    do {
                        try png.write(to:self.folder.appendingPathComponent(picture.rawValue+".png"),options:.atomic)
                        guard let cg = bitmap.cgImage else { throw LocationFailure("Missing pixel buffer") }
                        if picture == .painted { self.painted = cg; self.finish(["value":true]) }
                        else if let painted = self.painted {
                            self.finish(["value": try Self.pixelError(painted,cg)])
                        } else { throw LocationFailure("Missing painted reference") }
                    } catch { self.finish(["error":error.localizedDescription]) }
                }
            return
        }
        if probe.operation == .geometry, let window = view.window {
                let session = CGSessionCopyCurrentDictionary() as? [String:Any]
                let screenLockStatus = SessionLockState.parse(session: session)
                let screenNumber = window.screen?.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? UInt32 ?? 0
                let windowOrder = (CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements], kCGNullWindowID) as? [[String:Any]] ?? [])
                    .compactMap { $0[kCGWindowNumber as String] as? Int }
                let panelIndex = windowOrder.firstIndex(of: window.windowNumber)
                let terminalIndex = self.terminal.flatMap { windowOrder.firstIndex(of: $0.target.windowNumber) }
                self.finish(["value": ["number": window.windowNumber, "visible": window.isVisible,
                                        "acceptsInput": !window.ignoresMouseEvents,
                                        "x": window.frame.minX, "y": window.frame.minY,
                                        "frame": NSStringFromRect(window.frame),
                                        "level": window.level.rawValue,
                                        "occlusionState": window.occlusionState.rawValue,
                                        "panelIndex": panelIndex as Any? ?? NSNull(),
                                        "terminalIndex": terminalIndex as Any? ?? NSNull(),
                                        "aboveTerminal": panelIndex != nil && terminalIndex != nil && panelIndex! < terminalIndex!,
                                        "terminalLeft": self.terminal?.target.frame.minX ?? 0,
                                        "terminalTop": self.terminal?.target.frame.maxY ?? 0,
                                        "covered": self.terminal?.covers(window) ?? false,
                                        "screenLockStatus": screenLockStatus.rawValue,
                                        "screenNumber": screenNumber,
                                        "width": window.frame.width, "height": window.frame.height]])
            return
        }
        if probe.operation == .close { lose(view); finish(["value": true]); return }
        finish(["error": "JavaScript probes must run through the responsive opener"])
    }
    private func inspectOpener(_ probe: Probe) {
        // [LAW:effects-at-boundaries] Run JavaScript diagnostics through RendererPeer's opener, which remains responsive while its child is hidden.
        let view = opener
        view.callAsyncJavaScript(probe.script, arguments: ["marker": probe.marker], in: nil, in: .page) { result in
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
    private func inspectChild(_ probe: Probe) {
        // [LAW:effects-at-boundaries] React layout work belongs to the attached child's document, so evaluate it in that owned WebView.
        guard let view = attachedPanel(for: probe.marker) else { finish(["missing": true]); return }
        view.callAsyncJavaScript(probe.script, arguments: [:], in: nil, in: .page) { result in
            switch result {
            case let .success(value): self.finish(["value": value])
            case let .failure(error):
                self.finish(["error": (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription])
            }
        }
    }
    // [LAW:one-source-of-truth] A session marker selects its owned child; single-panel fixtures may use a non-session label.
    private func attachedPanel(for marker: String) -> WKWebView? {
        let children = attachedPanels()
        if let matching = children.first(where: { $0.session == marker }) { return matching.web }
        return children.count == 1 ? children.first?.web : nil
    }
    private static func pixelError(_ first: CGImage, _ second: CGImage) throws -> Double {
        guard first.width == second.width, first.height == second.height else {
            throw LocationFailure("Snapshot dimensions differ")
        }
        func bytes(_ image: CGImage) throws -> [UInt8] {
            let count = image.width * image.height * 4
            var pixels = [UInt8](repeating:0,count:count)
            try pixels.withUnsafeMutableBytes { storage in
                guard let context = CGContext(data:storage.baseAddress, width:image.width, height:image.height,
                    bitsPerComponent:8, bytesPerRow:4*image.width, space:CGColorSpace(name:CGColorSpace.sRGB)!,
                    bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue) else {
                    throw LocationFailure("Could not compare WebKit snapshots")
                }
                context.draw(image,in:CGRect(x:0,y:0,width:image.width,height:image.height))
            }
            return pixels
        }
        let a = try bytes(first), b = try bytes(second)
        var error = 0
        for i in a.indices where i % 4 != 3 { error += abs(Int(a[i])-Int(b[i])) }
        return Double(error) / Double(first.width * first.height * 3 * 255)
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
do {
    if let capture = try CaptureInvocation.parse(args) {
        switch capture {
        case let .window(id, displayID): observeWindow(id, sampleColors: true, displayID: displayID)
        }
        exit(EXIT_SUCCESS)
    }
} catch {
    fputs("direct panel fixture: \(error.localizedDescription)\n", stderr)
    exit(EXIT_FAILURE)
}
guard args.count == 5, args[1] == "renderer" else { exit(EX_USAGE) }
let page = URL(fileURLWithPath: args[2])
let visibleTerminal = FileManager.default.fileExists(atPath: page.deletingLastPathComponent().appendingPathComponent("fixture-terminal").path)
if visibleTerminal { TestDisplay.requireOptIn() }
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
do {
    let peer: RendererPeer
    var terminal: TestTerminal?
    if visibleTerminal {
        guard let screen = NSScreen.screens.first else { throw LocationFailure("no test display") }
        let target = NSPanel(contentRect: NSRect(x: screen.frame.minX+8, y:screen.frame.maxY-620, width:1168, height:576),
                             styleMask:[.borderless,.nonactivatingPanel],backing:.buffered,defer:false)
        // The terminal supplies geometry only. Leave the desktop beneath
        // the actual statusline visible and usable during the measurements.
        target.backgroundColor = .clear
        target.isOpaque = false
        target.ignoresMouseEvents = true
        target.hidesOnDeactivate = false
        terminal = try TestTerminal(target, folder: page.deletingLastPathComponent())
        peer = try RendererPeer(page: page, path:args[3], generation:args[4]) { _,_,report in
            FixtureTerminal(target,report)
        }
    } else {
        // [LAW:effects-at-boundaries] A DOM-only test has no terminal. It
        // must never discover a window from the process running the suite.
        peer = try RendererPeer(page: page, path: args[3], generation: args[4]) { _,_,_ in
            throw LocationFailure("The DOM fixture has no terminal window")
        }
    }
    peer.directPanelTestOpener.configuration.userContentController.add(
        PaintSignal(folder: page.deletingLastPathComponent()), name: "paintStarted")
    let driver = Driver(page.deletingLastPathComponent(), opener: peer.directPanelTestOpener,
                        attachedPanels: { peer.directPanelTestChildren },
                        display:peer.directPanelTestDisplay,
                        terminal:terminal, lose: peer.webViewWebContentProcessDidTerminate)
    let timer = Timer.scheduledTimer(withTimeInterval: 0.025, repeats: true) { _ in driver.poll() }
    withExtendedLifetime((peer,driver,timer,terminal)) { app.run() }
} catch { fputs("direct panel fixture: " + error.localizedDescription + "\n", stderr); exit(1) }
