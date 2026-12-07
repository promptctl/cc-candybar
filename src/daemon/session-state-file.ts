import { quietLogger, type DaemonLogger } from "../utils/logger";
import { asError } from "../utils/atomic-write";
import type { SessionId } from "./foundations/session-id";
import { elapsedMs, type Timekeeper } from "../time";
import type { Asked } from "../utils/outcome";
import {
  parseSessionPicks,
  withoutRetiredKeys,
  type SessionPicks,
} from "../renderer-interface/stored-state";
import type { Planned, SessionDisk, Wrote } from "./session-dirs";
import { SESSION_FILES } from "./foundations/session-files";
import {
  LANDED,
  Landings,
  type Found,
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

// [LAW:single-enforcer] One session's file of a store, from its text: the
// value it keeps and the parts this build dropped of it, or why the whole
// file was refused.
export function sessionValueOf<V>(
  kind: SessionFileKind<V>,
  text: string,
): Asked<Kept<V>> {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    return {
      kind: "failed",
      reason: `${kind.file} is not JSON: ${asError(e).message}`,
    };
  }
  const entry = kind.parse(doc);
  return entry.kind === "failed"
    ? { kind: "failed", reason: `its value ${entry.reason}` }
    : entry;
}

// [LAW:types-are-the-program] What a per-session file's load holds: its
// sessions, and what the load found. A per-session store is never set aside
// whole: a session's file that did not read is that session's alone, and a
// root that could not be listed is every session's files, refused.
export interface Loaded<V> {
  readonly sessions: ReadonlyMap<SessionId, V>;
  readonly found: Extract<Found, { kind: "absent" | "read" | "refused" }>;
}

// [LAW:locality-or-seam] Where one per-session file's sessions are kept: its
// file, or nowhere. Its holder (src/daemon/held-file.ts) decides what a read
// means; persistence is the storage's.
export interface SessionFileStorage<V> {
  // Where it is kept, as the bar names it.
  readonly file: string;
  // Every session's file, read.
  observe(): Loaded<V>;
  // Hears each session the storage's own bound removed, so its holder stops
  // holding what the disk no longer does.
  evicted(listener: (session: SessionId) => void): void;
  // The sessions as they stand. The storage keeps its own copy until the
  // write behind lands, so the owner may go on changing its map. A write
  // that fails does not throw: it is told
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
  observe: () => ({ sessions: new Map(), found: { kind: "absent" } }),
  evicted: () => {},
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

// [LAW:single-enforcer] The debounce and the ordering of every per-session
// file written behind. Its owner calls save() on every change; this coalesces
// the bursty 22-session × 1 Hz write load into at most one write per window.
export class SessionFile<V> implements SessionFileStorage<V> {
  readonly file: string;
  // What clears the debounce timer while one is armed.
  private clearTimer: (() => void) | null = null;
  // [LAW:one-source-of-truth] State not yet written: cleared only once its
  // write lands, so a disk that refuses leaves it for the next write.
  private pending: Planned<V> | null = null;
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

  observe(): Loaded<V> {
    return this.disk.observe();
  }

  evicted(listener: (session: SessionId) => void): void {
    this.disk.evicted(listener);
  }

  landed(listener: (landed: Landed) => void): void {
    this.landings.listen(listener);
  }

  save(snapshot: ReadonlyMap<SessionId, V>): void {
    // [LAW:no-ambient-temporal-coupling] A copy of its own, decided now: the
    // landing clears what is pending only if it is the one that write began
    // with, and an owner's map that moved while the write was on its way is
    // a new one, so it stays pending.
    this.pending = this.disk.plan(new Map(snapshot));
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
    const planned = this.pending;
    if (planned === null) return LANDED;
    const started = this.clock.monotonic();
    let wrote: Wrote;
    let heldMs: number;
    try {
      const writing = this.disk.write(planned);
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
    if (this.pending === planned) this.pending = null;
    // [LAW:nothing-unseen] Every write that writes says what it wrote, how
    // long it took, and how much of that it held the daemon's one thread.
    this.logger(
      "info",
      `${this.name} saved ${savedText(wrote)} sessions=${planned.sessions.size} took=${elapsedMs(this.clock, started)}ms held=${heldMs}ms`,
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
  `written=${wrote.written} removed=${wrote.removed} bytes=${wrote.bytes}`;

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
  let pending: Planned<V> | null = null;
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
    evicted: (listener) => disk.evicted(listener),
    save: (state) => {
      pending = disk.plan(new Map(state));
      write();
    },
    landed: (listener) => landings.listen(listener),
    flush: async () => {
      const landed = write();
      if (!landed.ok) throw landed.error;
    },
  };
}
