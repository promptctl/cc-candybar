import AppKit
import WebKit

// [LAW:types-are-the-program] Who the one display shows: the newest placement
// still asking for it. Asking again keeps a placement's place, so only a new
// ask displaces the holder, and a release hands the display back to the
// newest placement still asking, whatever order the host's layouts arrive in.
struct DisplayClaims<Claimant: AnyObject> {
    private var asking: [Claimant] = []

    var holder: Claimant? { asking.last }

    // The holder this ask displaced, if it displaced one.
    mutating func claim(_ claimant: Claimant) -> Claimant? {
        guard !asking.contains(where: { $0 === claimant }) else { return nil }
        let displaced = holder
        asking.append(claimant)
        return displaced
    }

    // Whether the holder changed.
    mutating func release(_ claimant: Claimant) -> Bool {
        let held = holder === claimant
        asking.removeAll { $0 === claimant }
        return held
    }
}

// [LAW:single-enforcer] The one native window a renderer draws its bar in, for
// every session it serves. Only it orders, moves and fills that window, and
// only for the placement holding it, so a switch can never show one session's
// picture at another's rows or let it take a click.
final class PanelDisplay {
    let panel: NSPanel
    private var claims = DisplayClaims<WindowPanel>()
    private lazy var stacking = PanelStacking(panel) { [weak self] report in
        self?.claims.holder?.state(report)
    }
#if DIRECT_PANEL_TEST
    // [LAW:effects-at-boundaries] A window that was never ordered in has no
    // window number, so the test tells windows apart by this.
    let directPanelTestIdentity = UUID().uuidString
#endif

    // The renderer's display, filled by one related document at a time.
    init() {
        panel = BarPanel(contentRect: NSRect(x: 0, y: 0, width: 640, height: 24), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.ignoresMouseEvents = true
        prepare()
    }

    // A standalone page's display, which only its own page ever fills.
    init(standalone page: WKWebView) {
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

    // [LAW:dataflow-not-control-flow] Every placement that can be shown asks.
    // Whether it is shown is the answer, which a placement that is not
    // holding the display hears as why it is hidden.
    func place(_ claimant: WindowPanel, frame: NSRect, terminal: CGWindowID, area: CGRect, cell: CGSize,
               fit: PanelFit, realign: @escaping () -> Void) {
        guard hold(claimant) else { return claimant.state(.hidden(PanelDisplay.heldElsewhere)) }
        if panel.frame != frame { panel.setFrame(frame, display: true, animate: false) }
        stacking.attach(to: terminal, area: area, cell: cell, fit: fit, realign: realign)
    }

    static let heldElsewhere = "Another session's bar holds the display"

    private func hold(_ claimant: WindowPanel) -> Bool {
        if let displaced = claims.claim(claimant) {
            // [LAW:no-ambient-temporal-coupling] The departing picture leaves
            // before the newcomer can be asked to draw, and its document with
            // it, so the page hears the old session hidden before the new one
            // returns.
            stacking.hide()
            panel.contentView = nil
            panel.ignoresMouseEvents = true
            displaced.displaced()
        }
        return claims.holder === claimant
    }

    func release(_ claimant: WindowPanel) {
        guard claims.release(claimant) else { return }
        stacking.hide()
        claims.holder?.realign()
    }

    // Only the holder's return opens a document, so the display holds at
    // most the one it is drawing.
    func install(_ configuration: WKWebViewConfiguration, for claimant: WindowPanel) -> WKWebView? {
        guard claims.holder === claimant else { return nil }
        let child = WKWebView(frame: NSRect(origin: .zero, size: panel.frame.size), configuration: configuration)
        panel.contentView = child
        return child
    }

    func acceptsInput(_ child: WKWebView) {
        if panel.contentView === child { panel.ignoresMouseEvents = false }
    }

    func remove(_ child: WKWebView) {
        guard panel.contentView === child else { return }
        panel.ignoresMouseEvents = true
        panel.contentView = nil
    }

#if DIRECT_PANEL_TEST
    // [LAW:single-enforcer] The test asks through the same claim a placement
    // makes. It sets the frame but never orders the window in.
    // A shown session asks anew, as a host's fresh layout does.
    func directPanelTestShow(_ claimant: WindowPanel, frame: NSRect) -> Bool {
        if claims.holder !== claimant { _ = claims.release(claimant) }
        guard hold(claimant) else { return false }
        panel.setFrame(frame, display: false, animate: false)
        return true
    }
    func directPanelTestHide(_ claimant: WindowPanel) {
        release(claimant)
    }
    var directPanelTestHolder: WindowPanel? { claims.holder }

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
