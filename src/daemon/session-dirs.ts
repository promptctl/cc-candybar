// [LAW:one-source-of-truth] Where everything kept for one session lives: its
// own directory, named by its session id, under one root. Each store that
// keeps something per session keeps one file there, so a session's state is
// read, copied and removed as one directory.

import fs from "node:fs";
import path from "node:path";
import { quietLogger, type DaemonLogger } from "../utils/logger.js";
import {
  asError,
  publishByRename,
  publishByRenameAsync,
  resolvedTarget,
} from "../utils/atomic-write.js";
import { readTextIfPresent } from "../utils/regular-text.js";
import type { Timekeeper } from "../time.js";
import { parseSessionId, type SessionId } from "./foundations/session-id.js";
import type { Dropped } from "./foundations/stored-file.js";
import { setAside } from "./file-rewrites.js";
import {
  documentOf,
  type Loaded,
  type SessionFileKind,
} from "./foundations/stored-file.js";

// [LAW:carrying-cost] The most session directories a root holds. A session's
// files are small and nobody returns to one after this many others, so the
// count is the whole of the cleanup: past it the directory made longest ago
// goes.
export const MAX_SESSION_DIRS = 256;

const codeOf = (e: unknown): string | undefined =>
  (e as NodeJS.ErrnoException).code;
const isAbsent = (e: unknown): boolean => codeOf(e) === "ENOENT";

// What one write of a store's sessions did, for its log line.
export interface Wrote {
  readonly written: number;
  readonly removed: number;
  readonly bytes: number;
}

// [LAW:one-source-of-truth] The layout of a root of session directories: a
// session's directory is named by its id, directly under the root.
export const sessionDirOf = (root: string, session: SessionId): string =>
  path.join(root, session);

// [LAW:locality-or-seam] One store's file across every session directory, as
// its writer sees it: the read of every session (the session book's) or of
// one, and the write of what changed, on the thread pool or before it
// returns.
export interface SessionDisk<V> {
  // Where it is kept, as the bar names it.
  readonly file: string;
  observe(): Loaded<V>;
  // One session's file as it stands.
  read(session: SessionId): SessionRead<V>;
  // Hears each session whose directory the bound removed.
  evicted(listener: (session: SessionId) => void): void;
  // A session's write decided now, to be carried out whenever its writer
  // gets to it: null for a session the bound removed as it was held.
  plan(session: SessionId, value: V | null): Planned<V> | null;
  // Rejects, or throws, with the first error once every session was tried.
  write(planned: ReadonlyMap<SessionId, Planned<V>>): Promise<Wrote>;
  writeNow(planned: ReadonlyMap<SessionId, Planned<V>>): Wrote;
}

// One session's file as a read found it: its value (null for none), and what
// of it this build gave up.
export interface SessionRead<V> {
  readonly value: V | null;
  readonly dropped: readonly Dropped[];
}

// [LAW:types-are-the-program] A session's file as a read found it: holding
// something, holding nothing, or there and unreadable as a whole.
export type Standing = "present" | "absent" | "unreadable";

export const standingOf = <V>(read: SessionRead<V>): Standing =>
  read.value !== null
    ? "present"
    : read.dropped.some(({ part }) => part === null)
      ? "unreadable"
      : "absent";

// [LAW:types-are-the-program] A session's write as it was decided: its file
// removed, or its value written into the directory it was held in then. A
// write waits, for its debounce or the disk or a retry, and the bound can
// remove a session meanwhile. The directory it was decided for is the only
// one it may write into, so no write on its way brings a removed session
// back, however long it waited and whoever held it. A removal makes no
// directory and removes this store's file alone: the directory is the
// session's until the bound takes it.
export type Planned<V> =
  | { readonly kind: "remove" }
  | { readonly kind: "write"; readonly value: V; readonly into: Holding };

// [LAW:types-are-the-program] One holding of a session: when its directory
// was made. A session removed and held again is another holding, so a value
// of this names the directory a write was decided for and no later one.
declare const HOLDING: unique symbol;
export type Holding = number & { readonly [HOLDING]: true };

// [LAW:single-enforcer] One root of session directories: which exist, when
// each was made, and the bound on how many there are.
export class SessionDirs {
  // [LAW:one-source-of-truth] When each directory was made: its own birth
  // time for one found at a load, the clock's for one made since. It never
  // moves, so nothing has to keep it up to date.
  private readonly made = new Map<SessionId, Holding>();
  // The latest time any was made, so those made in one tick of the clock
  // keep the order they were made in.
  private last = 0;
  // What the bound could not remove and has said so, until it can.
  private readonly stuck = new Set<SessionId>();
  // [LAW:no-ambient-temporal-coupling] Whether the directories on the disk
  // are counted: the first holding counts them if no listing has, so the
  // bound counts every session whichever store holds first.
  private counted = false;
  private readonly listeners: Array<(session: SessionId) => void> = [];

