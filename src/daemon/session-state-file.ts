import { quietLogger, type DaemonLogger } from "../utils/logger";
import { asError } from "../utils/atomic-write";
import type { SessionId } from "./foundations/session-id";
import { elapsedMs, type Timekeeper } from "../time";
import {
  parseSessionPicks,
  withoutRetiredKeys,
  type SessionPicks,
} from "../renderer-interface/stored-state";
import type { Planned, SessionDisk, SessionRead, Wrote } from "./session-dirs";
import { SESSION_FILES } from "./foundations/session-files";
import {
  LANDED,
  Landings,
  type Landed,
  type Loaded,
  type SessionFileKind,
  type StoreStanding,
} from "./foundations/stored-file";
export type { Loaded, SessionFileKind } from "./foundations/stored-file";
export type { SessionPicks } from "../renderer-interface/stored-state";

// [LAW:locality-or-seam] Where one per-session file's sessions are kept: its
// file, or nowhere. Its holders (the session book, src/daemon/held-file.ts,
// and a renderer's stores, src/daemon/profile-stores.ts) decide what a read
// means; persistence is the storage's.
export interface SessionFileStorage<V> {
  // Where it is kept, as the bar names it.
  readonly file: string;
  // [LAW:one-source-of-truth] One session as it stands: a write still on its
  // way is what it holds, ahead of its file.
  read(session: SessionId): SessionRead<V>;
  // Hears each session the storage's own bound removed, so its holder stops
  // holding what the disk no longer does.
  evicted(listener: (session: SessionId) => void): void;
  // A session's value written (null drops it). The storage keeps it until
  // its write lands. A write that fails does not throw: it is told through
  // `landed`, and stays pending for the next put or flush.
  put(session: SessionId, value: V | null): void;
  // [LAW:no-silent-failure] Hears what each write came to, landed or not,
  // when it is known: a write behind has no caller to throw into.
  landed(listener: (landed: Landed) => void): void;
  // What is pending lands now; rejects with the error of a write that fails.
  flush(): Promise<void>;
}

// [LAW:locality-or-seam] A store whose holder reads every session at once
// (the session book). A store read one session at a time, as a hand-off
// reads, has no such read to call.
export interface ListedSessionFileStorage<V> extends SessionFileStorage<V> {
  // Every session's file, read.
  observe(): Loaded<V>;
}

const NOTHING_READ = { value: null, dropped: [] } as const;

// [LAW:dataflow-not-control-flow] Kept nowhere: what is put is held while the
// daemon runs and nothing outlives it, so a daemon that keeps no files (the
// page) runs the same path.
export const ephemeralSessionFile = <V>(): ListedSessionFileStorage<V> => {
  const held = new Map<SessionId, V>();
  return {
    file: "(kept nowhere)",
    observe: () => ({ sessions: new Map(), found: { kind: "absent" } }),
    read: (session) => {
      const value = held.get(session);
      return value === undefined ? NOTHING_READ : { value, dropped: [] };
    },
    evicted: () => {},
    put: (session, value) =>
      void (value === null ? held.delete(session) : held.set(session, value)),
    landed: () => {},
    flush: async () => {},
  };
};

