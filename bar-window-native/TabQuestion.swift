import Darwin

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

// Which tab holds the tty is a question only the terminal answers, by a
// lookup slow enough that events land while it runs. An event (an app
// switch, a focus change, a tab switch) only says the answer may be out of
// date, never what it is, so the last answer landed keeps standing until the
// next one lands. Dropping it on an event would hide the bar and hand it back
// to Claude's statusline, laying the screen out again for a tab that stayed
// put.
//
// [LAW:single-enforcer] Every input returns the lookup to start now, if any,
// so the observer only runs what this decides.
struct TabQuestion<Answer> {
    private var process: pid_t?
    // Reasons the standing answer may be out of date, polls included. It only
    // grows, so no two questions share a count, across processes too.
    private var doubts: UInt64 = 0
    private var landed: (answer: Answer, question: Question)?
    private var asking: Question?

    // The last answer landed. It is shown while out of date, on purpose.
    var answer: Answer? { landed?.answer }

    // The terminal process to ask. A different one forgets every answer and
    // question about the last.
    mutating func attach(_ next: pid_t) -> Question? {
        if process != next {
            detach()
            process = next
        }
        return ask()
    }

    mutating func detach() {
        process = nil
        landed = nil
        asking = nil
        doubts &+= 1
    }

    // An event that may have moved the tab.
    mutating func moved() -> Question? {
        doubts &+= 1
        return ask()
    }

    // A poll doubts the answer with no event to say so. A lookup in flight
    // answers it, and before the first answer there is nothing to recheck.
    mutating func poll() -> Question? {
        guard asking == nil, landed != nil else { return nil }
        return moved()
    }

    // [LAW:no-ambient-temporal-coupling] Lookups for one process run one at a
    // time, so the answer to the one in flight is newer than the standing one
    // and always lands, however many doubts arrived while it ran: dropping
    // it would let a steady stream of events keep any answer from landing. An
    // answer that landed behind is asked again at once. One asked of another
    // process never lands.
    mutating func land(_ answer: Answer, for question: Question) -> Landing {
        guard asking == question else { return .dropped }
        asking = nil
        landed = (answer, question)
        return .landed(next: ask())
    }

    private mutating func ask() -> Question? {
        guard let process, asking == nil, landed?.question.count != doubts else { return nil }
        let question = Question(process: process, count: doubts)
        asking = question
        return question
    }
}