  constructor(
    readonly root: string,
    private readonly clock: Pick<Timekeeper, "now">,
    readonly logger: DaemonLogger = quietLogger,
    private readonly bound: number = MAX_SESSION_DIRS,
  ) {}

  dirOf(session: SessionId): string {
    return sessionDirOf(this.root, session);
  }

  fileOf(session: SessionId, name: string): string {
    return path.join(this.dirOf(session), name);
  }

  // [LAW:single-enforcer] The one way a session comes to be held, and the one
  // place the bound is kept: as a write of these sessions is decided, each
  // new one is counted from now and the bound is held, synchronously, so the
  // write that crosses it is the one that removes, before any other is
  // decided. Answers each session's holding, and none for one the bound took.
  hold(sessions: Iterable<SessionId>): ReadonlyMap<SessionId, Holding> {
    if (!this.counted) {
      const listed = this.list();
      // [LAW:no-silent-failure] A root nobody could list is counted from
      // what is held since, and the log says so.
      if ("error" in listed)
        this.logger(
          "warn",
          `${listed.error}, so its bound counts only the sessions held since`,
        );
    }
    const asked = [...sessions];
    for (const session of asked) {
      if (this.made.has(session)) continue;
      this.last = Math.max(this.clock.now(), this.last + 0.001);
      this.made.set(session, this.last as Holding);
    }
    this.enforce();
    const held = new Map<SessionId, Holding>();
    for (const session of asked) {
      const holding = this.made.get(session);
      if (holding !== undefined) held.set(session, holding);
    }
    return held;
  }

  // Whether the session is still held as it was when a write was decided.
  current(session: SessionId, holding: Holding): boolean {
    return this.made.get(session) === holding;
  }

  // [LAW:single-enforcer] The one way a session's directory comes to be on
  // the disk: for a write decided for the holding that stands. False for a
  // session removed since, whose directory is not made again.
  make(session: SessionId, holding: Holding): boolean {
    if (!this.current(session, holding)) return false;
    fs.mkdirSync(this.dirOf(session), { recursive: true, mode: 0o700 });
    return true;
  }

  evicted(listener: (session: SessionId) => void): void {
    this.listeners.push(listener);
  }

  // The session directories under the root, each name parsed, and the
  // listing's error for a root that is there and could not be listed.
  list():
    | {
        readonly sessions: readonly SessionId[];
        readonly dropped: readonly Dropped[];
      }
    | { readonly error: string } {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.root, { withFileTypes: true });
    } catch (e) {
      // Counted either way: a root that is not there holds no session, and
      // one that refuses is said by whoever asked.
      this.counted = true;
      if (isAbsent(e)) return { sessions: [], dropped: [] };
      return {
        error: `${this.root} could not be listed: ${asError(e).message}`,
      };
    }
    this.counted = true;
    const sessions: SessionId[] = [];
    const dropped: Dropped[] = [];
    // Only a directory is a session's: a stray file beside them is not state.
    // By name, so what a load says it dropped reads the same on every disk.
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!entry.isDirectory()) continue;
      const id = parseSessionId(entry.name);
      if (id.ok) {
        sessions.push(id.id);
        this.found(id.id);
      } else
        dropped.push({
          session: entry.name,
          part: null,
          why: `session id ${id.problem}`,
        });
    }
    return { sessions, dropped };
  }

  // A directory the listing found: counted from when it was made.
  // [LAW:no-silent-failure] The order is the directory's own birth time. One
  // that cannot be read, or a filesystem that keeps none, is said: such a
  // directory is counted as made now, so nothing is removed for a time
  // nobody could read.
  private found(session: SessionId): void {
    if (this.made.has(session)) return;
    let at = 0;
    let why = "its filesystem keeps no time a directory was made";
    try {
      at = fs.statSync(this.dirOf(session)).birthtimeMs;
    } catch (e) {
      why = asError(e).message;
    }
    if (!(at > 0)) {
      this.logger(
        "warn",
        `session directory counted as made now, since when it was made could not be read: ${this.dirOf(session)}: ${why}`,
      );
      at = Math.max(this.clock.now(), this.last + 0.001);
    }
    this.made.set(session, at as Holding);
    this.last = Math.max(this.last, at);
  }

  // [LAW:single-enforcer] The bound, and the one way a session's directory
  // goes: while the root holds more directories than it may, the one made
  // longest ago goes whole, and every store hears it. A store that removes
  // its own file leaves the directory, which is the session's until this
  // takes it: a second remover could not be told from this one by a write
  // that found its directory gone.
  // [LAW:no-ambient-temporal-coupling] Synchronous, so no write of another
  // store begins between the choice and the removal.
  enforce(): void {
    const over = this.made.size - this.bound;
    if (over <= 0) return;
    // [LAW:no-silent-failure] The directories past the bound are the ones
    // that go. One that would not go is still the session's, held and
    // counted: nobody is told it went, no other session is removed for the
    // room it takes, and it is tried again whenever the bound is next held.
    const past = [...this.made]
      .sort(([a, x], [b, y]) => x - y || (a < b ? -1 : 1))
      .slice(0, over);
    for (const [session] of past) this.remove(session);
  }

  private remove(session: SessionId): void {
    try {
      fs.rmSync(this.dirOf(session), { recursive: true, force: true });
    } catch (e) {
      if (this.stuck.has(session)) return;
      this.stuck.add(session);
      this.logger(
        "warn",
        `session directory could not be removed, so ${this.root} holds more than its bound of ${this.bound}: ${this.dirOf(session)}: ${asError(e).message}`,
      );
      return;
    }
    this.stuck.delete(session);
    this.made.delete(session);
    this.logger(
      "info",
      `session directory removed past the bound of ${this.bound}: ${this.dirOf(session)}`,
    );
    for (const listener of this.listeners) listener(session);
  }

  // [LAW:one-type-per-behavior] One store's file in every session directory.
  file<V>(
    kind: SessionFileKind<V>,
    publish: Publish = PUBLISH,
  ): SessionDisk<V> {
    return new DirFile(this, kind, publish);
  }
}

