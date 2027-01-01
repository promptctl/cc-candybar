import AppKit
import Metal
import WebKit

// The source raster is measured in physical pixels. Its HTML box is in
// CSS points relative to the top left of the document's viewport.
struct CanvasFrame {
    let width: Int
    let height: Int
    let rect: CGRect
    let pixels: Data

    init?(_ request: URLRequest, token: String) {
        guard request.httpMethod == "POST", let url = request.url else { return nil }
        let path = url.pathComponents
        guard url.host == "panel", path.count == 8, path[1] == token,
              let w = Int(path[2]), let h = Int(path[3]),
              (1...16384).contains(w), (1...16384).contains(h),
              let bytes = request.httpBody, bytes.count == w * h * 4,
              let x = Double(path[4]), let y = Double(path[5]),
              let width = Double(path[6]), let height = Double(path[7]),
              x.isFinite, y.isFinite, width.isFinite, height.isFinite, width > 0, height > 0 else { return nil }
        self.width = w
        self.height = h
        pixels = bytes
        rect = CGRect(x: x, y: y, width: width, height: height)
    }

    func placement(in bounds: CGRect, flipped: Bool) -> CGRect {
        CGRect(x: bounds.minX + rect.minX,
               y: flipped ? bounds.minY + rect.minY : bounds.maxY - rect.maxY,
               width: rect.width, height: rect.height)
    }
}

// WKScriptMessage doesn't carry binary bodies. A local scheme makes
// fetch(Uint8Array) a single transfer from the related WebKit document.
final class CanvasUploads: NSObject, WKURLSchemeHandler {
    static let scheme = "candybar-frame"
    var destination: (WKWebView) -> MetalCanvas? = { _ in nil }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let request = task.request
        guard let url = request.url else { task.didFailWithError(URLError(.badURL)); return }
        let accepted: Bool
        if let canvas = destination(webView), let frame = CanvasFrame(request, token: canvas.token) {
            accepted = canvas.present(frame, in: webView)
        } else {
            accepted = false
        }
#if SHATTER_TIMING
        if !accepted { reportShatterTiming("canvas upload declined") }
#endif
        let response = HTTPURLResponse(url: url, statusCode: accepted ? 200 : 409,
                                       httpVersion: "HTTP/1.1", headerFields: ["Access-Control-Allow-Origin": "*"])!
        task.didReceive(response)
        task.didFinish()
    }

    // Each request is finished synchronously on the same run loop.
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

// A new layer may discard its first drawables. Keep showing the prepared
// pose until its first actual presentation, then use display target time.
private let canvasPresentationLimit = 0.25

struct MetalPlaybackClock {
    private enum Phase {
        case preparing(firstTarget: Double?)
        case presented
        case playing(origin: Double)
    }
    private var phase = Phase.preparing(firstTarget: nil)

    mutating func presented(at timestamp: Double) {
        // Metal reports zero for discarded drawables.
        if case .preparing = phase, timestamp > 0 { phase = .presented }
    }

    mutating func elapsed(at target: Double) -> Double? {
        switch phase {
        case .preparing(nil):
            phase = .preparing(firstTarget: target)
            return 0
        case let .preparing(.some(firstTarget)):
            return target - firstTarget < canvasPresentationLimit ? 0 : nil
        case .presented:
            phase = .playing(origin: target)
            return 0
        case let .playing(origin): return (target - origin) * 1000
        }
    }
}

// Serial on the AppKit run loop. A drawable can settle out of order, and
// retiring the surface must release a waiter even if Metal still owns it.
final class DrawableDrain {
    private enum State {
        case accepting
        case draining(() -> Void)
        case retired
    }
    private var state = State.accepting
    private let watchdog: (@escaping () -> Void) -> Void
    private var next = 0
    private var submitted = Set<Int>()

    init(watchdog: @escaping (@escaping () -> Void) -> Void = { expire in
        DispatchQueue.main.asyncAfter(deadline: .now() + canvasPresentationLimit, execute: expire)
    }) {
        self.watchdog = watchdog
    }

    func submit() -> Int? {
        guard case .accepting = state else { return nil }
        next += 1
        submitted.insert(next)
        return next
    }

    func settled(_ id: Int) {
        submitted.remove(id)
        if submitted.isEmpty, case .draining = state { cancel() }
    }

