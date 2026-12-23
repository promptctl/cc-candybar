import AppKit
import WebKit

// [LAW:one-way-deps] What a window needs from the placement it shows: where
// that placement's presence goes, and a fresh alignment once the window is
// handed to it.
protocol DisplayClaimant: AnyObject {
    func state(_ report: PanelPresence)
    func realign()
}

// [LAW:one-way-deps] What a placement needs from the window its bar is drawn in.
protocol BarSurface: AnyObject {
    // [LAW:dataflow-not-control-flow] Every placement that can be shown asks.
    // Whether it is shown is the answer, which it hears as its presence.
    func place(_ claimant: DisplayClaimant, frame: NSRect, terminal: CGWindowID, area: CGRect, cell: CGSize,
               fit: PanelFit)
    func release(_ claimant: DisplayClaimant)
    // The document drawing this placement's bar, while it has one.
    func document(for claimant: DisplayClaimant) -> WKWebView?
}

// [LAW:effects-at-boundaries] The window a shared display hands between
// sessions, as the display drives it. Which session it shows is decided above.
protocol DisplayWindow: AnyObject {
    var document: WKWebView? { get }
    func place(_ claimant: DisplayClaimant, frame: NSRect, terminal: CGWindowID, area: CGRect, cell: CGSize,
               fit: PanelFit)
    func hide()
    func fill(_ configuration: WKWebViewConfiguration) -> WKWebView
    func acceptInput()
    func empty()
#if DIRECT_PANEL_TEST
    func directPanelTestMove(_ frame: NSRect)
    var directPanelTestFacts: [String: Any] { get }
    func directPanelTestHit(_ screen: NSPoint) -> (web: WKWebView, point: NSPoint)?
#endif
}

// [LAW:types-are-the-program] Who the one display shows: the newest placement
// still asking for it. Asking again keeps a placement's place, so only a new
// ask displaces the holder, and a release hands the display back to the
// newest placement still asking, whatever order the host's layouts arrive in.
struct DisplayClaims {
    private var asking: [DisplayClaimant] = []

    var holder: DisplayClaimant? { asking.last }

    // The holder this ask displaced, if it displaced one.
    mutating func claim(_ claimant: DisplayClaimant) -> DisplayClaimant? {
        guard !asking.contains(where: { $0 === claimant }) else { return nil }
        let displaced = holder
        asking.append(claimant)
        return displaced
    }

    // Whether the holder changed.
    mutating func release(_ claimant: DisplayClaimant) -> Bool {
        let held = holder === claimant
        asking.removeAll { $0 === claimant }
        return held
    }
}

// [LAW:single-enforcer] A native window a bar is drawn in. Only it moves,
// stacks and fills its panel.
final class PanelWindow: BarSurface, DisplayWindow {
    private let panel: NSPanel
    private lazy var stacking = PanelStacking(panel)
#if DIRECT_PANEL_TEST
    // A window that was never ordered in has no window number, so the test
    // tells windows apart by this.
    let directPanelTestIdentity = UUID().uuidString
#endif

    // A display that sessions' documents take turns to fill. It is clear,
    // and takes no click until a drawn document is ready for one.
    init() {
        panel = BarPanel(contentRect: NSRect(x: 0, y: 0, width: 640, height: 24), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.ignoresMouseEvents = true
        prepare()
    }

    // A standalone page's window, which only that page ever fills.
    init(page: WKWebView) {
        panel = BarPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        prepare()
        panel.contentView = page
    }

    private func prepare() {
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.hasShadow = false
        panel.animationBehavior = .none
        panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary, .ignoresCycle]
    }

    var document: WKWebView? { panel.contentView as? WKWebView }

    // A standalone window is its one placement's whenever that placement asks.
    func place(_ claimant: DisplayClaimant, frame: NSRect, terminal: CGWindowID, area: CGRect, cell: CGSize,
               fit: PanelFit) {
        if panel.frame != frame { panel.setFrame(frame, display: true, animate: false) }
        stacking.attach(to: terminal, area: area, cell: cell, fit: fit, report: { [weak claimant] in claimant?.state($0) },
                        realign: { [weak claimant] in claimant?.realign() })
    }

    func release(_ claimant: DisplayClaimant) { hide() }

    func hide() { stacking.hide() }

    func document(for claimant: DisplayClaimant) -> WKWebView? { document }

    func fill(_ configuration: WKWebViewConfiguration) -> WKWebView {
        let child = WKWebView(frame: NSRect(origin: .zero, size: panel.frame.size), configuration: configuration)
        panel.contentView = child
        return child
    }

