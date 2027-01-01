import AppKit

// A document requests another display time only after finishing its draw.
// Retiring the document also settles a request suspended by a hidden view.
protocol FrameRequests: AnyObject {
    func next(_ reply: @escaping (Double?) -> Void)
    func stop()
}

// An opportunity can wait for WebKit or be replaced before delivery.
// Its deadlines belong to that drawable, even if delivery is delayed.
struct MetalFrame {
    let drawable: CAMetalDrawable
    let target: Double
#if SHATTER_TIMING
    let link: Double
    let deadline: Double
#endif

    @available(macOS 14.0, *)
    init(_ update: CAMetalDisplayLink.Update) {
#if SHATTER_TIMING
        link = CACurrentMediaTime()
        deadline = update.targetTimestamp
#endif
        target = update.targetPresentationTimestamp
        drawable = update.drawable
    }
}

@available(macOS 14.0, *)
final class PanelRefresh: NSObject, FrameRequests, CAMetalDisplayLinkDelegate {
    private let origin = CACurrentMediaTime()
    private var invalidate: (() -> Void)?
    private var supply: ((MetalFrame) -> Void)?
    private static let rate = CAFrameRateRange(minimum: 30, maximum: 120, preferred: 120)
    private enum Demand {
        case idle
        case waiting((Double?) -> Void)
        case latest(Double, MetalFrame?)
    }
    private var demand = Demand.idle

    init(displayLink: (Any, Selector) -> CADisplayLink) {
        super.init()
        let link = displayLink(self, #selector(refresh))
        invalidate = link.invalidate
        // The view follows its screen. A slower display or a lower power
        // budget can supply fewer opportunities without slowing playback.
        link.preferredFrameRateRange = Self.rate
        link.add(to: .main, forMode: .common)
    }

    init(layer: CAMetalLayer, supply: @escaping (MetalFrame) -> Void) {
        super.init()
        self.supply = supply
        let link = CAMetalDisplayLink(metalLayer: layer)
        invalidate = link.invalidate
        link.delegate = self
        link.preferredFrameLatency = 1
        link.preferredFrameRateRange = Self.rate
        link.add(to: .main, forMode: .common)
    }

    func metalDisplayLink(_ link: CAMetalDisplayLink, needsUpdate update: CAMetalDisplayLink.Update) {
        let frame = MetalFrame(update)
        present((frame.target - origin) * 1000, frame: frame)
    }

    func next(_ reply: @escaping (Double?) -> Void) {
        guard invalidate != nil else { reply(nil); return }
        switch demand {
        case .idle: demand = .waiting(reply)
        case .waiting: reply(nil)
        case let .latest(elapsed, frame):
            demand = .idle
            if let frame { supply?(frame) }
            reply(elapsed)
        }
    }

    @objc private func refresh(_ sender: CADisplayLink) {
        present((sender.targetTimestamp - origin) * 1000)
    }

    // A display opportunity can arrive while the page is still drawing.
    // Keep only the most recent one, so a slow draw never creates a queue.
    func present(_ elapsed: Double, frame: MetalFrame? = nil) {
        guard invalidate != nil else { return }
        if case let .waiting(reply) = demand {
            demand = .idle
            if let frame { supply?(frame) }
            reply(elapsed)
        } else {
            demand = .latest(elapsed, frame)
        }
    }

    func stop() {
        invalidate?()
        invalidate = nil
        supply = nil
        let last = demand
        demand = .idle
        if case let .waiting(reply) = last { reply(nil) }
    }
}