    func drain(_ reply: @escaping () -> Void) {
        guard case .accepting = state else { return reply() }
        state = .draining(reply)
        if submitted.isEmpty { cancel() }
        else { watchdog { [weak self] in self?.cancel() } }
    }

    func cancel() {
        let prior = state
        state = .retired
        submitted.removeAll()
        if case let .draining(reply) = prior { reply() }
    }
}

// The web view stays in place and continues to own input. Only a new
// transition gets a fresh layer, so an old drawable can never paint over it.
final class MetalCanvas: NSView {
    private struct DrawRequest {
        let frame: MetalFrame
#if SHATTER_TIMING
        let requested: Double
        let elapsed: Double
#endif
    }
    let token = UUID().uuidString
    private let display = CAMetalLayer()
    private var pending: DrawRequest?
    private let copy: CanvasCopy
    private var playback = MetalPlaybackClock()
    private let presentations = DrawableDrain()
#if SHATTER_TIMING
    private lazy var timing = CanvasTiming(token)
#endif

    init?(view: WKWebView, width: Int, height: Int) {
        guard let window = view.window, window.occlusionState.contains(.visible),
              let screen = window.screen, screen.maximumFramesPerSecond > 60,
              width > 0, height > 0, let copy = CanvasCopy.shared else { return nil }
        self.copy = copy
        super.init(frame: view.bounds)
        display.device = copy.queue.device
        display.pixelFormat = .bgra8Unorm
        display.colorspace = CGColorSpace(name: CGColorSpace.sRGB)
        // Only full layouts use this surface. WebGL paints their background.
        display.isOpaque = true
        layer = display
        wantsLayer = true
        view.addSubview(self)
        display.drawableSize = CGSize(width: width, height: height)
    }
    required init?(coder: NSCoder) { nil }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    func drain(_ reply: @escaping () -> Void) { presentations.drain(reply) }
    func cancelPresentations() { presentations.cancel() }

    @available(macOS 14.0, *)
    func frames() -> FrameRequests {
        PanelRefresh(layer: display) { [weak self] frame in
            guard let self else { return nil }
            guard let elapsed = playback.elapsed(at: frame.target) else {
                cancelPresentations()
                removeFromSuperview()
                return nil
            }
#if SHATTER_TIMING
            pending = DrawRequest(frame: frame, requested: CACurrentMediaTime(), elapsed: elapsed)
#else
            pending = DrawRequest(frame: frame)
#endif
            return elapsed
        }
    }

    func present(_ image: CanvasFrame, in view: WKWebView) -> Bool {
#if SHATTER_TIMING
        let received = CACurrentMediaTime()
#endif
        let box = image.placement(in: view.bounds, flipped: view.isFlipped)
        if frame != box { frame = box }
        let size = CGSize(width: image.width, height: image.height)
        if display.drawableSize != size { display.drawableSize = size }
        guard let pending else { return false }
        self.pending = nil
        let drawable = pending.frame.drawable
        // A resize takes effect on a subsequent display opportunity.
        guard drawable.texture.width == image.width, drawable.texture.height == image.height else { return true }
        guard let command = copy.encode(image, into: drawable.texture) else {
            removeFromSuperview()
            return false
        }
        guard let submission = presentations.submit() else { return false }
        drawable.addPresentedHandler { [weak self] drawable in
            let timestamp = drawable.presentedTime
            DispatchQueue.main.async { [weak self] in
                self?.playback.presented(at: timestamp)
                self?.presentations.settled(submission)
            }
        }
        command.addCompletedHandler { [weak self] buffer in
            if buffer.status == .error {
                DispatchQueue.main.async { [weak self] in
                    self?.presentations.settled(submission)
                }
            }
        }
        command.present(drawable)
#if SHATTER_TIMING
        timing.track(pending.frame, elapsed: pending.elapsed, requested: pending.requested,
                     received: received, command: command)
#endif
        command.commit()
        return true
    }
}

// WebGL readPixels starts at the bottom left. Copy into a top-left
// drawable in one pass, preserving the original sRGB channel values.
final class CanvasCopy {
    static let shared = CanvasCopy()
    let queue: MTLCommandQueue
    private let pipeline: MTLRenderPipelineState

