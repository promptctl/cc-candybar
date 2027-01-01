import AppKit
import CoreMedia
import CoreVideo
import ScreenCaptureKit
import WebKit

// [LAW:effects-at-boundaries] WindowServer timestamps and pixels are read in a
// separate process from the application being measured.
private let outputLock = NSLock()
private func emit(_ value: [String: Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject: value) else { die("invalid event") }
    data.append(10)
    // The display link and ScreenCaptureKit run on independent queues.
    outputLock.lock()
    defer { outputLock.unlock() }
    FileHandle.standardOutput.write(data)
}
private func milliseconds(_ ticks: UInt64 = mach_absolute_time()) -> Double {
    var info = mach_timebase_info_data_t()
    mach_timebase_info(&info)
    return Double(ticks) * Double(info.numer) / Double(info.denom) / 1e6
}
private func die(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

// [LAW:single-enforcer] The locator exists before the first board picture.
// Checking all three horizontal pixels per bit and its inverse second row
// pins the exact marker origin and distinguishes it from window chrome/ink.
private func boardCode(_ read: (_ x: Int, _ y: Int) -> UInt8) -> Int? {
    var n = 0
    for i in 0..<28 {
        let base = 3 * i
        let on = read(base + 1, 1) > 127
        for dx in 0..<3 {
            let x = base + dx
            guard on == (read(x, 0) > 127), on == (read(x, 1) > 127),
                  on != (read(x, 2) > 127), on != (read(x, 3) > 127) else { return nil }
        }
        n = (n << 1) | (on ? 1 : 0)
    }
    return n >> 24 == 0xa ? n & 0xffffff : nil
}

@available(macOS 14.0, *)
private final class Capture: NSObject, SCStreamOutput, SCStreamDelegate {
    private var stream: SCStream?
    private var link: CADisplayLink?
    private var marker: (Int, Int)?
    private var slots: [Double] = []
    @MainActor @objc private func refresh(_ display: CADisplayLink) {
        slots.append(display.timestamp * 1000)
        if slots.count >= 24 {
            emit(["kind": "slots", "ms": slots])
            slots.removeAll(keepingCapacity: true)
        }
    }
    @MainActor func start(_ id: CGWindowID, displayID: CGDirectDisplayID) async throws {
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        guard let window = content.windows.first(where: { $0.windowID == id }),
              let display = content.displays.first(where: { $0.displayID == displayID && $0.frame.contains(window.frame) }),
              let screen = NSScreen.screens.first(where: {
                  ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? UInt32) == display.displayID
              }) else { die("window must be fully visible on one display") }
        let config = SCStreamConfiguration()
        config.sourceRect = CGRect(x: window.frame.minX - display.frame.minX,
            y: window.frame.minY - display.frame.minY, width: window.frame.width, height: window.frame.height)
        config.width = Int(window.frame.width)
        config.height = Int(window.frame.height)
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(screen.maximumFramesPerSecond))
        config.queueDepth = 8
        config.showsCursor = false
        let filter = SCContentFilter(display: display, including: [window])
        let capture = SCStream(filter: filter, configuration: config, delegate: self)
        let samples = DispatchQueue(label: "signal.capture")
        try capture.addStreamOutput(self, type: .screen, sampleHandlerQueue: samples)
        stream = capture
        let displayLink = screen.displayLink(target: self, selector: #selector(refresh(_:)))
        displayLink.preferredFrameRateRange = CAFrameRateRange(minimum: 1, maximum: Float(screen.maximumFramesPerSecond),
            preferred: Float(screen.maximumFramesPerSecond))
        link = displayLink
        try await capture.startCapture()
        displayLink.add(to: .main, forMode: .common)
        let mode = CGDisplayCopyDisplayMode(display.displayID)
        emit(["kind": "captureStarted", "ms": milliseconds(), "display": display.displayID,
            "refreshHz": mode?.refreshRate ?? 0, "maximumHz": screen.maximumFramesPerSecond,
            "scale": screen.backingScaleFactor, "builtIn": CGDisplayIsBuiltin(display.displayID) != 0, "window": id])
        await Task.detached { while readLine() != nil {} }.value
        try await capture.stopCapture()
        samples.sync {}
        displayLink.invalidate()
        if !slots.isEmpty { emit(["kind": "slots", "ms": slots]) }
        emit(["kind": "captureStopped", "ms": milliseconds()])
        exit(0)
    }
    func stream(_ stream: SCStream, didStopWithError error: Error) { die(error.localizedDescription) }
    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first,
              let status = info[.status] as? Int,
              let ticks = info[.displayTime] as? UInt64 else {
            emit(["kind": "captureStatus", "ms": milliseconds(), "status": "missing display stamp"])
            return
        }
        let ms = milliseconds(ticks)
        if status == SCFrameStatus.idle.rawValue {
            emit(["kind": "captureStatus", "ms": ms, "status": "idle"])
            return
        }
        guard status == SCFrameStatus.complete.rawValue, let image = sample.imageBuffer,
              CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_32BGRA else {
            emit(["kind": "captureStatus", "ms": ms, "status": status]); return
        }
        CVPixelBufferLockBaseAddress(image, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(image) else {
            emit(["kind": "captureStatus", "ms": ms, "status": "missing pixels"])
            return
        }
        let bytes = base.assumingMemoryBound(to: UInt8.self)
        let stride = CVPixelBufferGetBytesPerRow(image)
        let width = CVPixelBufferGetWidth(image), height = CVPixelBufferGetHeight(image)
        func code(_ x: Int, _ y: Int) -> Int? {
            guard x >= 0 && y >= 0 && x + 1104 <= width && y + 320 <= height else { return nil }
            return boardCode { dx, dy in bytes[(y + dy) * stride + (x + dx) * 4] }
        }
        if let (x, y) = marker, code(x, y) == nil { marker = nil }
        if marker == nil {
            for y in 0..<min(180, height) {
                for x in 0..<min(60, width) where code(x, y) != nil { marker = (x, y); break }
                if marker != nil { break }
            }
            if let (x, y) = marker { emit(["kind": "marker", "ms": ms, "x": x, "y": y]) }
        }
        guard let (x, y) = marker, let scene = code(x, y) else {
            emit(["kind": "captureStatus", "ms": ms, "status": "unreadable marker"])
            return
        }
        guard scene != 0 else {
            emit(["kind": "locator", "ms": ms, "x": x, "y": y])
            return
        }
        // Hash only the board artwork. The marker, browser chrome, cursor and
        // unrelated pixels cannot create a fresh artwork sample.
        var hash: UInt64 = 14695981039346656037
        for yy in (y + 8)..<(y + 320) {
            for xx in x..<(x + 1104) {
                hash = (hash ^ UInt64(bytes[yy * stride + xx * 4])) &* 1099511628211
            }
        }
        emit(["kind": "present", "ms": ms, "status": "complete", "scene": String(scene), "pixels": String(hash)])
    }
}

