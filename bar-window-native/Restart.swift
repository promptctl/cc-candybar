import AppKit
import Carbon

// [LAW:no-ambient-temporal-coupling] Every key re-checks the focused text
// area and app captured at the start. An OSC 8 URL can be opened from a
// terminal with many tabs or split views. A fresh mark on Claude's tty
// identifies the view that shows Claude. Keys go wherever that view sends
// them; a multiplexer inside it chooses the pane.
private struct Keyboard {
    let app: AXUIElement
    let text: AXUIElement
    let pid: pid_t

    static func focused(_ root: AXUIElement) throws -> AXUIElement {
        guard let value = attribute(root, kAXFocusedUIElementAttribute),
              CFGetTypeID(value) == AXUIElementGetTypeID() else {
            throw LocationFailure("Select the terminal running Claude and try again")
        }
        return unsafeBitCast(value, to: AXUIElement.self)
    }

    init() throws {
        guard AXIsProcessTrusted(), CGPreflightPostEventAccess() else {
            throw LocationFailure("Allow Candybar in System Settings → Privacy & Security → Accessibility to restart Claude")
        }
        guard let owner = NSWorkspace.shared.frontmostApplication?.processIdentifier else {
            throw LocationFailure("Cannot identify the selected terminal")
        }
        pid = owner
        app = AXUIElementCreateApplication(owner)
        AXUIElementSetMessagingTimeout(app, 0.5)
        text = try Self.focused(app)
    }

    func verify() throws {
        guard CFEqual(text, try Self.focused(app)),
              NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else {
            throw LocationFailure("The selected terminal changed during restart")
        }
    }

    // [LAW:parse-dont-validate] nil is a text area that would not return its
    // text, which is not the same answer as text without the token.
    func contains(_ token: String) throws -> Bool? {
        try verify()
        // Read only the last part of the terminal. No scrollback leaves this process.
        guard let count = attribute(text, kAXNumberOfCharactersAttribute) as? Int else {
            throw LocationFailure("The selected terminal does not expose text through Accessibility")
        }
        let length = min(count, 4096)
        var range = CFRange(location: count - length, length: length)
        guard let value = AXValueCreate(.cfRange, &range),
              let tail = parameter(text, kAXStringForRangeParameterizedAttribute, value) as? String else { return nil }
        return tail.filter { !$0.isNewline }.contains(token)
    }

    func key(_ code: Int, flags: CGEventFlags = [], string: String? = nil) throws {
        try verify()
        for down in [true, false] {
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(code), keyDown: down)
                else { throw LocationFailure("Cannot create a keyboard event") }
            event.flags = flags
            if let string {
                Array(string.utf16).withUnsafeBufferPointer {
                    event.keyboardSetUnicodeString(stringLength: $0.count, unicodeString: $0.baseAddress)
                }
            }
            event.postToPid(pid)
        }
    }
}

// [LAW:no-ambient-temporal-coupling] A second interrupt is due only while
// the original process is alive. A deadline fails the click without Return.
func interruptClaude(running: () throws -> Bool, interrupt: () throws -> Void,
                     wait: () -> Void, expired: () -> Bool) throws {
    while try running() {
        guard !expired() else { throw LocationFailure("Claude did not exit after Ctrl+C") }
        try interrupt()
        wait()
    }
}

// The exit status for a failure after Claude exited: the person's
// conversation then waits on the resume command, so the daemon says so.
let CLAUDE_ENDED_EXIT: Int32 = 3

struct ClaudeEnded: LocalizedError {
    let failure: Error
    var errorDescription: String? { failure.localizedDescription }
}

// The daemon that started this helper writes the command. The helper only
// types it once Claude has exited.
func restartClaude(pid: pid_t, birth: String, owner: pid_t, command: String) throws {
    guard owner == getppid() else { throw LocationFailure("Invalid Juiced restart request") }
    let keyboard = try Keyboard()
    guard let initial = try runningProcess(pid), initial.kp_proc.p_stat != SZOMB else {
        throw LocationFailure("This Claude session has already ended")
    }
    let stamp = initial.kp_proc.p_starttime
    guard "\(stamp.tv_sec).\(stamp.tv_usec)" == birth else {
        throw LocationFailure("This Claude process changed after the click")
    }
    guard let name = devname(initial.kp_eproc.e_tdev, S_IFCHR) else {
        throw LocationFailure("Claude's original terminal is no longer available")
    }
    let tty = "/dev/" + String(cString: name)
    let fd = open(tty, O_WRONLY | O_NOCTTY | O_NONBLOCK | O_CLOEXEC)
    guard fd >= 0 else { throw LocationFailure("Cannot identify Claude's terminal") }
    defer { close(fd) }
    let mark = "Juiced " + UUID().uuidString.prefix(6)
    let notice = "\r\n" + mark + "\r\n"
    guard notice.withCString({ write(fd, $0, notice.utf8.count) }) == notice.utf8.count else {
        throw LocationFailure("Cannot mark Claude's terminal")
    }
    func awaitText(_ token: String, failure: String) throws {
        let until = ProcessInfo.processInfo.systemUptime + 1.5
        var seen = try keyboard.contains(token)
        while seen != true {
            guard ProcessInfo.processInfo.systemUptime < until else {
                throw LocationFailure(seen == nil
                    ? "The selected terminal did not return its text through Accessibility"
                    : failure)
            }
            usleep(25_000)
            seen = try keyboard.contains(token)
        }
    }
    try awaitText(mark, failure: "Select the terminal running this Claude session and try again")
    let deadline = ProcessInfo.processInfo.systemUptime + 8
    try interruptClaude(running: {
        guard let current = try runningProcess(pid) else { return false }
        let now = current.kp_proc.p_starttime
        guard now.tv_sec == stamp.tv_sec, now.tv_usec == stamp.tv_usec else {
            throw LocationFailure("The selected process changed during restart")
        }
        return current.kp_proc.p_stat != SZOMB
    }, interrupt: {
        try keyboard.key(kVK_ANSI_C, flags: .maskControl)
    }, wait: { usleep(160_000) }, expired: { ProcessInfo.processInfo.systemUptime >= deadline })

    do {
        for character in command {
            try keyboard.key(kVK_ANSI_A, string: String(character))
        }
        try awaitText(command, failure: "Could not confirm the Juiced command in the selected terminal")
        try keyboard.key(kVK_Return)
    } catch {
        throw ClaudeEnded(failure: error)
    }
}
