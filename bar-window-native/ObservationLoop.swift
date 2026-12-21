import Foundation

// [LAW:no-ambient-temporal-coupling] AX delivers notices on the run
// loop that registered its source. Even identifying a window can block
// on the terminal. Keep the entire observation off WebKit's main thread.
final class ObservationLoop: NSObject {
    private static let thread: Thread = {
        let thread = Thread {
            RunLoop.current.add(Port(), forMode: .default)
            while autoreleasepool(invoking: {
                RunLoop.current.run(mode: .default, before: .distantFuture)
            }) {}
        }
        thread.name = "Terminal observation"
        thread.qualityOfService = .userInitiated
        thread.start()
        return thread
    }()

    private let action: () -> Void
    private init(_ action: @escaping () -> Void) { self.action = action }
    @objc private func run() { action() }

    static func submit(_ action: @escaping () -> Void) {
        let task = ObservationLoop(action)
        task.perform(#selector(run), on: thread, with: nil, waitUntilDone: false)
    }
}