private final class Host: NSObject, NSApplicationDelegate {
    let url: URL
    let displayID: CGDirectDisplayID
    var window: NSWindow?
    init(_ url: URL, _ displayID: CGDirectDisplayID) { self.url = url; self.displayID = displayID }
    func applicationDidFinishLaunching(_ notification: Notification) {
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 1210, height: 600))
        let window = NSWindow(contentRect: web.frame, styleMask: [.titled, .closable, .resizable],
            backing: .buffered, defer: false)
        window.title = "Signal Foundry Measure"
        window.animationBehavior = .none
        window.contentView = web
        guard let screen = NSScreen.screens.first(where: {
            ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? UInt32) == displayID
        }) else { die("selected display unavailable") }
        window.setFrameOrigin(CGPoint(x: screen.frame.minX + 40, y: screen.frame.maxY - window.frame.height - 60))
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(web)
        NSApp.activate(ignoringOtherApps: true)
        self.window = window
        web.load(URLRequest(url: url))
        Task { @MainActor in
            await Task.detached { while readLine() != nil {} }.value
            window.close()
        }
    }
    func applicationWillTerminate(_ notification: Notification) {
        emit(["kind": "windowClosed", "ms": milliseconds()])
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

private func input(_ pid: pid_t, _ window: CGWindowID) {
    NSRunningApplication(processIdentifier: pid)?.activate(options: [.activateAllWindows])
    while let line = readLine() {
        guard let data = line.data(using: .utf8),
              let command = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let kind = command["kind"] as? String, let id = command["id"] as? Int
        else { die("invalid command") }
        if kind == "clock" {
            emit(["kind": "clockReply", "ms": milliseconds(), "id": id])
            continue
        }
        guard let x = command["x"] as? Double, let y = command["y"] as? Double else { die("missing input point") }
        let point = CGPoint(x: x, y: y)
        let event: CGEvent?
        switch kind {
        case "press": event = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left)
        case "up": event = CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left)
        case "move": event = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left)
        case "wheel": event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1,
            wheel1: (command["delta"] as? Int32) ?? 20, wheel2: 0, wheel3: 0)
        case "key": event = CGEvent(keyboardEventSource: nil, virtualKey: 36, keyDown: true)
        case "keyUp": event = CGEvent(keyboardEventSource: nil, virtualKey: 36, keyDown: false)
        default: event = nil
        }
        guard let event else { die("cannot create input") }
        if kind == "press" || kind == "up" || kind == "move" || kind == "wheel" {
            event.location = point
            if kind == "press" || kind == "up" {
                event.setIntegerValueField(.mouseEventClickState, value: 1)
            }
            event.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(window))
            event.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(window))
            // [LAW:effects-at-boundaries] Deliver only while the measured
            // window is the frontmost window at the scripted point.
            let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                kCGNullWindowID) as? [[String: Any]] ?? []
            let front = windows.first { item in
                guard (item[kCGWindowLayer as String] as? Int) == 0,
                      let bounds = item[kCGWindowBounds as String] as? [String: Any],
                      let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary) else { return false }
                return rect.contains(point)
            }
            guard (front?[kCGWindowNumber as String] as? UInt32) == window else {
                emit(["kind": "inputBlocked", "ms": milliseconds(), "inputKind": kind, "id": id]); continue
            }
        }
        // Stamp after resolving the target. Event construction happens before
        // that lookup, and can otherwise predate the measured OS delivery.
        let at = milliseconds()
        event.timestamp = CGEventTimestamp(at * 1e6)
        if kind == "key" || kind == "keyUp" {
            event.postToPid(pid)
        } else {
            event.post(tap: .cgSessionEventTap)
        }
        emit(["kind": "osInput", "ms": at, "inputKind": kind, "id": id])
    }
}

