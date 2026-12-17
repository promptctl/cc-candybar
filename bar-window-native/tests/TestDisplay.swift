import Foundation

// [LAW:effects-at-boundaries] Cover, stacking and lifetime probes deliberately
// order windows above other applications. A logged-in or locked Mac is still
// somebody's desktop. Only a hosted runner owns its display for the whole job.
enum TestDisplay {
    static func isIsolated(_ environment: [String: String]) -> Bool {
        environment["GITHUB_ACTIONS"] == "true" && environment["RUNNER_ENVIRONMENT"] == "github-hosted"
    }

    static func requireIsolated() {
        guard isIsolated(ProcessInfo.processInfo.environment) else {
            fputs("Visible panel tests require the isolated Mac in the WebKit panel lifetime workflow.\n", stderr)
            exit(EX_UNAVAILABLE)
        }
    }
}
