import AppKit
import ScreenCaptureKit
import CoreMedia
import QuartzCore

@available(macOS 14.0, *)
final class MarkerCapture: NSObject, SCStreamOutput, SCStreamDelegate {
    private let sampleColors: Bool
    init(sampleColors: Bool) { self.sampleColors = sampleColors }
    private var stream: SCStream?
    private var displayLink: CADisplayLink?
    private var refreshes = [Double]()
    @objc private func refreshed(_ link: CADisplayLink) {
        refreshes.append(link.timestamp * 1000)
        if refreshes.count >= 24 {
            writeMessage(["kind": "displayLink", "ms": refreshes])
            refreshes.removeAll(keepingCapacity: true)
        }
    }
    private static let timebase: mach_timebase_info_data_t = {
        var info = mach_timebase_info_data_t()
        mach_timebase_info(&info)
        return info
    }()

    static func milliseconds(_ ticks: UInt64) -> Double {
        Double(ticks) * Double(timebase.numer) / Double(timebase.denom) / 1_000_000
    }

    @MainActor func start(window: CGWindowID, screen: NSScreen) async throws {
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        let displayID = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? UInt32
        guard let display = content.displays.first(where: { $0.displayID == displayID }),
              let bar = content.windows.first(where: { $0.windowID == window }) else {
            throw LocationFailure("the benchmark window is absent from the visible display")
        }
        // [LAW:effects-at-boundaries] Capture only the bar on its display and
        // retain only numeric markers, never pixels from other applications.
        let filter = SCContentFilter(display: display, including: [bar])
        let config = SCStreamConfiguration()
        config.sourceRect = CGRect(x: bar.frame.minX - display.frame.minX, y: bar.frame.minY - display.frame.minY,
                                   width: 84, height: 4)
        config.width = 84
        config.height = 4
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(screen.maximumFramesPerSecond))
        config.showsCursor = false
        let capture = SCStream(filter: filter, configuration: config, delegate: self)
        try capture.addStreamOutput(self, type: .screen, sampleHandlerQueue: DispatchQueue(label: "benchmark.marker"))
        stream = capture
        let link = screen.displayLink(target: self, selector: #selector(refreshed(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: Float(1), maximum: Float(screen.maximumFramesPerSecond),
                                        preferred: Float(screen.maximumFramesPerSecond))
        displayLink = link
        link.add(to: .main, forMode: .common)
        writeMessage(["kind": "captureStarted", "pid": ProcessInfo.processInfo.processIdentifier])
        try await capture.startCapture()
    }

    func finish() {
        displayLink?.invalidate()
        if !refreshes.isEmpty { writeMessage(["kind": "displayLink", "ms": refreshes]) }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        fputs("display capture ended: \(error.localizedDescription)\n", stderr)
        exit(EXIT_FAILURE)
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first,
              let status = info[.status] as? Int else { return }
        var event: [String: Any] = ["kind": "compositor", "status": status]
        if let ticks = info[.displayTime] as? UInt64 { event["ms"] = Self.milliseconds(ticks) }
        if status == SCFrameStatus.complete.rawValue, let pixels = sample.imageBuffer,
           CVPixelBufferGetWidth(pixels) == 84, CVPixelBufferGetHeight(pixels) == 4,
           CVPixelBufferGetPixelFormatType(pixels) == kCVPixelFormatType_32BGRA {
            CVPixelBufferLockBaseAddress(pixels, .readOnly)
            defer { CVPixelBufferUnlockBaseAddress(pixels, .readOnly) }
            if let base = CVPixelBufferGetBaseAddress(pixels) {
                let line = (base + 2 * CVPixelBufferGetBytesPerRow(pixels)).assumingMemoryBound(to: UInt8.self)
                if sampleColors {
                    // Sum a rolling hash of the visible strip's BGRA samples.
                    // This reports changes in the real window without a DOM marker.
                    var hash: UInt32 = 2166136261
                    for i in 0..<(84 * 4) { hash = (hash ^ UInt32(line[i])) &* 16777619 }
                    event["colorHash"] = hash
                }
                var code = 0
                for bit in 0..<28 { code = (code << 1) | (line[(3 * bit + 1) * 4] > 127 ? 1 : 0) }
                if code >> 24 == 0b1010 { event["revision"] = code & 0xffffff }
            }
        }
        writeMessage(event)
    }
}

func observeWindow(_ id: CGWindowID, sampleColors: Bool = false) {
    guard #available(macOS 14.0, *) else {
        writeMessage(["kind":"captureUnavailable","reason":"Display-link capture requires macOS 14"])
        return
    }
    let capture = MarkerCapture(sampleColors: sampleColors)
    DispatchQueue.global().async {
        _ = FileHandle.standardInput.readDataToEndOfFile()
        CFRunLoopPerformBlock(CFRunLoopGetMain(), CFRunLoopMode.commonModes.rawValue) {
            capture.finish()
            _exit(EXIT_SUCCESS)
        }
        CFRunLoopWakeUp(CFRunLoopGetMain())
    }
    Task { @MainActor in
        do {
            guard let screen = NSScreen.screens.first else { throw LocationFailure("no visible display") }
            try await capture.start(window: id, screen: screen)
        } catch {
            writeMessage(["kind": "captureUnavailable", "reason": error.localizedDescription])
        }
    }
    withExtendedLifetime(capture) { RunLoop.main.run() }
}