guard #available(macOS 14.0, *) else { die("macOS 14 or newer required") }
let args = CommandLine.arguments
guard args.count >= 2 else { die("expected list, now, native URL, capture WINDOW, or input PID") }
switch args[1] {
case "now": emit(["ms": milliseconds()])
case "screens":
    for screen in NSScreen.screens {
        guard let id = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? UInt32 else { continue }
        let bounds = CGDisplayBounds(id)
        emit(["id": id, "x": bounds.minX, "y": bounds.minY, "width": bounds.width, "height": bounds.height,
            "scale": screen.backingScaleFactor, "builtIn": CGDisplayIsBuiltin(id) != 0,
            "maximumHz": screen.maximumFramesPerSecond, "refreshHz": CGDisplayCopyDisplayMode(id)?.refreshRate ?? 0])
    }
case "list":
    Task { @MainActor in
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
            for window in content.windows {
                if window.title?.contains("Signal Foundry Measure") == true {
                    emit(["id": window.windowID, "pid": window.owningApplication?.processID ?? 0,
                        "title": window.title ?? "", "x": window.frame.minX, "y": window.frame.minY,
                        "width": window.frame.width, "height": window.frame.height])
                }
            }
            exit(0)
        } catch { die(error.localizedDescription) }
    }
    RunLoop.main.run()
case "capture":
    guard args.count == 4, let id = UInt32(args[2]), let screen = UInt32(args[3]) else { die("invalid window or display") }
    let capture = Capture()
    Task { @MainActor in
        do { try await capture.start(id, displayID: screen) } catch { die(error.localizedDescription) }
    }
    RunLoop.main.run()
case "native":
    guard args.count == 4, let url = URL(string: args[2]), let screen = UInt32(args[3]) else { die("invalid URL or display") }
    let app = NSApplication.shared
    let host = Host(url, screen)
    app.setActivationPolicy(.regular)
    app.delegate = host
    withExtendedLifetime(host) { app.run() }
case "input":
    guard args.count == 4, let pid = Int32(args[2]), let window = UInt32(args[3]) else { die("invalid input target") }
    input(pid, window)
default: die("unknown command")
}
