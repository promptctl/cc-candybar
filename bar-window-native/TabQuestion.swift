// Which tab holds the tty is a question only the terminal answers, by a
// lookup slow enough that events land while it runs. An event (an app
// switch, a focus change, a tab switch) only says the answer may be behind,
// never what it is, so the last answer landed keeps standing until the next
// one lands. Dropping it on an event would hide the bar and hand it back to
// Claude's statusline, laying the screen out again for a tab that stayed put.
struct TabQuestion<Answer> {
    // The last answer landed. It is shown while behind, on purpose.
    private(set) var answer: Answer?
    // Each question is the count of events when it was asked.
    private var events: UInt64 = 0
    private var answered: UInt64?
    private var asking: UInt64?

    var behind: Bool { answered != events }

    // An event that may have moved the tab.
    mutating func moved() { events &+= 1 }

    // [LAW:single-enforcer] The one decision to start a lookup: the answer is
    // behind and no question is in flight. A question asked now covers every
    // event so far; one that lands behind is asked again.
    mutating func ask() -> UInt64? {
        guard asking == nil, behind else { return nil }
        asking = events
        return events
    }

    // A poll asks again with no event to say the tab moved. A question
    // already in flight answers it, so polls never queue lookups end to end.
    mutating func recheck() -> UInt64? {
        guard asking == nil else { return nil }
        moved()
        return ask()
    }

    // [LAW:no-ambient-temporal-coupling] Questions run one at a time, so an
    // answer to the question in flight is newer than the one standing and
    // always lands, however many events it ran behind. Dropping it instead
    // would let a steady stream of events keep any answer from landing.
    // Returns whether it landed: one asked before `forget` is about another
    // process and does not.
    mutating func land(_ answer: Answer, question: UInt64) -> Bool {
        guard asking == question else { return false }
        asking = nil
        self.answer = answer
        answered = question
        return true
    }

    // A different terminal process: nothing answered so far is about it.
    mutating func forget() {
        answer = nil
        answered = nil
        asking = nil
        events &+= 1
    }
}
