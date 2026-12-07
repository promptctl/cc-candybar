// [LAW:one-type-per-behavior] The one holder of a per-session file: the
// session book and a renderer profile's picks and history are each a map
// of sessions, read once from its file, changed by what its owner takes, and
// saved whole. Only the value each session holds
// and the storage differ, so each is an instance of this.

import type { SessionId } from "./foundations/session-id.js";
import { writeBase } from "./state-file.js";
import {
  nothingLoaded,
  type SessionFileStorage,
} from "./session-state-file.js";
import { asError } from "../utils/atomic-write.js";
import type {
  Found,
  StoreReport,
  StoreStanding,
} from "./foundations/stored-file.js";

// What a failed write came to, as the same thing every time its cause is: a
// system error's code, or the message of an error that has none.
const causeOf = (error: Error): string =>
  (error as NodeJS.ErrnoException).code ?? error.message;

// [LAW:types-are-the-program] One thing a turn did to a session: its value
// written, or null to drop it.
export interface HeldChange<V> {
  readonly kind: "put";
  readonly key: SessionId;
  readonly value: V | null;
}

// [LAW:no-ambient-temporal-coupling] Saved to only while open. Before the
// load a save would land over a file nobody has read; after the close, over
// the file a next daemon has taken up; and a file that did not read and
// could not be set aside is never saved over at all. What is taken outside
// the open phase stays in memory, and nothing reads it before the load.
type Phase = "unread" | "open" | "refused" | "closed";

export class HeldFile<V> {
  private held = new Map<SessionId, V>();
  private phase: Phase = "unread";
  // [LAW:no-ambient-temporal-coupling] What is taken before the load, replayed
  // over the file's sessions as it loads: a put and a drop each run one
  // way, whenever they come.
  private early: Array<HeldChange<V>> = [];
  // [LAW:one-source-of-truth] Whether the storage is yet to be handed the map
  // as it stands: set by every change, cleared once a save is made. Whether a
  // write handed over lands is the storage's, and it tells us. A write it
  // refuses is not owed again until the next change or the close, since a
  // timer retrying a disk that keeps refusing is load for nothing.
  private owed = false;

  constructor(
    // The store, as the bar names it.
    private readonly store: string,
    private readonly storage: SessionFileStorage<V>,
    // [LAW:no-silent-failure] Told after every write the storage makes: why
    // the file is behind what is held, or that it is not. The one way a
    // failed write behind reaches the bar.
    told: (standing: StoreStanding) => void,
    // Whether a value put is the one the session holds, which makes the put
    // no change: nothing is written for it.
    private readonly same: (held: V, put: V) => boolean = Object.is,
  ) {
    // [LAW:one-source-of-truth] The file's standing is held here, once: it is
    // told when it changes, and a failure is the same standing while its
    // cause is. The message is not the cause of a system error: a failed
    // write's names a staged file unique to the attempt, so the code is.
    // [LAW:one-source-of-truth] The storage decides which sessions there are.
    // One it removed is held no longer, and nothing here drops one for being
    // many: holding it would write it back with the next save, and a bound
    // here would be a second answer to whether a session exists.
    storage.evicted((session) => this.held.delete(session));
    let cause: string | null = null;
    storage.landed((landed) => {
      const now = landed.ok ? null : causeOf(landed.error);
      if (now === cause) return;
      cause = now;
      told({
        store,
        file: storage.file,
        behind: landed.ok ? null : landed.error,
      });
    });
  }

  // [LAW:single-enforcer] Read once. A file that did not read is set aside by
  // the rule every state file keeps, before anything is written. What was
  // taken before the load is newer than anything the file holds, so it is
  // taken over the file's sessions, and saved, so a save made before the load
  // never lands without them. Returns what the store found.
  load(): { readonly report: StoreReport } {
    if (this.phase !== "unread")
      throw new Error(`${this.store} is loaded twice`);
    const observed = this.storage.observe();
    const { current, setAside } = writeBase(observed, nothingLoaded<V>());
    let found: Found;
    if (setAside !== null)
      try {
        found = {
          kind: "set-aside",
          reason: setAside.reason,
          to: this.storage.setAside(setAside.file).to,
        };
      } catch (e) {
        found = {
          kind: "refused",
          reason: setAside.reason,
          error: asError(e).message,
        };
      }
    else
      found =
        observed.source === null
          ? { kind: "absent" }
          : {
              kind: "read",
              sessions: current.sessions.size,
              dropped: current.dropped,
            };
    this.held = new Map(current.sessions);
    this.phase = found.kind === "refused" ? "refused" : "open";
    const early = this.early;
    this.early = [];
    this.take(early);
    return { report: { store: this.store, file: this.storage.file, found } };
  }

  // A turn's changes, in the order it made them, then one save: one write
  // per store per turn, and none for a turn that changed nothing held.
  take(changes: ReadonlyArray<HeldChange<V>>): void {
    if (this.phase === "unread") {
      this.early.push(...changes);
      return;
    }
    for (const { key, value } of changes)
      if (!this.holds(key, value) && this.put(key, value)) this.owed = true;
    if (this.owed) this.save();
  }

  // Whether the session is held, as far as is known: before the load nothing
  // of the file is.
  has(key: SessionId): boolean {
    return this.held.has(key);
  }

  get(key: SessionId): V | undefined {
    return this.entries().get(key);
  }

  // The sessions as they stand.
  entries(): ReadonlyMap<SessionId, V> {
    if (this.phase === "unread")
      throw new Error(`${this.store} is read before its load`);
    return this.held;
  }

  // [LAW:no-ambient-temporal-coupling] The daemon's close: what the storage
  // is still owed is handed over now, what is pending lands, and what is
  // taken after it stays in memory.
  // A save that throws rejects the close.
  async close(): Promise<void> {
    try {
      if (this.owed) this.save();
    } finally {
      this.phase = "closed";
    }
    await this.storage.flush();
  }

  // False when nothing changed: a drop of a session it does not hold.
  private put(key: SessionId, value: V | null): boolean {
    if (value === null) return this.held.delete(key);
    this.held.set(key, value);
    return true;
  }

  private holds(key: SessionId, value: V | null): boolean {
    const held = this.held.get(key);
    return value !== null && held !== undefined && this.same(held, value);
  }

  private save(): void {
    if (this.phase !== "open") return;
    this.storage.save(this.held);
    this.owed = false;
  }
}
