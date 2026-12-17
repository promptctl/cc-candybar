import type { Timekeeper } from "../time.js";
import {
  answeredBy,
  DAEMON_EVENT_HOLD_S,
  eventHoldAt,
  type DaemonEventKind,
  type EventHold,
  type HeldEvent,
} from "../utils/event-hold.js";
import { instantAt, type Instant } from "../utils/instant.js";

// A daemon event of kind `K` as a bar shows it and a frame names it back.
export interface Shown<K extends DaemonEventKind> {
  readonly kind: K;
  readonly about: string;
  readonly event: HeldEvent;
}

// [LAW:types-are-the-program] A slot is empty, holding an event with the end
// armed for it, or disposed: its owner has closed, so it holds nothing and
// arms no end.
type SlotState =
  | { event: HeldEvent; cancelEnd: () => void }
  | "empty"
  | "disposed";
type Held = Exclude<SlotState, string>;

// [LAW:single-enforcer] The owner of a daemon event between its happening and
// its leaving, which it does once `eventHoldAt` is `over` for a request: judged
// when its hold ends (one task per occurrence, so an earlier occurrence's end
// never retires a later one) and when an answer lands past the hold.
export class HeldSlot<K extends DaemonEventKind> {
  private state: SlotState = "empty";

  private constructor(
    private readonly clock: Pick<Timekeeper, "now" | "after">,
    // The kind and subject its event is shown as, which name its hold-end
    // task: what a person reads if it throws.
    private readonly kind: K,
    private readonly about: string,
    // Hears the slot let go of its event: at its hold's end, an answer or its
    // disposal.
    private readonly left: () => void,
  ) {}

  // [LAW:one-source-of-truth] A kind with one event at a time is its own
  // subject.
  static single<K extends DaemonEventKind>(
    clock: Pick<Timekeeper, "now" | "after">,
    kind: K,
    left: () => void,
  ): HeldSlot<K> {
    return new HeldSlot(clock, kind, kind, left);
  }

  // One subject's slot among a kind's many.
  static about<K extends DaemonEventKind>(
    clock: Pick<Timekeeper, "now" | "after">,
    kind: K,
    about: string,
    left: () => void,
  ): HeldSlot<K> {
    return new HeldSlot(clock, kind, about, left);
  }

  event(): HeldEvent | null {
    return typeof this.state === "string" ? null : this.state.event;
  }

  held(): Array<Shown<K>> {
    const event = this.event();
    return event === null
      ? []
      : [{ kind: this.kind, about: this.about, event }];
  }

  // [LAW:no-ambient-temporal-coupling] Past the owner's close no bar can show
  // an event, so a disposed slot takes none and arms no end on a closed daemon.
  hold(event: HeldEvent): void {
    if (this.state === "disposed") return;
    if (this.state !== "empty") this.state.cancelEnd();
    const held: Held = { event, cancelEnd: () => {} };
    this.state = held;
    this.armEnd(held);
  }

  // Whether `shown` marked the held event, which leaves if past its hold.
  answer(shown: Shown<K>): boolean {
    const held = this.state;
    if (typeof held === "string" || !answeredBy(held.event, shown.event))
      return false;
    held.event = { ...held.event, answered: true };
    if (this.holdNow(held.event) === "over") this.leave(held);
    return true;
  }

  // A disposed slot lets go of what it holds, and holds nothing after.
  dispose(): void {
    const held = this.state;
    this.state = "disposed";
    if (typeof held === "string") return;
    held.cancelEnd();
    this.left();
  }

  // [LAW:no-ambient-temporal-coupling] The hold is judged on the wall reading
  // and timed on the timers, which need not agree: an end that finds the
  // event still inside its hold arms again for what is left of it. Leaving
  // and a new occurrence cancel the end, so one that fires judges the event
  // the slot still holds.
  private armEnd(held: Held): void {
    const ms =
      (held.event.at + DAEMON_EVENT_HOLD_S - instantAt(this.clock)) * 1000;
    held.cancelEnd = this.clock.after(
      `${this.kind} hold ${this.about}`,
      Math.max(0, ms),
      () => this.atEnd[this.holdNow(held.event)](held),
    );
  }

