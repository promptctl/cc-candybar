// Test-only observer for the packaged renderer. The daemon starts this private
// helper with its ordinary renderer arguments and owns the relay and windows.
import AppKit
import WebKit

private enum Operation: String, Decodable { case painted, reference, close, geometry, processes, placeTerminal }
private struct PlacementRequest: Codable {
    enum State: String, Codable { case visible, covered, hidden }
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
        }
    }
    func place(_ request: PlacementRequest) throws {
        try apply(request)
        try JSONEncoder().encode(request).write(to: pose, options: .atomic)
    }
    private func apply(_ request: PlacementRequest) throws {
        let box = NSRect(x: initial.minX + CGFloat(request.dx), y: initial.maxY + CGFloat(request.dy - request.rows * 16),
                         width: CGFloat(request.columns * 8), height: CGFloat(request.rows * 16))
        target.setFrame(box, display:true)
        try cover?.input.close()
        cover = nil
        if request.state == .hidden { target.orderOut(nil) }
        else { target.orderFrontRegardless() }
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
    let placement: PlacementRequest?
    let marker: String
    let operation: Operation?
    let script: String
}
private final class Driver {
    let folder: URL
    var busy = false
    private var painted: CGImage?
    let terminal: TestTerminal?
    let lose: (WKWebView) -> Void
    init(_ folder: URL, terminal: TestTerminal?, lose: @escaping (WKWebView) -> Void) { self.folder = folder; self.terminal = terminal; self.lose = lose }

    func poll() {
        let request = folder.appendingPathComponent("probe.json")
        guard !busy, let bytes = try? Data(contentsOf: request) else { return }
        busy = true
        do {
            let probe = try JSONDecoder().decode(Probe.self, from: bytes)
            try FileManager.default.removeItem(at: request)
            if probe.operation == .placeTerminal {
                guard let terminal, let request = probe.placement else { throw LocationFailure("Missing test terminal or placement") }
                try terminal.place(request)
                finish(["value": true])
                return
            }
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
            if let picture = probe.operation, picture == .painted || picture == .reference {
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
            if probe.operation == .processes {
                // These diagnostics belong to the test helper. Inspect this view's
                // actual backing services; an unavailable selector yields no PID.
                var pids = [String: Int]()
                for (name, getter) in [("content", "_webProcessIdentifier"),
                                       ("gpu", "_gpuProcessIdentifier"),
                                       ("network", "_networkProcessIdentifier")] {
                    if view.responds(to: NSSelectorFromString(getter)),
                       let pid = view.value(forKey: getter) as? NSNumber, pid.intValue > 0 {
                        pids[name] = pid.intValue
                    }
                }
                self.finish(["value": pids])
                return
            }
            if probe.operation == .geometry, let window = view.window {
                self.finish(["value": ["number": window.windowNumber, "visible": window.isVisible,
                                        "x": window.frame.minX, "y": window.frame.minY,
                                        "terminalLeft": self.terminal?.target.frame.minX ?? 0,
                                        "terminalTop": self.terminal?.target.frame.maxY ?? 0,
                                        "covered": self.terminal?.covers(window) ?? false,
                                        "screenLocked": (CGSessionCopyCurrentDictionary() as? [String:Any])?["CGSSessionScreenIsLocked"] as? Bool ?? false,
                                        "width": window.frame.width, "height": window.frame.height]])
                return
            }
            if probe.operation == .close { self.lose(view); self.finish(["value": true]); return }
            view.callAsyncJavaScript(probe.script, arguments: [:], in: nil, in: .page) { result in
                switch result {
                case let .success(value): self.finish(["value": value])
                case let .failure(error):
                    self.finish(["error": (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription])
                }
            }
        }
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
            let bytes = try JSONSerialization.data(withJSONObject: payload)
            try bytes.write(to: folder.appendingPathComponent("reply.json"), options: .atomic)
        } catch { fputs("direct panel fixture: " + error.localizedDescription + "\n", stderr); exit(1) }
        busy = false
    }
}
let args = CommandLine.arguments
if args.count == 3, args[1] == "capture", let id = CGWindowID(args[2]) {
    observeWindow(id, sampleColors:true)
    exit(EXIT_SUCCESS)
}
guard args.count == 5, args[1] == "renderer" else { exit(EX_USAGE) }
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let page = URL(fileURLWithPath: args[2])
do {
    let peer: RendererPeer
    var terminal: TestTerminal?
    if FileManager.default.fileExists(atPath: page.deletingLastPathComponent().appendingPathComponent("fixture-terminal").path) {
        guard let screen = NSScreen.screens.first else { throw LocationFailure("no test display") }
        let target = NSPanel(contentRect: NSRect(x: screen.frame.minX+8, y:screen.frame.maxY-620, width:1168, height:576),
                             styleMask:[.borderless,.nonactivatingPanel],backing:.buffered,defer:false)
        target.hidesOnDeactivate = false
        target.orderFrontRegardless()
        terminal = try TestTerminal(target, folder: page.deletingLastPathComponent())
        peer = try RendererPeer(page: page, path:args[3], generation:args[4]) { _,_,report in
            FixtureTerminal(target,report)
        }
    } else {
        peer = try RendererPeer(page: page, path: args[3], generation: args[4])
    }
    let driver = Driver(page.deletingLastPathComponent(), terminal:terminal, lose: peer.webViewWebContentProcessDidTerminate)
    let timer = Timer.scheduledTimer(withTimeInterval: 0.025, repeats: true) { _ in driver.poll() }
    withExtendedLifetime((peer,driver,timer,terminal)) { app.run() }
} catch { fputs("direct panel fixture: " + error.localizedDescription + "\n", stderr); exit(1) }
