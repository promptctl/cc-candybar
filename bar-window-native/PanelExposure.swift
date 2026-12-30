import AppKit

// [LAW:single-enforcer] The AppKit window owns exposure. A busy document
// receives only the latest change after its outstanding reply.
final class PanelExposureWatch {
    private enum Delivery {
        case settled(Bool?)
        case pending(sent: Bool, latest: Bool)
    }

    private let center: NotificationCenter
    private let read: () -> Bool
    private let send: (Bool, @escaping () -> Void) -> Void
    private var listener: NSObjectProtocol?
    private var delivery = Delivery.settled(nil)

    init(window: NSWindow, center: NotificationCenter = .default, read: @escaping () -> Bool,
         send: @escaping (Bool, @escaping () -> Void) -> Void) {
        self.center = center
        self.read = read
        self.send = send
        listener = center.addObserver(forName: NSWindow.didChangeOcclusionStateNotification,
                                      object: window, queue: .main) { [weak self] _ in
            self?.update()
        }
    }

    deinit {
        if let listener { center.removeObserver(listener) }
    }

    func update() {
        let exposed = read()
        switch delivery {
        case .settled(let previous):
            if exposed != previous { submit(exposed) }
        case .pending(let sent, _):
            delivery = .pending(sent: sent, latest: exposed)
        }
    }

    private func submit(_ exposed: Bool) {
        delivery = .pending(sent: exposed, latest: exposed)
        send(exposed) { [weak self] in self?.finished() }
    }

    private func finished() {
        guard case let .pending(sent, latest) = delivery else { return }
        delivery = .settled(sent)
        if latest != sent { submit(latest) }
    }
}
