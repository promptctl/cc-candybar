import AppKit
import CoreMedia
import CoreVideo
import Foundation
import ScreenCaptureKit

// Measure the real panel from another process. The capture queue owns the
// previous image. Only timestamps and counts leave it.
final class Meter: NSObject, SCStreamOutput, SCStreamDelegate {
    private var previous = [UInt32]()
    private var start: Double?
    private var elapsed = 0.0
    private var samples = 0
    private var changes = 0

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        fputs("Capture stopped: \(error)\n", stderr)
        exit(1)
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer,
                of type: SCStreamOutputType) {
        guard type == .screen, sample.isValid,
              let frames = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]],
              let status = frames.first?[.status] as? Int,
              status == SCFrameStatus.complete.rawValue,
              let image = sample.imageBuffer,
              CVPixelBufferLockBaseAddress(image, .readOnly) == kCVReturnSuccess else { return }
        defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }

        let width = CVPixelBufferGetWidth(image)
        let height = CVPixelBufferGetHeight(image)
        let stride = CVPixelBufferGetBytesPerRow(image) / MemoryLayout<UInt32>.stride
        let pixels = CVPixelBufferGetBaseAddress(image)!.assumingMemoryBound(to: UInt32.self)
        if previous.count != width * height {
            previous = [UInt32](repeating: 0, count: width * height)
        }
        var changed = 0
        var active = 0
        for y in 0..<height {
            for x in 0..<width {
                let pixel = pixels[y * stride + x]
                let i = y * width + x
                if (pixel ^ previous[i]) & 0x00ff_ffff != 0 { changed += 1 }
                if pixel & 0xff00_0000 != 0 { active += 1 }
                previous[i] = pixel
            }
        }
        let time = sample.presentationTimeStamp.seconds
        if start == nil { start = time }
        elapsed = time - start!
        if samples == 0 { changed = 0 }
        if changed > 0 { changes += 1 }
        samples += 1
        print(String(format: "%.6f %.6f %d %d", elapsed, time, changed, active))
        fflush(stdout)
    }

    func finish() {
        guard samples > 1, elapsed > 0 else {
            fputs("Too few complete window samples to measure\n", stderr)
            exit(1)
        }
        print(String(format: "# %.2f samples/s %.2f changes/s over %.3f seconds",
                     Double(samples - 1) / elapsed, Double(changes) / elapsed, elapsed))
    }
}

@main struct Observe {
    static func main() async throws {
        guard CommandLine.arguments.count == 2,
              let seconds = UInt32(CommandLine.arguments[1]), seconds > 0 else {
            fputs("usage: observe <seconds>\n", stderr)
            exit(2)
        }
        _ = NSApplication.shared
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        let bars = content.windows.filter {
            $0.owningApplication?.applicationName == "cc-candybar-window" && !$0.frame.isEmpty
        }
        guard bars.count == 1, let bar = bars.first else {
            fputs("Expected one visible Candybar window, found \(bars.count)\n", stderr)
            exit(2)
        }
        let filter = SCContentFilter(desktopIndependentWindow: bar)
        let scale = CGFloat(filter.pointPixelScale)
        let config = SCStreamConfiguration()
        config.width = Int(bar.frame.width * scale)
        // Reserve capture pixels for a menu opening. The panel stays at its
        // native scale and size, including when it shrinks again.
        config.height = Int(3 * bar.frame.height * scale)
        config.scalesToFit = false
        config.showsCursor = false
        config.minimumFrameInterval = CMTime(value: 1, timescale: 240)
        config.pixelFormat = kCVPixelFormatType_32BGRA
        let meter = Meter()
        let queue = DispatchQueue(label: "candybar.measure")
        let stream = SCStream(filter: filter, configuration: config, delegate: meter)
        try stream.addStreamOutput(meter, type: .screen, sampleHandlerQueue: queue)
        try await stream.startCapture()
        fputs("Measuring Candybar window \(bar.windowID) for \(seconds) seconds\n", stderr)
        try await Task.sleep(nanoseconds: UInt64(seconds) * 1_000_000_000)
        try await stream.stopCapture()
        queue.sync { meter.finish() }
    }
}
