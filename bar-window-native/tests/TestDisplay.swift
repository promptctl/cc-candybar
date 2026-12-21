import Foundation

// [LAW:effects-at-boundaries] These helpers can cover other applications.
// Require the suite's explicit opt-in even when launched outside Jest.
enum TestDisplay {
    static func isEnabled(_ environment: [String: String]) -> Bool {
        environment["CANDYBAR_VISIBLE_PANEL_TESTS"] == "1"
    }

    static func requireOptIn() {
        guard isEnabled(ProcessInfo.processInfo.environment) else {
            fputs("This fixture opens windows over the display and runs only with CANDYBAR_VISIBLE_PANEL_TESTS=1.\n", stderr)
            exit(EX_UNAVAILABLE)
        }
    }
}
