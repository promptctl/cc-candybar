import ApplicationServices
import Foundation

// [LAW:types-are-the-program] Whether this helper can read a terminal's
// screen for the rows Claude's statusline marks. Reading takes the terminal
// telling Accessibility when its text changes; a terminal that does not
// leaves the marks unseen until something else asks, so it is refused.
enum ScreenRowsSupport: Equatable {
    case read
    case refused(String)
}

extension LocalTerminal {
    var screenRows: ScreenRowsSupport {
        switch self {
        case .iTerm, .terminal: return .read
        case .ghostty, .kitty, .wezTerm:
            return .refused("\(name) does not report changes in its screen text, so the WebKit bar needs tmux in \(name)")
        }
    }
}

// What a reason to read the screen comes to: a read now, one after a delay,
// or nothing, because a read is already due.
enum GateStep: Equatable {
    case read
    case wait(TimeInterval)
    case none
}

// [LAW:single-enforcer] Every reason to read a screen's rows (its text
// changed, its grid was measured, the host asked) passes here, so whether and
// when a read runs is decided once. A read starts at most once per interval;
// a reason that arrives inside it is served by one read at the interval's
// end, never dropped.
struct ReadGate {
    let interval: TimeInterval
    private(set) var started: TimeInterval?
    private(set) var owed = false

    init(interval: TimeInterval) { self.interval = interval }

    mutating func asked(at now: TimeInterval) -> GateStep {
        if owed { return .none }
        guard let started, now - started < interval else {
            self.started = now
            return .read
        }
        owed = true
        return .wait(started + interval - now)
    }

    // The delay `asked` returned has passed.
    mutating func due(at now: TimeInterval) -> GateStep {
        owed = false
        started = now
        return .read
    }
}

// [LAW:one-source-of-truth] The row marks the host prints in a statusline's
// edge rows (src/render/printed-statusline.ts), as tmux's search matches them:
// on each line of the screen's text, the first mark with the braille blank
// after it on that line, on the row Accessibility draws the mark on, in the
// same Accessibility points the grid was measured in. Terminal.app and iTerm2
// end each row of their text with a newline. A mark with no blank after it is
// prose and is never placed. Ranges are UTF-16 offsets from `location`, as
// Accessibility counts text. nil is a mark Accessibility would not place.
func rowMarks(text: String, location: Int, grid: CellGrid, bounds: (CFRange) -> CGRect?) -> [WindowRowMark]? {
    let isMark = { (scalar: Unicode.Scalar) in WindowConstants.rowMarks.unicodeScalars.contains(scalar) }
    let isBlank = { (scalar: Unicode.Scalar) in WindowConstants.markBlank.unicodeScalars.contains(scalar) }
    let width = { (scalars: Substring.UnicodeScalarView.SubSequence) in scalars.reduce(0) { $0 + $1.utf16.count } }
    var marks = [WindowRowMark]()
    var offset = location
    for line in text.unicodeScalars.split(separator: "\n", omittingEmptySubsequences: false) {
        defer { offset += width(line) + 1 }
        guard let blank = line.lastIndex(where: isBlank),
              let mark = line[..<blank].firstIndex(where: isMark) else { continue }
        let range = CFRange(location: offset + width(line[..<mark]), length: line[mark].utf16.count)
        guard let box = bounds(range), box.height > 0 else { return nil }
        let row = Int(((box.midY - grid.firstCell.minY) / grid.firstCell.height).rounded(.down))
        marks.append(WindowRowMark(row: row, mark: String(line[mark])))
    }
    return marks
}

// The visible text of a terminal's text area, and the offset it starts at.
// nil is a text area that would not give it.
func visibleText(_ text: AXUIElement) -> (location: Int, string: String)? {
    var range = CFRange()
    guard let visible = attribute(text, kAXVisibleCharacterRangeAttribute), CFGetTypeID(visible) == AXValueGetTypeID(),
          AXValueGetValue(unsafeBitCast(visible, to: AXValue.self), .cfRange, &range),
          let string = textIn(text, range) else { return nil }
    return (range.location, string)
}

// One range of a text area's text, as Accessibility gives it.
func textIn(_ text: AXUIElement, _ range: CFRange) -> String? {
    var range = range
    guard let value = AXValueCreate(.cfRange, &range) else { return nil }
    return parameter(text, kAXStringForRangeParameterizedAttribute, value) as? String
}

// The screen box Accessibility draws one range of a text area's text in.
func boundsOf(_ text: AXUIElement, _ range: CFRange) -> CGRect? {
    var range = range
    var box = CGRect.zero
    guard let value = AXValueCreate(.cfRange, &range),
          let result = parameter(text, kAXBoundsForRangeParameterizedAttribute, value),
          CFGetTypeID(result) == AXValueGetTypeID(),
          AXValueGetValue(unsafeBitCast(result, to: AXValue.self), .cgRect, &box) else { return nil }
    return box
}

// [LAW:no-ambient-temporal-coupling] The host's asks to read, and when reads
// run, owned by the observation loop that runs them. A read serves every ask
// received before it began, which is what the host's ticket waits for.
final class ScreenRows {
    // [LAW:carrying-cost] A streaming answer changes the screen's text on
    // every repaint; reads are bounded to one per interval, with a trailing
    // read, so the cost follows the interval and not the repaint rate.
    static let interval: TimeInterval = 0.5
    private var gate = ReadGate(interval: ScreenRows.interval)
    private var asked = 0
    private var timer: Timer?
    private let read: (_ served: Int) -> Void

    init(read: @escaping (_ served: Int) -> Void) { self.read = read }

    deinit { timer?.invalidate() }

    func ask(_ seq: Int) {
        asked = max(asked, seq)
        want()
    }

    func want() { run(gate.asked(at: ProcessInfo.processInfo.systemUptime)) }

    private func run(_ step: GateStep) {
        switch step {
        case .read: read(asked)
        case .none: break
        case let .wait(delay):
            let due = Timer(timeInterval: delay, repeats: false) { [weak self] _ in
                guard let self else { return }
                self.timer = nil
                self.run(self.gate.due(at: ProcessInfo.processInfo.systemUptime))
            }
            timer = due
            RunLoop.current.add(due, forMode: .common)
        }
    }
}
