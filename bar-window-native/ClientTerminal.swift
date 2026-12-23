import AppKit
import Darwin

// A process can exit between interrupts. Read presence and identity in the
// same system call so disappearance cannot masquerade as a lookup failure.
func runningProcess(_ pid: pid_t) throws -> kinfo_proc? {
    var info = kinfo_proc()
    var size = MemoryLayout.size(ofValue: info)
    var query: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
    let result = sysctl(&query, 4, &info, &size, nil, 0)
    if result == 0 ? size == 0 : errno == ESRCH { return nil }
    guard result == 0, size == MemoryLayout.size(ofValue: info) else {
        throw LocationFailure("Cannot identify process \(pid)")
    }
    return info
}

private func processInfo(_ pid: pid_t) throws -> kinfo_proc {
    guard let info = try runningProcess(pid) else { throw LocationFailure("Process \(pid) ended") }
    return info
}

// [LAW:single-enforcer] The client process owns the terminal: an attaching
// tmux client, or Claude itself outside tmux. A shell living in Claude's pane
// can outlive both its original terminal and SSH login.
struct AttachedClient {
    let pid: pid_t
    let tty: String
    private let device: dev_t
    private let start: timeval
    let terminal: LocalTerminal
    let terminalPID: pid_t
    // The terminal device of the tab itself. A pty wrapper between the tab and
    // the client gives the client its own device, which no tab holds.
    let tabTTY: String

    init(pid: pid_t, tty: String) throws {
        var terminalDevice = stat()
        guard tty.hasPrefix("/dev/"), stat(tty, &terminalDevice) == 0,
              terminalDevice.st_mode & S_IFMT == S_IFCHR else {
            throw LocationFailure("The client has no terminal device at \(tty)")
        }
        self.pid = pid
        self.tty = tty
        self.device = terminalDevice.st_rdev
        let info = try processInfo(pid)
        self.start = info.kp_proc.p_starttime
        guard info.kp_eproc.e_tdev == device else { throw LocationFailure("Client \(pid) does not own \(tty)") }
        (self.terminal, self.terminalPID, self.tabTTY) = try terminalAncestor(pid: pid, tty: tty)
    }

    func verify() throws {
        let info = try processInfo(pid)
        let stamp = info.kp_proc.p_starttime
        guard info.kp_eproc.e_tdev == device, stamp.tv_sec == start.tv_sec, stamp.tv_usec == start.tv_usec else {
            throw LocationFailure("The client process on \(tty) ended")
        }
    }
}

// The path name of a terminal device, or nil for a process with none.
// [LAW:parse-dont-validate] A device with no name in /dev is a failed lookup,
// not a process without a terminal.
private func deviceName(_ device: dev_t) throws -> String? {
    guard device != -1 else { return nil }
    var name = [CChar](repeating: 0, count: Int(MAXPATHLEN))
    guard devname_r(device, mode_t(S_IFCHR), &name, Int32(name.count)) != nil else {
        throw LocationFailure("A process above the client has a terminal device with no name in /dev")
    }
    return "/dev/" + String(cString: name)
}

// The terminal app above a client, and the tab's device: the outermost device
// below the app, since the app's own helpers hold none.
private func terminalAncestor(pid: pid_t, tty: String) throws -> (LocalTerminal, pid_t, String) {
    var current = pid
    var visited = Set<pid_t>()
    var tab = tty
    while current > 1, visited.insert(current).inserted {
        var info = try processInfo(current)
        let command = withUnsafeBytes(of: &info.kp_proc.p_comm) {
            String(decoding: $0.prefix(while: { $0 != 0 }), as: UTF8.self)
        }
        if ["sshd", "sshd-session", "sshd-auth"].contains(command) {
            throw LocationFailure("The client on \(tty) runs over SSH, which has no local terminal window")
        }
        var path = [CChar](repeating: 0, count: Int(MAXPATHLEN))
        if proc_pidpath(current, &path, UInt32(path.count)) > 0 {
            let url = URL(fileURLWithPath: String(cString: path))
            // Terminal helpers can be separate binaries inside the app bundle.
            // Start at the outermost application so an embedded helper cannot
            // claim the session in its own name.
            if let appPart = url.pathComponents.firstIndex(where: { $0.hasSuffix(".app") }) {
                let path = NSString.path(withComponents: Array(url.pathComponents[...appPart]))
                // The daemon can attach before LaunchServices publishes an
                // NSRunningApplication in this bootstrap session. Helpers and
                // bundled CLI tools cannot claim the enclosing app's identity.
                if let appBundle = Bundle(path: path), let executable = appBundle.executableURL,
                   let bundle = appBundle.bundleIdentifier {
                    var actual = stat(), declared = stat()
                    if stat(url.path, &actual) == 0, stat(executable.path, &declared) == 0,
                       actual.st_dev == declared.st_dev, actual.st_ino == declared.st_ino {
                        guard let terminal = LocalTerminal(rawValue: bundle) else {
                            throw LocationFailure("Unsupported terminal: \(URL(fileURLWithPath: path).lastPathComponent) (\(bundle))")
                        }
                        return (terminal, current, tab)
                    }
                }
            }
        }
        if let device = try deviceName(info.kp_eproc.e_tdev) { tab = device }
        current = info.kp_eproc.e_ppid
    }
    throw LocationFailure("No local terminal application owns the client on \(tty)")
}

// Convert the terminal driver's measured pixels to points on the display
// containing the largest part of this window. A window may straddle displays.
struct Display: Equatable {
    let id: CGDirectDisplayID
    let scale: CGFloat

    private let bounds: CGRect

    // [LAW:effects-at-boundaries] Capture AppKit display values on main.
    static func screens() -> [Display] {
        NSScreen.screens.compactMap { screen in
            guard let id = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? UInt32 else { return nil }
            return Display(id: id, scale: screen.backingScaleFactor, bounds: CGDisplayBounds(id))
        }
    }

    static func containing(_ frame: CGRect, in displays: [Display]) -> Display? {
        displays.compactMap { display -> (CGFloat, Display)? in
            let intersection = display.bounds.intersection(frame)
            return intersection.isEmpty ? nil : (intersection.width * intersection.height, display)
        }.max(by: { $0.0 < $1.0 })?.1
    }
}

struct TTYGrid {
    let columns: Int
    let rows: Int
    let cell: CGSize?
    let pixels: CGSize
    let backingScale: CGFloat?

    init?(tty: String, display: Display?) {
        let fd = open(tty, O_RDONLY | O_NONBLOCK | O_NOCTTY | O_CLOEXEC)
        guard fd >= 0 else { return nil }
        defer { close(fd) }
        var size = winsize()
        guard ioctl(fd, TIOCGWINSZ, &size) == 0, size.ws_col > 0, size.ws_row > 0 else { return nil }
        columns = Int(size.ws_col)
        rows = Int(size.ws_row)
        pixels = CGSize(width: Int(size.ws_xpixel), height: Int(size.ws_ypixel))
        backingScale = display?.scale
        if let scale = display?.scale, size.ws_xpixel > 0, size.ws_ypixel > 0 {
            cell = CGSize(width: CGFloat(size.ws_xpixel) / CGFloat(columns) / scale,
                          height: CGFloat(size.ws_ypixel) / CGFloat(rows) / scale)
        } else { cell = nil }
    }
}