// [LAW:single-enforcer] A session's read through its writes on their way: the
// latest one is what the session holds, and its file only without one.
function readThrough<V>(
  pending: ReadonlyMap<SessionId, Planned<V>>,
  disk: SessionDisk<V>,
  session: SessionId,
): SessionRead<V> {
  const planned = pending.get(session);
  if (planned === undefined) return disk.read(session);
  return planned.kind === "write"
    ? { value: planned.value, dropped: [] }
    : NOTHING_READ;
}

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
// file written behind. Its owner puts every change; this coalesces the
// bursty 22-session × 1 Hz write load into at most one write per window.
export class SessionFile<V> implements ListedSessionFileStorage<V> {
  readonly file: string;
  // What clears the debounce timer while one is armed.
  private clearTimer: (() => void) | null = null;
  // [LAW:one-source-of-truth] Each session's write not yet landed: cleared
  // only once its write lands, so a disk that refuses leaves it for the next
  // write, and a session the bound removed has none.
  private readonly pending = new Map<SessionId, Planned<V>>();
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
    disk.evicted((session) => this.pending.delete(session));
  }

  observe(): Loaded<V> {
    return this.disk.observe();
  }

  read(session: SessionId): SessionRead<V> {
    return readThrough(this.pending, this.disk, session);
  }

  evicted(listener: (session: SessionId) => void): void {
    this.disk.evicted(listener);
  }

  landed(listener: (landed: Landed) => void): void {
    this.landings.listen(listener);
  }

  put(session: SessionId, value: V | null): void {
    // [LAW:no-ambient-temporal-coupling] Decided now: the landing clears a
    // session's pending write only if it is the one that write began with,
    // so a put made while the write was on its way stays pending.
    const planned = this.disk.plan(session, value);
    if (planned === null) {
      this.pending.delete(session);
      this.logger("info", boundTookText(this.name, session));
    } else this.pending.set(session, planned);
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
    // An earlier write in the chain may have landed what is pending already.
    if (this.pending.size === 0) return LANDED;
    const planned = new Map(this.pending);
    const started = this.clock.monotonic();
    let wrote: Wrote;
    let heldMs: number;
    try {
      const writing = this.disk.write(planned);
      // The thread is held until the first await.
      heldMs = elapsedMs(this.clock, started);
      wrote = await writing;
    } catch (e) {
      // A write that failed waits for the next put or shutdown's flush, so
      // a disk that keeps refusing is not retried on a timer.
      const error = asError(e);
      this.logger("warn", `${this.name} save failed: ${error.message}`);
      return this.landings.tell({ ok: false, error });
    }
    landedFrom(this.pending, planned);
    // [LAW:nothing-unseen] Every write that writes says what it wrote, how
    // long it took, and how much of that it held the daemon's one thread.
    this.logger(
      "info",
      `${this.name} saved ${savedText(wrote)} sessions=${planned.size} took=${elapsedMs(this.clock, started)}ms held=${heldMs}ms`,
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

// What a failed write came to, as the same thing every time its cause is: a
// system error's code, or the message of an error that has none.
const causeOf = (error: Error): string =>
  (error as NodeJS.ErrnoException).code ?? error.message;

// [LAW:single-enforcer] How a per-session file's standing reaches the bar,
// for every holder of one: told when it changes, and a failure is the same
// standing while its cause is. The message is not the cause of a system
// error: a failed write's names a staged file unique to the attempt, so the
// code is.
export function toldStanding<V>(
  store: string,
  storage: SessionFileStorage<V>,
  told: (standing: StoreStanding) => void,
): void {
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

// [LAW:no-ambient-temporal-coupling] A landed write clears each session's
// pending write it began with, by identity: one put while it was on its way
// is newer, and stays pending.
function landedFrom<V>(
  pending: Map<SessionId, Planned<V>>,
  landed: ReadonlyMap<SessionId, Planned<V>>,
): void {
  for (const [session, planned] of landed)
    if (pending.get(session) === planned) pending.delete(session);
}

// [LAW:no-silent-failure] A write the bound took its session from as it was
// held lands nowhere, and the log says so: the session comes back only by
// being held again.
const boundTookText = (name: string, session: SessionId): string =>
  `${name} write of session ${JSON.stringify(session)} was dropped: the bound removed its directory as it was held`;

// [LAW:one-source-of-truth] How every per-session store's log says what a
// write did.
export const savedText = (wrote: Wrote): string =>
  `written=${wrote.written} removed=${wrote.removed} bytes=${wrote.bytes}`;

// [LAW:one-type-per-behavior] exception: a per-session file written at once,
// not behind as the others are, for a store whose every write must be on
// disk before its click answers. A write that fails is told as every file's
// is, through `landed`, and stays pending for the next put or the close's
// flush.
export function sessionFileAtOnce<V>(
  name: string,
  disk: SessionDisk<V>,
  logger: DaemonLogger,
): ListedSessionFileStorage<V> {
  const landings = new Landings();
  const pending = new Map<SessionId, Planned<V>>();
  disk.evicted((session) => pending.delete(session));
  const write = (): Landed => {
    if (pending.size === 0) return LANDED;
    const planned = new Map(pending);
    let landed: Landed = LANDED;
    try {
      const wrote = disk.writeNow(planned);
      landedFrom(pending, planned);
      // [LAW:nothing-unseen] Said as every store's write that writes is.
      logger(
        "info",
        `${name} saved ${savedText(wrote)} sessions=${planned.size}`,
      );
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
    read: (session) => readThrough(pending, disk, session),
    evicted: (listener) => disk.evicted(listener),
    put: (session, value) => {
      const planned = disk.plan(session, value);
      if (planned === null) {
        pending.delete(session);
        logger("info", boundTookText(name, session));
      } else pending.set(session, planned);
      write();
    },
    landed: (listener) => landings.listen(listener),
    flush: async () => {
      const landed = write();
      if (!landed.ok) throw landed.error;
    },
  };
}
