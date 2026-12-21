import { failed, PENDING, type Outcome } from "./outcome";
import type {
  RefreshLedger,
  RefreshTrigger,
  Refreshes,
  SourceRecord,
  SourceScope,
} from "./refresh-ledger";
import { elapsedMs, type Timekeeper } from "../time";
import { forKey, type CommandReferences, type Release } from "./references";
import { Period, periodOf, type Every } from "./period";
import {
  answerPending,
  currentOf,
  renew,
  settle,
  settledLane,
  unread,
  type Lane,
  type Readable,
} from "./reading";

// A source whose entries arm no watch of their own.
export const NO_WATCH = (): Release => () => {};

// Ends one supersede of a key. The last of a key's outstanding supersedes to
// resume starts its one fresh read. Calling it again does nothing.
export type Resume = () => void;

// [LAW:verifiable-goals] What a source has done since the daemon started, as
// its owner reports it: how many entries it keeps, and its record in the
// ledger — its refreshes by trigger, its failures, its last refresh's length.
export interface SourceStats extends Omit<SourceRecord, "name" | "scope"> {
  readonly entries: number;
}

// A keyed source's stats add the entries a home references — the ones its period
// visits.
export interface KeyedSourceStats extends SourceStats {
  readonly referenced: number;
}

// [LAW:one-type-per-behavior] Everything one keyed source varies by, as data:
// a tmux pane's session name and a plugin's session file are instances.
export interface KeyedSourceSpec<I, T> {
  // Names the source in its reference keys, its refresh events and its record.
  readonly name: string;
  readonly scope: SourceScope;
  // The read's identity: two inputs with one key are one reading.
  readonly keyOf: (input: I) => string;
  // The entry's logfmt fields: what it reads, which names its refresh task
  // and its refresh events. An event adds how many homes share the entry.
  readonly fields: (input: I) => string;
  // [LAW:no-ambient-temporal-coupling] The read is handed its flight's
  // signal, aborted when the flight is abandoned (a supersede, a drop), so
  // a program a read started does not outlive the entry that asked for it.
  // It is handed what asked for it too, for a read whose owners each record
  // their own refresh under that trigger.
  readonly read: (
    input: I,
    signal: AbortSignal,
    by: RefreshTrigger,
  ) => Promise<Outcome<T>>;
  // [LAW:types-are-the-program] The entry's refresh, as data of its input: a
  // period, on which a referenced entry is read again and which a reference's return
  // resumes; or none (`null`), when only a change reads an entry again, and
  // a reference's return to a kept entry re-reads it once.
  readonly every: (input: I) => Every | null;
  // What else reads an entry again, armed for the entry's life: a watch on
  // what the input names, whose `changed` reads the entry as `changed` does;
  // a source whose entries are read again only by its period or its owner's
  // own `changed` arms nothing (`NO_WATCH`).
  readonly watch: (input: I, changed: () => void) => Release;
  // How many entries nothing references are kept, least recently read first out.
  readonly maxEntries: number;
  readonly ledger: RefreshLedger;
  // The triggers whose clean refresh writes its line
  // (SourceDeclaration.lines): every one (`REFRESH_TRIGGERS`) for a source
  // whose each read is news.
  readonly lines: readonly RefreshTrigger[];
  // [LAW:effects-at-boundaries] Times each refresh, runs it, and arms each
  // entry's period.
  readonly clock: Pick<Timekeeper, "monotonic" | "after" | "detach">;
}

interface Entry<I, T> extends Readable<T> {
  readonly key: string;
  readonly input: I;
  // [LAW:one-source-of-truth] The name its refresh runs under, from its period's
  // tick or any other trigger: one entry's throws are one error.
  readonly task: string;
  readonly revisit: Revisit;
  // Ends the entry's watch, with the entry.
  unwatch: Release;
  references: number;
  // The read whose answer will be stored, or none out, as its abort: a read
  // superseded or dropped is aborted, finds another flight here and stores
  // nothing.
  flight: AbortController | null;
  // A change heard since the stored read began: one re-read is owed, run
  // once the entry is referenced and no read is out.
  changed: boolean;
  // Supersedes of this key not resumed yet. While any is out, every trigger
  // is held back.
  superseding: number;
}

