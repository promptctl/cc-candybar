import { quietLogger, type DaemonLogger } from "../utils/logger";
import { asError } from "../utils/atomic-write";
import { sessionKeyed, type SessionId } from "./foundations/session-id";
import { elapsedMs, type Timekeeper } from "../time";
import { ok, type Asked } from "../utils/outcome";
import { isPlainObject } from "../config/loader/validate-core";
import {
  parseSessionPicks,
  withoutRetiredKeys,
  type SessionPicks,
} from "../renderer-interface/stored-state";
import { stateFile, type StateObservation } from "./state-file";
import { setAside, type FileRetirement } from "./file-rewrites";
import type { SessionDisk, Wrote } from "./session-dirs";
import { SESSION_FILES } from "./foundations/session-files";
import {
  LANDED,
  Landings,
  type Dropped,
  type Kept,
  type Landed,
} from "./foundations/stored-file";
export type { SessionPicks } from "../renderer-interface/stored-state";

// [LAW:one-type-per-behavior] What one per-session file holds: the name its
// log lines say, the file it is in a session's directory, each session's
// value as the file keeps it, and as a load parses it back, or why not, read
// after "its value". A value the parse keeps can still give up parts this
// build reads nothing of, each named in what the load dropped.
export interface SessionFileKind<V> {
  readonly name: string;
  readonly file: string;
  readonly record: (value: V) => unknown;
  readonly parse: (value: unknown) => Asked<Kept<V>>;
}

// What a per-session file's load holds: its sessions, oldest first, and what
// it dropped of what the file held.
export interface Loaded<V> {
  readonly sessions: ReadonlyMap<SessionId, V>;
  readonly dropped: readonly Dropped[];
}

export const nothingLoaded = <V>(): Loaded<V> => ({
  sessions: new Map(),
  dropped: [],
});

// [LAW:locality-or-seam] Where one per-session file's sessions are kept: its
// file, or nowhere. Its holder (src/daemon/held-file.ts) decides what a read
// means; persistence is the storage's.
export interface SessionFileStorage<V> {
  // Where it is kept, as the bar names it.
  readonly file: string;
  // The file's read, by the rule every state file keeps (state-file.ts).
  observe(): StateObservation<Loaded<V>>;
  // Sets aside the file a read named as unread (`setAside` in
  // file-rewrites.ts), and says where it went.
  setAside(file: string): FileRetirement;
  // Hears each session the storage's own bound removed, so its holder stops
  // holding what the disk no longer does.
  evicted(listener: (session: SessionId) => void): void;
  // The session had a request: what is kept of it is not idle, whenever its
  // place next reaches the file.
  heard(session: SessionId): void;
  // The sessions as they stand, oldest first. The storage keeps its own copy
  // until the write behind lands, so the owner may go on changing its map;
  // the file keeps their order. A write that fails does not throw: it is told
  // through `landed`, and the snapshot stays pending for the next save or
  // flush.
  save(snapshot: ReadonlyMap<SessionId, V>): void;
  // [LAW:no-silent-failure] Hears what each write came to, landed or not,
  // when it is known: a write behind has no caller to throw into.
  landed(listener: (landed: Landed) => void): void;
  // What is pending lands now; rejects with the error of a write that fails.
  flush(): Promise<void>;
}

// [LAW:dataflow-not-control-flow] Kept nowhere: it reads as absent and
// writes nothing, so a daemon that keeps no files (the page) runs the same
// path.
export const ephemeralSessionFile = <V>(): SessionFileStorage<V> => ({
  file: "(kept nowhere)",
  observe: () => ({ result: ok(nothingLoaded<V>()), paths: [], source: null }),
  setAside: () => {
    throw new Error("a file kept nowhere always reads");
  },
  evicted: () => {},
  heard: () => {},
  save: () => {},
  landed: () => {},
  flush: async () => {},
});

// The session picks' file uses the same value shape as a renderer profile,
// less the picks nothing reads now.
export const SESSION_STATE_FILE: SessionFileKind<SessionPicks> = {
  name: "session-state",
  file: SESSION_FILES.state,
  record: (kv) => kv,
  parse: (value) => {
    const picks = parseSessionPicks(value);
    return picks.kind === "ok" ? withoutRetiredKeys(picks.value) : picks;
  },
};