    func acceptInput() { panel.ignoresMouseEvents = false }

    func empty() {
        panel.ignoresMouseEvents = true
        panel.contentView = nil
    }

#if DIRECT_PANEL_TEST
    // A frame set without ordering the window in.
    func directPanelTestMove(_ frame: NSRect) { panel.setFrame(frame, display: false, animate: false) }

    // The window as a person would meet it: where, its document's size, and
    // whether it takes a click. A frame has the shape the show request takes.
    var directPanelTestFacts: [String: Any] {
        let frame = panel.frame
        return [
            "identity": directPanelTestIdentity,
            "frame": ["x": frame.minX, "y": frame.minY, "width": frame.width, "height": frame.height],
            "document": document.map { ["width": $0.frame.width, "height": $0.frame.height] } ?? NSNull(),
            "visible": panel.isVisible,
            "acceptsInput": !panel.ignoresMouseEvents,
        ]
    }

    // What a press at this point on the screen would land on.
    func directPanelTestHit(_ screen: NSPoint) -> (web: WKWebView, point: NSPoint)? {
        let inWindow = panel.convertPoint(fromScreen: screen)
        var hit = panel.contentView?.hitTest(inWindow)
        while let view = hit, !(view is WKWebView) { hit = view.superview }
        guard let web = hit as? WKWebView else { return nil }
        let local = web.convert(inWindow, from: nil)
        return (web, NSPoint(x: local.x, y: web.isFlipped ? local.y : web.bounds.height - local.y))
    }
#endif
}

// [LAW:single-enforcer] The one native window a renderer draws its bar in, for
// every session it serves. Only the placement holding it is placed in it or
// fills it, so a switch can never show one session's picture at another's
// rows or let it take a click.
final class PanelDisplay: BarSurface {
    private let window: DisplayWindow
    private var claims = DisplayClaims()

    init(_ window: DisplayWindow) { self.window = window }

    static let heldElsewhere = "Another session's bar holds the display"

    func place(_ claimant: DisplayClaimant, frame: NSRect, terminal: CGWindowID, area: CGRect, cell: CGSize,
               fit: PanelFit) {
        guard hold(claimant) else { return claimant.state(.hidden(PanelDisplay.heldElsewhere)) }
        window.place(claimant, frame: frame, terminal: terminal, area: area, cell: cell, fit: fit)
    }

    private func hold(_ claimant: DisplayClaimant) -> Bool {
        if let displaced = claims.claim(claimant) {
            vacate()
            displaced.state(.hidden(PanelDisplay.heldElsewhere))
        }
        return claims.holder === claimant
    }

    func release(_ claimant: DisplayClaimant) {
        guard claims.release(claimant) else { return }
        vacate()
        claims.holder?.realign()
    }

    // [LAW:no-ambient-temporal-coupling] Every change of holder goes through
    // here before the next holder can be placed or asked to draw: the old
    // picture leaves the screen, its document leaves the window, and the
    // window stops taking clicks. So a return always finds the window empty
    // of every other session, whenever the old session's hide arrives.
    private func vacate() {
        window.hide()
        window.empty()
    }

    func document(for claimant: DisplayClaimant) -> WKWebView? {
        claims.holder === claimant ? window.document : nil
    }

    // Only the holder's return opens a document, so the display holds at
    // most the one it is drawing.
    func install(_ configuration: WKWebViewConfiguration, for claimant: DisplayClaimant) -> WKWebView {
        precondition(claims.holder === claimant, "Only the placement holding the display may open a document in it")
        return window.fill(configuration)
    }

    // A ready answer that outlives its visit finds another document, or none.
    func acceptsInput(_ child: WKWebView) {
        if window.document === child { window.acceptInput() }
    }

    // A placement that leaves takes its document, if it still has one.
    func remove(_ claimant: DisplayClaimant) {
        if claims.holder === claimant { window.empty() }
    }

#if DIRECT_PANEL_TEST
    // [LAW:single-enforcer] The test asks through the same hold a placement's
    // layout does, and leaves through the same release. It sets the frame but
    // never orders the window in.
    func directPanelTestShow(_ claimant: DisplayClaimant, frame: NSRect) -> Bool {
        guard hold(claimant) else { return false }
        window.directPanelTestMove(frame)
        return true
    }
    var directPanelTestHolder: DisplayClaimant? { claims.holder }
    var directPanelTestFacts: [String: Any] { window.directPanelTestFacts }
    func directPanelTestHit(_ screen: NSPoint) -> (web: WKWebView, point: NSPoint)? { window.directPanelTestHit(screen) }
#endif
}