// [LAW:single-enforcer] The one owner of a keyed source's reads
// (brandon-unfiled-3248.8ro6, step 1). A read never refreshes: it takes the
// stored value as it stands. The stored value is
// refreshed by the entry's period, which runs only while a home references the
// entry, or by a change; the LRU bounds the entries nobody references.
//
// What a trigger does while a read is out is decided by its kind, one rule
// for every source (SOURCES-AND-FRAMES.md, "Refresh"): a first read or a tick
// ASKS for a reading, and shares the one in flight, which answers it; a
// change says the world moved since the read began, so it queues exactly one
// re-read after it and the last change always lands; a supersede says the
// daemon itself changed what the key reads, so the read in flight is
// abandoned, the value is pending, and the key reads again only once every
// supersede of it has resumed.
export class KeyedSource<I, T> {
  private readonly entries = new Map<string, Entry<I, T>>();
  private readonly refreshes: Refreshes<RefreshTrigger>;
  private closed = false;

  constructor(private readonly spec: KeyedSourceSpec<I, T>) {
    // [LAW:types-are-the-program] exception: whether an entry has a period
    // is its input's (`every`), so the handle is typed for every keyed
    // trigger, and a source none of whose entries has one records no period.
    this.refreshes = spec.ledger.declare({
      name: spec.name,
      scope: spec.scope,
      refresh: ["first", "period", "change", "supersede"],
      lines: spec.lines,
    });
  }

  // [LAW:single-enforcer] The one way into an entry: `references` takes it — the
  // home references it until a declaration of the home's takes it no more, or the
  // home is disposed, which keeps the entry for its next reference — and the lane
  // reads it as it stands, taking nothing. A key never read
  // is created pending and read once, its first refresh.
  //
  // [LAW:no-silent-failure] A read that fails is the reading its lane carries,
  // and a refresh that throws past it is its clock task's, which every bar
  // shows, so its caller reports none. A declaration that THROWS is a bug
  // neither saw, reported by the session's declaration (declareLanes).
  declare(commands: CommandReferences, input: I): Lane<T> {
    // [LAW:single-enforcer] A closed source builds no entry: one declared
    // after close (a render that was mid-wait) would be referenced, and its period
    // re-arms after every read with no close left to end it.
    if (this.closed)
      return settledLane(failed(`${this.spec.name} closed`, "read"));
    const key = this.spec.keyOf(input);
    // [LAW:no-ambient-temporal-coupling] A first frame may use a shared
    // reading without acquiring the key and triggering its first or owed read.
    const reference = `${this.spec.name}:${key}`;
    const references = forKey(commands, reference);
    if (references === "cached") {
      const entry = this.entries.get(key);
      return { current: () => (entry ? currentOf(entry) : PENDING) };
    }
    const entry = this.touched(key) ?? this.firstRead(this.created(key, input));
    references.take(reference, () => this.reference(entry));
    return { current: () => currentOf(entry) };
  }

  // [LAW:one-source-of-truth] The one supersede rule (SOURCES-AND-FRAMES.md):
  // the daemon itself is changing what this key reads (a click's move). The
  // value is pending and the read in flight is abandoned, so no
  // draw after the click shows the value from before it. Every trigger of the
  // key is held back until every supersede of it has resumed, so no read
  // during the move stores the world from before it; the last resume starts
  // one fresh read. A key never read is created for it, and its first read is
  // that resume's.
  supersede(input: I): Resume {
    if (this.closed) return () => {};
    const key = this.spec.keyOf(input);
    const entry = this.touched(key) ?? this.created(key, input);
    entry.superseding++;
    renew(entry);
    this.abandon(entry);
    entry.changed = false;
    this.evict();
    let resumed = false;
    return () => {
      if (resumed) return;
      resumed = true;
      entry.superseding--;
      // A dropped entry has nothing left to read for.
      if (this.entries.get(entry.key) === entry)
        this.refresh(entry, "supersede");
    };
  }

  // The world changed under every referenced entry `affected` names (a watched file
  // was written): each is read again, after the read in flight when one is
  // out. An entry nobody references is read when a reference returns to it.
  changed(affected: (input: I) => boolean): void {
    for (const entry of this.entries.values()) {
      if (affected(entry.input)) this.heard(entry);
    }
  }