// [LAW:locality-or-seam] The step that puts a file's bytes on the disk, on
// the thread pool and at once, so a case can make a write fail or wait
// without a disk that does.
export interface Publish {
  readonly behind: (file: string, body: string) => Promise<void>;
  readonly now: (file: string, body: string) => void;
}
// [LAW:single-enforcer] Runtime state carries conversation identifiers, so
// its bytes are owner-only. The path's links are walked first, so a file
// someone linked elsewhere stays a link, as a session's config layer does.
const PUBLISH: Publish = {
  behind: (file, body) =>
    publishByRenameAsync(resolvedTarget(file), body, 0o600),
  now: (file, body) => publishByRename(resolvedTarget(file), body, 0o600),
};

// [LAW:one-type-per-behavior] The disk as a write's steps use it, on the
// thread pool or before each returns: one run of the steps serves both.
interface Disk<R> {
  readonly rm: (file: string) => R;
  readonly publish: (file: string, body: string) => R;
}
const behind = (publish: Publish): Disk<Promise<unknown>> => ({
  rm: (file) => fs.promises.rm(file, { force: true }),
  publish: publish.behind,
});
const atOnce = (publish: Publish): Disk<void> => ({
  rm: (file) => fs.rmSync(file, { force: true }),
  publish: publish.now,
});

class DirFile<V> implements SessionDisk<V> {
  readonly file: string;
  // [LAW:locality-or-seam] Each session's file that did not read, set aside
  // before the next write. The debt is its session's alone: one that will
  // not move refuses that session's write and holds up no other's.
  private readonly unread = new Map<SessionId, string>();
  private readonly listeners: Array<(session: SessionId) => void> = [];

  constructor(
    private readonly dirs: SessionDirs,
    private readonly kind: SessionFileKind<V>,
    private readonly publish: Publish,
  ) {
    this.file = path.join(dirs.root, "*", kind.file);
    dirs.evicted((session) => {
      this.unread.delete(session);
      for (const listener of this.listeners) listener(session);
    });
  }

  evicted(listener: (session: SessionId) => void): void {
    this.listeners.push(listener);
  }

  // [LAW:single-enforcer] The read of every session's file of this store:
  // each directory name crosses the session-id checkpoint and each value the
  // store's parse, and one either refuses is named and dropped alone.
  // [LAW:types-are-the-program] A root that could not be listed is every
  // session's files, not a file of this store that did not read: the load is
  // refused, and the store saves nothing over what it could not see.
  observe(): Loaded<V> {
    const listed = this.dirs.list();
    if ("error" in listed)
      return {
        sessions: new Map(),
        found: { kind: "refused", reason: listed.error },
      };
    const dropped: Dropped[] = [...listed.dropped];
    const sessions = new Map<SessionId, V>();
    this.unread.clear();
    for (const id of listed.sessions) {
      const { value, dropped: gave } = this.read(id);
      dropped.push(...gave);
      if (value !== null) sessions.set(id, value);
    }
    // [LAW:nothing-unseen] A root with any directory in it was read, so what
    // it dropped is said even when no session's file came through.
    const empty = listed.sessions.length + listed.dropped.length === 0;
    return {
      sessions,
      found: empty ? { kind: "absent" } : { kind: "read", dropped },
    };
  }

