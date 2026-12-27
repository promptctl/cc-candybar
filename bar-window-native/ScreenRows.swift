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

// What a screen's text shows of the row mark the host pads the bar's cells
// with (src/render/row-marks.ts): the grid row of the bottommost one, none, or
// one Accessibility would not place.
enum ScreenMarks: Equatable {
    case rows(WindowMarkedRows)
    case absent
    case unplaced
}

// [LAW:one-source-of-truth] The bottommost row mark, as tmux captures it in
// a pane: the last in the screen's text, which runs row by row, on the row
// Accessibility draws it on, in the same Accessibility points the grid was
// measured in. Ranges are UTF-16 offsets from `location`, as Accessibility
// counts text.
func markedRows(text: String, location: Int, grid: CellGrid, bounds: (CFRange) -> CGRect?) -> ScreenMarks {
    let mark = WindowConstants.rowMark.utf16
    guard let at = text.utf16.lastIndex(of: mark.first!) else { return .absent }
    let range = CFRange(location: location + text.utf16.distance(from: text.utf16.startIndex, to: at), length: mark.count)
    guard let box = bounds(range), box.height > 0 else { return .unplaced }
    let bottom = Int(((box.midY - grid.firstCell.minY) / grid.firstCell.height).rounded(.down))
    // Terminal and iTerm separate physical rows by LF. Stop at the first
    // unmarked line, including an empty one, without asking AX per row.
    var count = 1
    var prefix = text.utf16[..<at]
    while let newline = prefix.lastIndex(of: 10) {
        prefix = prefix[..<newline]
        let line = prefix.reversed().prefix { $0 != 10 }
        guard line.contains(mark.first!) else { break }
        count += 1
    }
    return .rows(WindowMarkedRows(bottom: bottom, count: count))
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
