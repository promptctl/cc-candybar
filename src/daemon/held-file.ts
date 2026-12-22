// [LAW:single-enforcer] The host's holder of the session book's file: a map of
// sessions, read once from its file, changed by what its owner takes, and each
// session written as it changes. A renderer's stores hold no such map: their
// sessions are read when one is handed to a renderer
// (src/daemon/session-stores.ts).

import type { SessionId } from "./foundations/session-id.js";
import {
  toldStanding,
  type ListedSessionFileStorage,
} from "./session-state-file.js";
import type {
  Found,
  StoreReport,
  StoreStanding,
} from "./foundations/stored-file.js";

// [LAW:types-are-the-program] One thing a turn did to a session: its value
// written, or null to drop it.
export interface HeldChange<V> {
  readonly kind: "put";
  readonly key: SessionId;
  readonly value: V | null;
}

// [LAW:no-ambient-temporal-coupling] Written to only while open. Before the
// load a write would land over a file nobody has read; after the close, over
// the file a next daemon has taken up; and files that could not be listed
// are never written over at all. What is taken outside the open phase stays
// in memory, and nothing reads it before the load.
type Phase = "unread" | "open" | "refused" | "closed";

export class HeldFile<V> {
  private held = new Map<SessionId, V>();
  private phase: Phase = "unread";
  // [LAW:no-ambient-temporal-coupling] What is taken before the load, replayed
  // over the file's sessions as it loads: a put and a drop each run one
  // way, whenever they come.
  private early: Array<HeldChange<V>> = [];

  constructor(
    // The store, as the bar names it.
    private readonly store: string,
    private readonly storage: ListedSessionFileStorage<V>,
    // [LAW:no-silent-failure] Told after every write the storage makes: why
    // the file is behind what is held, or that it is not. The one way a
    // failed write behind reaches the bar.
    told: (standing: StoreStanding) => void,
    // Whether a value put is the one the session holds, which makes the put
    // no change: nothing is written for it.
    private readonly same: (held: V, put: V) => boolean = Object.is,
  ) {
    // [LAW:one-source-of-truth] The storage decides which sessions there are.
    // One it removed is held no longer, and nothing here drops one for being
    // many: holding it would write it back with the next change, and a bound
    // here would be a second answer to whether a session exists.
    storage.evicted((session) => this.held.delete(session));
    toldStanding(store, storage, told);
  }

  // [LAW:single-enforcer] Read once. What was taken before the load is newer
  // than anything the file holds, so it is taken over the file's sessions,
  // and written, so a write made before the load never lands without them.
  // Returns what the store found.
  load(): { readonly report: StoreReport } {
    if (this.phase !== "unread")
      throw new Error(`${this.store} is loaded twice`);
    const { sessions, found } = this.storage.observe();
    this.held = new Map(sessions);
    this.phase = found.kind === "refused" ? "refused" : "open";
    const early = this.early;
    this.early = [];
    this.take(early);
    const counted: Found =
      found.kind === "read" ? { ...found, sessions: sessions.size } : found;
    return {
      report: { store: this.store, file: this.storage.file, found: counted },
    };
  }

  // A turn's changes, in the order it made them: each session that changed
  // is written, and none for a turn that changed nothing held.
  take(changes: ReadonlyArray<HeldChange<V>>): void {
    if (this.phase === "unread") {
      this.early.push(...changes);
      return;
    }
    for (const { key, value } of changes)
      if (
        !this.holds(key, value) &&
        this.put(key, value) &&
        this.phase === "open"
      )
        this.storage.put(key, value);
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

  flush(): Promise<void> {
    return this.storage.flush();
  }

  // [LAW:no-ambient-temporal-coupling] The daemon's close: what is pending
  // lands, and what is taken after it stays in memory.
  async close(): Promise<void> {
    this.phase = "closed";
    await this.flush();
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
}
