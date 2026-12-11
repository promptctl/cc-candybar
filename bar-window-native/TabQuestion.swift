import CoreGraphics
import Foundation

// One lookup of which tab holds the tty, asked of one terminal process. Only
// `TabQuestion` mints one.
struct Question: Equatable {
    let process: pid_t
    fileprivate let count: UInt64
}

enum Landing: Equatable {
    // Asked of a process the tab no longer follows.
    case dropped
    // The answer stands; `next` is asked at once if it landed behind.
    case landed(next: Question?)
}

enum SessionLockState: String, Equatable {
    case locked
    case unlocked
    case unknown

    // [LAW:parse-dont-validate] The undocumented lock flag is absent while an on-console session is unlocked; off-console or malformed state remains unknown.
    static func parse(session: [String: Any]?) -> SessionLockState {
        guard let session else { return .unknown }
        if let flag = session["CGSSessionScreenIsLocked"] {
            guard let locked = flag as? Bool else { return .unknown }
            if locked { return .locked }
        }
        return session[kCGSessionOnConsoleKey] as? Bool == true
            ? .unlocked
            : .unknown
    }
}

// When an input arrives, as the observer reads it then.
struct Moment {
    let now: TimeInterval
    let sessionLock: SessionLockState
}

// Which tab holds the tty is a question only the terminal answers, by a
// lookup slow enough that events land while it runs. An event (an app
// switch, a focus change, a tab switch) only says the answer may be out of
// date, never what it is, so the last answer landed keeps standing until the
// next one lands. Dropping it on an event would hide the bar and hand it back
// to Claude's statusline, laying the screen out again for a tab that stayed
// put.
//
// [LAW:single-enforcer] Every input that may start a lookup returns the one
// to start, so whether, when and of which process a lookup is asked is
// decided here and nowhere else. The observer runs what this returns.
struct TabQuestion<Location> {
    // The terminal process lookups are asked of.
    private(set) var process: pid_t?
    // Reasons the standing answer may be out of date, polls included. It only
    // grows, so no two questions share a count, across processes too.
    private var doubts: UInt64 = 0
    private var landed: (answer: Result<Location, Error>, question: Question)?
    private var asking: Question?
    // A failed lookup rests the polls until then.
    private var pollsResume: TimeInterval = 0

    // The last answer landed. It is shown while out of date, on purpose.
    var answer: Result<Location, Error>? { landed?.answer }

    // The terminal process to ask. A different one forgets every answer and
    // question about the last.
    mutating func attach(_ next: pid_t, at moment: Moment) -> Question? {
        if process != next {
            detach()
            process = next
        }
        return ask(at: moment)
    }

    mutating func detach() {
        process = nil
        landed = nil
        asking = nil
        pollsResume = 0
        doubts &+= 1
    }

    // An event that may have moved the tab. It does not wait out a failed
    // lookup, because an event can be the fix itself: a permission granted,
    // then the terminal focused.
    mutating func moved(at moment: Moment) -> Question? {
        doubts &+= 1
        return ask(at: moment)
    }

    // A poll doubts the answer with no event to say so. A lookup in flight
    // answers it, before the first answer there is nothing to recheck, and
    // after a failed one polls rest rather than repeat it every tick.
    mutating func poll(at moment: Moment) -> Question? {
        guard asking == nil, landed != nil, moment.now >= pollsResume else { return nil }
        return moved(at: moment)
    }

    // [LAW:no-ambient-temporal-coupling] Lookups for one process run one at a
    // time, so the answer to the one in flight is newer than the standing one
    // and always lands, however many doubts arrived while it ran: dropping
    // it would let a steady stream of events keep any answer from landing. An
    // answer that landed behind is asked again at once. One asked of another
    // process never lands.
    mutating func land(_ answer: Result<Location, Error>, for question: Question, at moment: Moment) -> Landing {
        guard asking == question else { return .dropped }
        asking = nil
        landed = (answer, question)
        if case .failure = answer { pollsResume = moment.now + 5 } else { pollsResume = 0 }
        return .landed(next: ask(at: moment))
    }

    // Nothing is asked while the screen is locked: the unlock is an event,
    // and it asks what is owed.
    private mutating func ask(at moment: Moment) -> Question? {
        guard let process, moment.sessionLock == .unlocked, asking == nil, landed?.question.count != doubts else { return nil }
        let question = Question(process: process, count: doubts)
        asking = question
        return question
    }
}