    private init?() {
        guard let device = MTLCreateSystemDefaultDevice(),
              let queue = device.makeCommandQueue() else { return nil }
        self.queue = queue
        let source = """
            #include <metal_stdlib>
            using namespace metal;
            vertex float4 corners(uint i [[vertex_id]]) {
                const float2 triangle[] = { {-1,-1}, {3,-1}, {-1,3} };
                return float4(triangle[i], 0, 1);
            }
            fragment float4 copyPixel(float4 position [[position]], device const uchar4 *rgba [[buffer(0)]],
                                      constant uint2& size [[buffer(1)]]) {
                uint row = size.y - 1 - uint(position.y);
                return float4(rgba[row * size.x + uint(position.x)]) / 255.0;
            }
            """
        do {
            let library = try device.makeLibrary(source: source, options: nil)
            let descriptor = MTLRenderPipelineDescriptor()
            descriptor.vertexFunction = library.makeFunction(name: "corners")
            descriptor.fragmentFunction = library.makeFunction(name: "copyPixel")
            descriptor.colorAttachments[0].pixelFormat = .bgra8Unorm
            pipeline = try device.makeRenderPipelineState(descriptor: descriptor)
        } catch {
            fputs("Preparing the Metal canvas: \(error)\n", stderr)
            return nil
        }
    }

    func encode(_ image: CanvasFrame, into texture: MTLTexture) -> MTLCommandBuffer? {
        guard texture.width == image.width, texture.height == image.height else { return nil }
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = texture
        pass.colorAttachments[0].loadAction = .dontCare
        pass.colorAttachments[0].storeAction = .store
        guard let buffer = image.pixels.withUnsafeBytes({ bytes in
            queue.device.makeBuffer(bytes: bytes.baseAddress!, length: bytes.count, options: .storageModeShared)
        }), let command = queue.makeCommandBuffer(),
            let encoder = command.makeRenderCommandEncoder(descriptor: pass) else { return nil }
        var size = SIMD2(UInt32(texture.width), UInt32(texture.height))
        encoder.setRenderPipelineState(pipeline)
        encoder.setFragmentBuffer(buffer, offset: 0, index: 0)
        encoder.setFragmentBytes(&size, length: MemoryLayout.size(ofValue: size), index: 1)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()
        return command
    }
}

#if SHATTER_TIMING
func reportShatterTiming(_ message: String) {
    fputs("Shatter timing: \(message)\n", stderr)
}

// Keep measurement I/O outside playback, including the final presentation.
final class CanvasTiming {
    struct Sample {
        let link, deadline, target, requested, received, submitted, elapsed: Double
        var scheduled, gpuStart, gpuEnd, presented: Double?

        var csv: String {
            [link, deadline, target, requested, received, submitted, scheduled, gpuStart, gpuEnd, presented, elapsed]
                .map { $0.map { String($0) } ?? "" }.joined(separator: ",")
        }
    }

    let file: URL
    private let lock = NSLock()
    private var times = [Sample]()
    init(_ token: String) {
        file = FileManager.default.temporaryDirectory
            .appendingPathComponent("cc-candybar-shatter-\(getpid())-\(token).csv")
    }

    // Metal can finish a command and report a presentation in either order.
    // The callbacks keep their own row alive without retaining the drawable.
    func track(_ frame: MetalFrame, elapsed: Double, requested: Double, received: Double, command: MTLCommandBuffer) {
        let update = record(Sample(link: frame.link, deadline: frame.deadline, target: frame.target,
                                   requested: requested, received: received, submitted: CACurrentMediaTime(),
                                   elapsed: elapsed))
        command.addScheduledHandler { _ in
            let scheduled = CACurrentMediaTime()
            update { $0.scheduled = scheduled }
        }
        command.addCompletedHandler { buffer in
            update { $0.gpuStart = buffer.gpuStartTime; $0.gpuEnd = buffer.gpuEndTime }
        }
        frame.drawable.addPresentedHandler { result in
            update { $0.presented = result.presentedTime }
        }
    }

    func record(_ sample: Sample) -> ((inout Sample) -> Void) -> Void {
        lock.lock()
        defer { lock.unlock() }
        let index = times.count
        times.append(sample)
        return { [self] edit in
            lock.lock()
            defer { lock.unlock() }
            edit(&times[index])
        }
    }

    deinit {
        let csv = "link,deadline,target,requested,received,submitted,scheduled,gpuStart,gpuEnd,presented,elapsedMs\n"
            + times.map { $0.csv + "\n" }.joined()
        do { try csv.write(to: file, atomically: true, encoding: .utf8) }
        catch { fputs("Writing Metal timing evidence: \(error)\n", stderr) }
    }
}
#endif