  // [LAW:single-enforcer] The one rule for a change under an entry, whether
  // the owner's or the entry's own watch reports it: the entry owes a re-read
  // (`owed`). One nobody references keeps the debt for its reference's return, so a
  // session back from idle never draws a write it missed while away.
  private heard(entry: Entry<I, T>): void {
    entry.changed = true;
    this.owed(entry);
  }

  // [LAW:no-ambient-temporal-coupling] The one place an owed change is read:
  // whichever of a change, a landing or a reference's return finds the entry referenced
  // and idle starts it, and starting any read pays the debt.
  private owed(entry: Entry<I, T>): void {
    if (entry.changed && entry.references > 0 && entry.flight === null)
      this.refresh(entry, "change");
  }

  // Whether some home references an entry `match` names now.
  isReferenced(match: (input: I) => boolean): boolean {
    for (const entry of this.entries.values()) {
      if (entry.references > 0 && match(entry.input)) return true;
    }
    return false;
  }

  stats(): KeyedSourceStats {
    let referenced = 0;
    for (const entry of this.entries.values())
      if (entry.references > 0) referenced++;
    const { refreshes, failures, abandoned, lastMs } = this.refreshes.record();
    return {
      entries: this.entries.size,
      referenced,
      refreshes,
      failures,
      abandoned,
      lastMs,
    };
  }

  // Ends every entry's period: a referenced entry's period re-arms on every landing,
  // so an owner that is not closed keeps its timers for good.
  close(): void {
    this.closed = true;
    for (const entry of [...this.entries.values()]) this.drop(entry);
  }

  // LRU touch: re-inserting moves the entry to the newest end.
  private touched(key: string): Entry<I, T> | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  // In place before any read, so a read's answer finds its entry stored.
  private created(key: string, input: I): Entry<I, T> {
    const task = `${this.spec.name} refresh ${this.spec.fields(input)}`;
    const entry: Entry<I, T> = {
      key,
      input,
      task,
      reading: unread(),
      references: 0,
      flight: null,
      changed: false,
      superseding: 0,
      revisit: revisitOf(this.spec.every(input), this.spec.clock, {
        task,
        period: () => this.refresh(entry, "period"),
        referenceReturned: () => this.refresh(entry, "change"),
      }),
      unwatch: () => {},
    };
    this.entries.set(key, entry);
    // Armed once the entry is stored, so a change it reports at once finds
    // its entry; armed before the first read, so a change during that read
    // queues the re-read it means.
    entry.unwatch = this.spec.watch(input, () => this.heard(entry));
    return entry;
  }

  private firstRead(entry: Entry<I, T>): Entry<I, T> {
    this.refresh(entry, "first");
    return entry;
  }

  private refresh(entry: Entry<I, T>, by: RefreshTrigger): void {
    // [LAW:no-ambient-temporal-coupling] Held back while a supersede is out:
    // its last resume starts the one read that answers this trigger too.
    if (entry.superseding > 0) return;
    if (entry.flight !== null) {
      // [LAW:dataflow-not-control-flow] The trigger's kind is the one branch:
      // a change queues one re-read, a first read or a tick shares the read.
      entry.changed ||= by === "change";
      return;
    }
    // A read starting now reads the world as it is now, so it answers every
    // change heard before it.
    entry.changed = false;
    const flight = new AbortController();
    entry.flight = flight;
    const startedAt = this.spec.clock.monotonic();
    // [LAW:no-silent-failure] What the refresh throws past its read is the
    // clock's to report, on every bar.
    this.spec.clock.detach(entry.task, async () => {
      const outcome = await attempt(() =>
        this.spec.read(entry.input, flight.signal, by),
      );
      const ms = elapsedMs(this.spec.clock, startedAt);
      // [LAW:no-silent-failure] A read the owner abandoned (a supersede, a
      // drop) was told to stop, so what it answers is the owner's doing,
      // never a failure the source met: it is an event and a count of its
      // own, not a refresh, and it stores nothing.
      if (flight.signal.aborted) {
        this.refreshes.abandoned(this.eventFields(entry), by, ms);
        return;
      }
      // The flight that answered is the entry's: every path that replaces
      // one (a supersede, a drop) aborts it first, so a read not aborted
      // is the one whose answer is stored, however its record ends.
      try {
        this.refreshes.recorded(this.eventFields(entry), by, outcome, ms);
      } finally {
        this.store(entry, outcome);
      }
    });
  }