  // [LAW:single-enforcer] The read of one session's file of this store: its
  // value crosses the store's parse, and a file either refuses is named,
  // read as none, and set aside before the session's next write.
  read(session: SessionId): SessionRead<V> {
    const file = this.dirs.fileOf(session, this.kind.file);
    const refused = (why: string): SessionRead<V> => {
      this.unread.set(session, file);
      return { value: null, dropped: [{ session, part: null, why }] };
    };
    let text: string | null;
    try {
      text = readTextIfPresent(file);
    } catch (e) {
      return refused(
        `${this.kind.file} could not be read: ${asError(e).message}`,
      );
    }
    if (text === null) return { value: null, dropped: [] };
    const entry = documentOf(text, this.kind.parse);
    if (entry.kind === "failed")
      return refused(`${this.kind.file} ${entry.reason}`);
    return {
      value: entry.value.value,
      dropped: entry.value.dropped.map((part) => ({ session, ...part })),
    };
  }

  // [LAW:single-enforcer] Before anything is written: each file that did not
  // read goes to an unsearched name beside itself, so no write lands over
  // bytes nobody could read. A file that could not be moved stays owed, so
  // its session's write is refused again until it can be. The first failure.
  private aside(): Error | null {
    let first: Error | null = null;
    for (const [session, file] of [...this.unread]) {
      try {
        const { to } = setAside(file);
        this.dirs.logger("warn", `${file} did not read; kept as ${to}`);
      } catch (e) {
        if (!isAbsent(e)) {
          first ??= asError(e);
          continue;
        }
      }
      this.unread.delete(session);
    }
    return first;
  }

  // [LAW:one-type-per-behavior] One run of a write's steps, whichever disk
  // carries them. Each effect is yielded for its driver to wait on, and what
  // it fails with is thrown back in here, so every session is tried and the
  // first error is thrown once they all were.
  private *land<R>(
    planned: ReadonlyMap<SessionId, Planned<V>>,
    disk: Disk<R>,
  ): Generator<R, Wrote, void> {
    const wrote = { written: 0, removed: 0, bytes: 0 };
    let first = this.aside();
    for (const [session, step] of planned) {
      // Still owed: nothing of this store is written beside the unread file.
      if (this.unread.has(session)) continue;
      const file = this.dirs.fileOf(session, this.kind.file);
      try {
        if (step.kind === "remove") {
          yield disk.rm(file);
          wrote.removed++;
          continue;
        }
        // Removed since the write was decided: nothing of it is written.
        if (!this.dirs.make(session, step.into)) continue;
        const body = JSON.stringify(this.kind.record(step.value));
        yield disk.publish(file, body);
        // Removed while the bytes were on their way: they are not what the
        // file holds, and none stay in a directory made since.
        if (!this.dirs.current(session, step.into)) {
          yield disk.rm(file);
          continue;
        }
        wrote.written++;
        wrote.bytes += Buffer.byteLength(body);
      } catch (e) {
        // A directory the bound removed while this step waited on the disk
        // is gone on purpose: what was on its way to it went with it.
        const removed =
          isAbsent(e) &&
          step.kind === "write" &&
          !this.dirs.current(session, step.into);
        if (!removed) first ??= asError(e);
      }
    }
    if (first !== null) throw first;
    return wrote;
  }

  plan(session: SessionId, value: V | null): Planned<V> | null {
    if (value === null) return { kind: "remove" };
    const into = this.dirs.hold([session]).get(session);
    return into === undefined ? null : { kind: "write", value, into };
  }

  async write(planned: ReadonlyMap<SessionId, Planned<V>>): Promise<Wrote> {
    const run = this.land(planned, behind(this.publish));
    let next = run.next();
    while (!next.done) {
      let failure: { readonly error: unknown } | null = null;
      try {
        await next.value;
      } catch (error) {
        failure = { error };
      }
      next = failure === null ? run.next() : run.throw(failure.error);
    }
    return next.value;
  }

  writeNow(planned: ReadonlyMap<SessionId, Planned<V>>): Wrote {
    const run = this.land(planned, atOnce(this.publish));
    let next = run.next();
    while (!next.done) next = run.next();
    return next.value;
  }
}