// [LAW:single-enforcer] The parse of every per-session file, keyed by session
// id: each key crosses the session-id checkpoint and each value the kind's
// parse, and an entry either refuses is named and dropped alone, so the
// store never hydrates from a half-written or hand-edited entry. What did
// not read as a whole is state-file's to classify.
export const sessionsOf =
  <V>(kind: Pick<SessionFileKind<V>, "parse">) =>
  (doc: unknown): Asked<Loaded<V>> => {
    if (!isPlainObject(doc))
      return { kind: "failed", reason: "is not an object keyed by session" };
    const sessions = new Map<SessionId, V>();
    const dropped: Dropped[] = [];
    const keyed = sessionKeyed(doc, (key, problem) =>
      dropped.push({ session: key, part: null, why: `session id ${problem}` }),
    );
    for (const [id, value] of keyed) {
      const entry = kind.parse(value);
      if (entry.kind === "failed")
        dropped.push({
          session: id,
          part: null,
          why: `its value ${entry.reason}`,
        });
      else {
        sessions.set(id, entry.value.value);
        for (const part of entry.value.dropped)
          dropped.push({ session: id, ...part });
      }
    }
    return ok({ sessions, dropped });
  };

// [LAW:effects-at-boundaries] A per-session file as the disk holds it: read
// through the one rule, a file that did not read renamed aside.
export function sessionFileOnDisk<V>(
  kind: Pick<SessionFileKind<V>, "parse">,
  filePath: string,
): Pick<SessionFileStorage<V>, "file" | "observe" | "setAside"> {
  const file = stateFile([filePath], nothingLoaded<V>(), sessionsOf(kind));
  return {
    file: filePath,
    observe: file.observe,
    setAside,
  };
}

// [LAW:single-enforcer] The debounce and the ordering of every per-session
// file written behind. Its owner calls save() on every change; this coalesces
// the bursty 22-session × 1 Hz write load into at most one write per window.
export class SessionFile<V> implements SessionFileStorage<V> {
  readonly file: string;
  // What clears the debounce timer while one is armed.
  private clearTimer: (() => void) | null = null;
  // [LAW:one-source-of-truth] State not yet written: cleared only once its
  // write lands, so a disk that refuses leaves it for the next write.
  private pending: ReadonlyMap<SessionId, V> | null = null;
  // [LAW:no-ambient-temporal-coupling] Every write joins the end of this
  // chain, so writes land in the order they began and none overtakes
  // another: older state still on its way never lands over newer.
  private written: Promise<void> = Promise.resolve();
  // The write queued behind the one in flight and not yet begun.
  private waiting: Promise<Landed> | null = null;
  private readonly landings = new Landings();

  constructor(
    private readonly name: string,
    private readonly disk: SessionDisk<V>,
    // [LAW:effects-at-boundaries] The machine's clock: the debounce and the
    // timings the write logs are real time, as the disk is.
    private readonly clock: Pick<Timekeeper, "after" | "monotonic">,
    private readonly debounceMs: number = 500,
    // [LAW:locality-or-seam] Logging is injected, not hard-wired to
    // daemon.log: the daemon passes its log, every other caller stays quiet.
    private readonly logger: DaemonLogger = quietLogger,
  ) {
    this.file = disk.file;
  }

  observe(): StateObservation<Loaded<V>> {
    return this.disk.observe();
  }

  setAside(file: string): FileRetirement {
    return this.disk.setAside(file);
  }

  evicted(listener: (session: SessionId) => void): void {
    this.disk.evicted(listener);
  }

  heard(session: SessionId): void {
    this.disk.heard(session);
  }

  landed(listener: (landed: Landed) => void): void {
    this.landings.listen(listener);
  }

  save(snapshot: ReadonlyMap<SessionId, V>): void {
    // [LAW:no-ambient-temporal-coupling] A copy of its own: the landing
    // clears what is pending only if it is the copy that write began with,
    // and an owner's map that moved while the write was on its way is a new
    // copy, so it stays pending.
    this.pending = new Map(snapshot);
    this.schedule();
  }

  // One debounce window at a time: the saves inside it coalesce into the
  // write it ends with.
  private schedule(): void {
    if (this.clearTimer !== null) return;
    this.clearTimer = this.clock.after(
      `${this.name} write`,
      this.debounceMs,
      async () => {
        this.clearTimer = null;
        await this.write();
      },
      { unref: true },
    );
  }