  private eventFields(entry: Entry<I, T>): string {
    return `${this.spec.fields(entry.input)} sharedBy=${entry.references}`;
  }

  private store(entry: Entry<I, T>, outcome: Outcome<T>): void {
    entry.flight = null;
    // [LAW:no-ambient-temporal-coupling] The revisit lands and a queued
    // change re-reads however the settle ends, so a referenced entry is always
    // visited again and the last change always lands.
    try {
      settle(entry, outcome);
    } finally {
      entry.revisit.landed(outcome);
      this.owed(entry);
    }
  }

  private reference(entry: Entry<I, T>): Release {
    entry.references++;
    entry.revisit.setReferenced(true);
    this.owed(entry);
    this.evict();
    return () => {
      entry.references--;
      entry.revisit.setReferenced(entry.references > 0);
      this.evict();
    };
  }

  // A referenced entry is never evicted, so referenced entries are bounded by their
  // readers (the render cache's budget).
  // [LAW:single-enforcer] Run by every claim that can add an entry (a reference, a
  // supersede) and by every release, so an entry over the bound is dropped
  // the moment nobody references it. An entry mid-supersede is kept like a referenced
  // one: dropped, a reference returning during the move would read the world
  // from before it.
  private evict(): void {
    for (const entry of [...this.entries.values()]) {
      if (this.entries.size <= this.spec.maxEntries) return;
      if (entry.references === 0 && entry.superseding === 0) this.drop(entry);
    }
  }

  private drop(entry: Entry<I, T>): void {
    this.entries.delete(entry.key);
    this.abandon(entry);
    entry.unwatch();
    entry.revisit.dispose();
    answerPending(entry, failed(`${this.spec.name} entry dropped`, "read"));
  }

  // The read out, if one is, stores nothing and is told to stop.
  private abandon(entry: Entry<I, T>): void {
    const flight = entry.flight;
    entry.flight = null;
    flight?.abort(new Error(`${this.spec.name} read abandoned`));
  }
}

// What visits a kept entry again, by the source's refresh. The reference path is
// one for both (`reference`): a period resumes where it left off, and a source with
// no period re-reads.
interface Revisit {
  landed(outcome: Outcome<unknown>): void;
  setReferenced(referenced: boolean): void;
  dispose(): void;
}

function revisitOf(
  every: Every | null,
  clock: Pick<Timekeeper, "monotonic" | "after" | "detach">,
  read: {
    readonly task: string;
    readonly period: () => void;
    readonly referenceReturned: () => void;
  },
): Revisit {
  if (every === null) return new ReferenceReturn(read.referenceReturned);
  const period = new Period(read.task, read.period, clock);
  return {
    landed: (outcome) => period.landed(periodOf(every, outcome)),
    setReferenced: (referenced) => period.setReferenced(referenced),
    dispose: () => period.dispose(),
  };
}

// [LAW:no-ambient-temporal-coupling] A source with no period: nothing visits
// an entry while nobody references it, so a file written while a session was away
// would never reach its bar. A reference's return to an entry that has answered
// re-reads it once, and the entry keeps its value while that read is out — a
// session back from idle draws its last value while it is re-read. An entry
// never answered has its first read out already.
class ReferenceReturn implements Revisit {
  private state: "released" | "referenced" | "disposed" = "released";
  private answered = false;

  constructor(private readonly reread: () => void) {}

  landed(): void {
    this.answered = true;
  }

  setReferenced(referenced: boolean): void {
    if (this.state === "disposed") return;
    const returned = referenced && this.state === "released" && this.answered;
    this.state = referenced ? "referenced" : "released";
    if (returned) this.reread();
  }

  dispose(): void {
    this.state = "disposed";
  }
}

// [LAW:no-silent-failure] A read that throws, at once or later, is a bug its
// owner reports as the read's failure: the refresh still lands, so the entry
// is visited again rather than stalled.
function attempt<T>(read: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
  const threw = (e: unknown): Outcome<T> =>
    failed(`read threw: ${String(e)}`, "read");
  try {
    return read().catch(threw);
  } catch (e) {
    return Promise.resolve(threw(e));
  }
}