  // What a hold's end does with its event by how it stands: an owed one waits
  // for the answer past the hold that lets it go.
  private readonly atEnd: Readonly<Record<EventHold, (held: Held) => void>> = {
    held: (held) => this.armEnd(held),
    owed: () => {},
    over: (held) => this.leave(held),
  };

  private holdNow(event: HeldEvent): EventHold {
    return eventHoldAt(
      event,
      DAEMON_EVENT_HOLD_S,
      instantAt(this.clock),
      "request",
    );
  }

  private leave(held: Held): void {
    held.cancelEnd();
    this.state = "empty";
    this.left();
  }
}

// The kinds of daemon event that recur, each held per subject.
type RecurringKind = Exclude<DaemonEventKind, "renderer-ended" | "act-failed">;

// A subject whose event is held: how many times it recurred since, and the
// latest occurrence, which is the one shown when none recurred.
interface Subject<R, K extends RecurringKind> {
  readonly slot: HeldSlot<K>;
  recurred: number;
  latest: R;
}

// [LAW:single-enforcer] The daemon's events of one kind that recur, one held
// per subject (a task that threw, a pipe event's words) so one never stands
// for another. An occurrence while its subject is held is counted, so a flood
// moves no bar; when the slot lets go, the latest counted is held afresh with
// the count, and with none counted the subject leaves every bar.
export class RecurringEvents<R, K extends RecurringKind> {
  // [LAW:one-source-of-truth] A subject is here exactly while it is held, so
  // one whose event could not be built is shown again as a first one.
  private readonly subjects = new Map<string, Subject<R, K>>();
  private closed = false;

  constructor(
    private readonly clock: Pick<Timekeeper, "now" | "after">,
    private readonly kind: K,
    // What an occurrence is about: the subject it is counted against.
    private readonly about: (occurrence: R) => string,
    // [LAW:single-enforcer] The event an occurrence is held as, `more` times
    // since its subject was last shown, stamped `at` the instant it is shown,
    // where its hold runs from.
    private readonly shown: (
      occurrence: R,
      more: number,
      at: Instant,
    ) => HeldEvent,
    // Hears each change in what is held.
    private readonly changed: () => void,
  ) {}

  // [LAW:no-ambient-temporal-coupling] Past the owner's close no bar can show
  // an event, so a closed family takes none, as a disposed slot takes none.
  occur(occurrence: R): void {
    if (this.closed) return;
    const about = this.about(occurrence);
    const subject = this.subjects.get(about);
    if (subject === undefined) return this.show(about, occurrence, 0);
    subject.recurred++;
    subject.latest = occurrence;
  }

  held(): Array<Shown<K>> {
    return [...this.subjects.values()].flatMap(({ slot }) => slot.held());
  }

  // Whether `shown` marked its subject's held event. A frame can carry an
  // event whose subject has since left: nothing holds it to mark.
  answer(shown: Shown<K>): boolean {
    return this.subjects.get(shown.about)?.slot.answer(shown) ?? false;
  }

  // Each subject lets go as at any slot's disposal: what recurred is still
  // built into its event, so what building one says (a task's throws are
  // logged with their count) is said at the close, and nothing holds it.
  dispose(): void {
    this.closed = true;
    for (const { slot } of this.subjects.values()) slot.dispose();
  }

  private show(about: string, occurrence: R, more: number): void {
    const event = this.shown(occurrence, more, instantAt(this.clock));
    if (this.closed) return;
    const subject: Subject<R, K> = {
      slot: HeldSlot.about(this.clock, this.kind, about, () =>
        this.left(about, subject),
      ),
      recurred: 0,
      latest: occurrence,
    };
    this.subjects.set(about, subject);
    subject.slot.hold(event);
    this.changed();
  }

  // With none counted since it was shown, the subject leaves every bar.
  private left(about: string, subject: Subject<R, K>): void {
    if (subject.recurred > 0)
      return this.show(about, subject.latest, subject.recurred);
    this.subjects.delete(about);
    this.changed();
  }
}