  // Joins a write of what is pending to the chain. At most one write waits
  // behind the one in flight, since it writes whatever is pending when it
  // begins: a stalled disk queues one write, not one per window.
  private write(): Promise<Landed> {
    if (this.waiting === null) {
      const waiting = this.written.then(() => {
        this.waiting = null;
        return this.land();
      });
      this.waiting = waiting;
      // [LAW:no-silent-failure] The chain settles whatever a write did, so no
      // write's failure stops the next; the write's own promise keeps it.
      this.written = waiting.then(
        () => {},
        () => {},
      );
    }
    return this.waiting;
  }

  // [LAW:effects-at-boundaries] The debounced write takes its disk writes off
  // the daemon's one thread: the bytes are written through the thread pool,
  // and so is the rename that publishes them. A rename is a journaled
  // metadata op, and on a busy disk it waits on the journal like any write:
  // run synchronously here it held every bar and click for 180 ms on a CI
  // runner, past every client's reply budget.
  // [LAW:no-silent-failure] A write that fails says so and is a value; the
  // next write still runs.
  private async land(): Promise<Landed> {
    // An earlier write in the chain may have landed this snapshot already.
    const snapshot = this.pending;
    if (snapshot === null) return LANDED;
    const started = this.clock.monotonic();
    let wrote: Wrote;
    let heldMs: number;
    try {
      const writing = this.disk.write(snapshot);
      // The thread is held until the first await.
      heldMs = elapsedMs(this.clock, started);
      wrote = await writing;
    } catch (e) {
      // A snapshot whose write failed waits for the next save or shutdown's
      // flush, so a disk that keeps refusing is not retried on a timer.
      const error = asError(e);
      this.logger("warn", `${this.name} save failed: ${error.message}`);
      return this.landings.tell({ ok: false, error });
    }
    // [LAW:no-ambient-temporal-coupling] An identity, not a value: a newer
    // save made while this one was on its way stays pending.
    if (this.pending === snapshot) this.pending = null;
    // [LAW:nothing-unseen] Every write that writes says what it wrote, how
    // long it took, and how much of that it held the daemon's one thread.
    this.logger(
      "info",
      `${this.name} saved ${savedText(wrote)} sessions=${snapshot.size} took=${elapsedMs(this.clock, started)}ms held=${heldMs}ms`,
    );
    return this.landings.tell(LANDED);
  }

  // For shutdown and for callers that read the file back: what is pending
  // lands now, behind any write already on its way. [LAW:no-silent-failure]
  // A write that fails rejects, so a shutdown that lost state says so.
  async flush(): Promise<void> {
    this.clearTimer?.();
    this.clearTimer = null;
    const landed = await this.write();
    if (!landed.ok) throw landed.error;
  }
}

// [LAW:one-source-of-truth] How every per-session store's log says what a
// write did.
export const savedText = (wrote: Wrote): string =>
  `written=${wrote.written} touched=${wrote.touched} removed=${wrote.removed} bytes=${wrote.bytes}`;

// [LAW:one-type-per-behavior] exception: a per-session file written at once,
// not behind as the others are, for a store whose every write must be on
// disk before its click answers. A write that fails is told as every file's
// is, through `landed`, and stays pending for the next save or the close's
// flush.
export function sessionFileAtOnce<V>(
  name: string,
  disk: SessionDisk<V>,
  logger: DaemonLogger,
): SessionFileStorage<V> {
  const landings = new Landings();
  let pending: ReadonlyMap<SessionId, V> | null = null;
  const write = (): Landed => {
    if (pending === null) return LANDED;
    let landed: Landed = LANDED;
    try {
      disk.writeNow(pending);
      pending = null;
    } catch (e) {
      const error = asError(e);
      logger("warn", `${name} save failed: ${error.message}`);
      landed = { ok: false, error };
    }
    return landings.tell(landed);
  };
  return {
    file: disk.file,
    observe: () => disk.observe(),
    setAside: (file) => disk.setAside(file),
    evicted: (listener) => disk.evicted(listener),
    heard: (session) => disk.heard(session),
    save: (state) => {
      pending = new Map(state);
      write();
    },
    landed: (listener) => landings.listen(listener),
    flush: async () => {
      const landed = write();
      if (!landed.ok) throw landed.error;
    },
  };
}
