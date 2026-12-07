// [LAW:one-source-of-truth] Where everything kept for one session lives: its
// own directory, named by its session id, under one root. Each store that
// keeps something per session keeps one file there, so a session's state is
// read, copied and removed as one directory.

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { quietLogger, type DaemonLogger } from "../utils/logger.js";
import {
  asError,
  publishByRename,
  publishByRenameAsync,
  resolvedTarget,
} from "../utils/atomic-write.js";
import { readTextIfPresent } from "../utils/regular-text.js";
import { ok } from "../utils/outcome.js";
import type { Timekeeper } from "../time.js";
import { parseSessionId, type SessionId } from "./foundations/session-id.js";
import type { Dropped } from "./foundations/stored-file.js";
import { setAside, type FileRetirement } from "./file-rewrites.js";
import type { StateObservation } from "./state-file.js";
import {
  sessionFileOnDisk,
  type Loaded,
  type SessionFileKind,
} from "./session-state-file.js";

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

// [LAW:locality-or-seam] One store's file across every session directory, as
// its writer sees it: the read, and the write of the sessions as they stand,
// on the thread pool or before it returns.
export interface SessionDisk<V> {
  // Where it is kept, as the bar names it.
  readonly file: string;
  observe(): StateObservation<Loaded<V>>;
  setAside(file: string): FileRetirement;
  // Hears each session whose directory the bound removed.
  evicted(listener: (session: SessionId) => void): void;
  // A write decided now, of the sessions as they stand, to be carried out
  // whenever its writer gets to it.
  plan(snapshot: ReadonlyMap<SessionId, V>): Planned<V>;
  // Rejects, or throws, with the first error once every session was tried;
  // what did land is not written again.
  write(planned: Planned<V>): Promise<Wrote>;
  writeNow(planned: Planned<V>): Wrote;
}

// [LAW:types-are-the-program] A write as it was decided: the sessions as they
// stood, and the directory each was held in then. A write waits, for its
// debounce or the disk or a retry, and the bound can remove a session
// meanwhile. The directory it was decided for is the only one it may write
// into, so no write on its way brings a removed session back, however long it
// waited and whoever held it.
export interface Planned<V> {
  readonly sessions: ReadonlyMap<SessionId, V>;
  readonly into: ReadonlyMap<SessionId, Holding>;
}

// [LAW:types-are-the-program] One holding of a session: when its directory
// was made. A session removed and held again is another holding, so a value
// of this names the directory a write was decided for and no later one.
declare const HOLDING: unique symbol;
export type Holding = number & { readonly [HOLDING]: true };

// One step of bringing a store's files to the sessions as they stand.
type Step =
  | { readonly kind: "remove"; readonly session: SessionId }
  | {
      readonly kind: "write";
      readonly session: SessionId;
      readonly body: string;
    };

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
  private readonly listeners: Array<(session: SessionId) => void> = [];

  constructor(
    readonly root: string,
    private readonly clock: Pick<Timekeeper, "now">,
    readonly logger: DaemonLogger = quietLogger,
    private readonly bound: number = MAX_SESSION_DIRS,
  ) {}

  dirOf(session: SessionId): string {
    return path.join(this.root, session);
  }

  fileOf(session: SessionId, name: string): string {
    return path.join(this.root, session, name);
  }

  // [LAW:single-enforcer] The one way a session comes to be held, and the one
  // place the bound is kept: as a write of these sessions is decided, each
  // new one is counted from now and the bound is held, synchronously, so the
  // write that crosses it is the one that removes, before any other is
  // decided. Answers each session's holding, and none for one the bound took.
  hold(sessions: Iterable<SessionId>): ReadonlyMap<SessionId, Holding> {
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

  // Whether the bound counts a directory for the session.
  holds(session: SessionId): boolean {
    return this.made.has(session);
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
      if (isAbsent(e)) return { sessions: [], dropped: [] };
      return {
        error: `${this.root} could not be listed: ${asError(e).message}`,
      };
    }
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
  // `legacy` is the single file that held every session before the
  // directories did: its sessions are read beneath the directories' until
  // each is written to its own, and then it is set aside.
  file<V>(
    kind: SessionFileKind<V>,
    legacy?: string,
    publish: Publish = PUBLISH,
  ): SessionDisk<V> {
    return new DirFile(this, kind, legacy, publish);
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
  // What this store's file is known to hold for each session.
  private readonly known = new Map<SessionId, string>();
  // [LAW:locality-or-seam] Each session's file that did not read, set aside
  // before the next write. The debt is its session's alone: one that will
  // not move refuses that session's write and holds up no other's.
  private readonly unread = new Map<SessionId, string>();
  // The former single file, while its sessions are yet to be written out.
  private carried: string | null = null;
  private readonly listeners: Array<(session: SessionId) => void> = [];

  constructor(
    private readonly dirs: SessionDirs,
    private readonly kind: SessionFileKind<V>,
    private readonly legacy: string | undefined,
    private readonly publish: Publish,
  ) {
    this.file = path.join(dirs.root, "*", kind.file);
    dirs.evicted((session) => {
      this.known.delete(session);
      for (const listener of this.listeners) listener(session);
    });
  }

  evicted(listener: (session: SessionId) => void): void {
    this.listeners.push(listener);
  }

  // [LAW:types-are-the-program] A root that could not be listed is every
  // session's files, not a file of this store that did not read: it is left
  // where it is, and the store saves nothing over what it could not see.
  setAside(file: string): FileRetirement {
    if (file === this.dirs.root)
      throw new Error("it holds every session's files, so it is left as it is");
    return setAside(file);
  }

  // [LAW:single-enforcer] The read of every session's file of this store:
  // each directory name crosses the session-id checkpoint and each value the
  // store's parse, and one either refuses is named and dropped alone.
  observe(): StateObservation<Loaded<V>> {
    const { root } = this.dirs;
    const listed = this.dirs.list();
    if ("error" in listed)
      return {
        result: { kind: "failed", reason: listed.error, file: root },
        paths: [root],
        source: root,
      };
    const dropped: Dropped[] = [...listed.dropped];
    const sessions = new Map<SessionId, V>();
    this.known.clear();
    this.unread.clear();
    this.carried = null;
    for (const id of listed.sessions) {
      const file = this.dirs.fileOf(id, this.kind.file);
      const refuse = (why: string): void => {
        dropped.push({ session: id, part: null, why });
        this.unread.set(id, file);
      };
      let text: string | null;
      try {
        text = readTextIfPresent(file);
      } catch (e) {
        refuse(`${this.kind.file} could not be read: ${asError(e).message}`);
        continue;
      }
      if (text === null) continue;
      let doc: unknown;
      try {
        doc = JSON.parse(text);
      } catch (e) {
        refuse(`${this.kind.file} is not JSON: ${asError(e).message}`);
        continue;
      }
      const entry = this.kind.parse(doc);
      if (entry.kind === "failed") {
        refuse(`its value ${entry.reason}`);
        continue;
      }
      for (const part of entry.value.dropped)
        dropped.push({ session: id, ...part });
      this.known.set(id, text);
      sessions.set(id, entry.value.value);
    }
    const former = this.former();
    if (former === null)
      return {
        result: ok({ sessions, dropped }),
        paths: [root],
        source: listed.sessions.length > 0 ? root : null,
      };
    // With no directory read, the former file is the store, and one that did
    // not read is the store's own failure.
    if (former.kind === "failed" && listed.sessions.length === 0)
      return former.observed;
    if (former.kind === "failed") {
      this.unreadFormer(former.file, former.observed);
      return { result: ok({ sessions, dropped }), paths: [root], source: root };
    }
    // [LAW:no-silent-failure] Each session the former file holds and no
    // directory does is still owed its own file, whichever boot this is: a
    // first write that landed only some of them leaves the rest here.
    const owed = [...former.loaded.sessions].filter(
      ([id]) => !sessions.has(id),
    );
    this.carried = former.file;
    this.dirs.logger(
      "info",
      `${this.kind.name}: ${former.file} holds ${owed.length} sessions with no file of their own in ${root}, carried into it with the next write`,
    );
    return {
      result: ok({
        // Older than any session written since the directories were.
        sessions: new Map([...owed, ...sessions]),
        dropped: [...dropped, ...former.loaded.dropped],
      }),
      paths: [root],
      source: root,
    };
  }

  // The former single file's read, when there is one to carry forward.
  private former():
    | { readonly kind: "ok"; readonly file: string; readonly loaded: Loaded<V> }
    | {
        readonly kind: "failed";
        readonly file: string;
        readonly observed: StateObservation<Loaded<V>>;
      }
    | null {
    if (this.legacy === undefined) return null;
    const observed = sessionFileOnDisk(this.kind, this.legacy).observe();
    if (observed.source === null) return null;
    return observed.result.kind === "ok"
      ? { kind: "ok", file: this.legacy, loaded: observed.result.value }
      : { kind: "failed", file: this.legacy, observed };
  }

  // [LAW:dataflow-not-control-flow] What brings the files to the sessions as
  // they stand: a file for each session whose value moved, and none for a
  // session no longer held.
  private steps(snapshot: ReadonlyMap<SessionId, V>): Step[] {
    const steps: Step[] = [];
    for (const session of this.known.keys())
      if (!snapshot.has(session)) steps.push({ kind: "remove", session });
    for (const [session, value] of snapshot) {
      const body = JSON.stringify(this.kind.record(value));
      if (this.known.get(session) !== body)
        steps.push({ kind: "write", session, body });
    }
    return steps;
  }

  private done(step: Step, wrote: Mutable<Wrote>): void {
    if (step.kind === "remove") {
      this.known.delete(step.session);
      wrote.removed++;
      return;
    }
    this.known.set(step.session, step.body);
    wrote.written++;
    wrote.bytes += Buffer.byteLength(step.body);
  }

  // [LAW:no-silent-failure] A former single file that did not read, beside
  // directories that did: nothing is ever written over it, so it is set
  // aside now, and the load's log says the sessions it held are not carried.
  private unreadFormer(
    file: string,
    observed: StateObservation<Loaded<V>>,
  ): void {
    const why =
      observed.result.kind === "failed" ? observed.result.reason : "unread";
    let kept: string;
    try {
      kept = `kept as ${setAside(file).to}`;
    } catch (e) {
      kept = `left where it is (${asError(e).message})`;
    }
    this.dirs.logger(
      "warn",
      `${this.kind.name}: ${file} did not read (${why}), so the sessions it holds with no file of their own in ${this.dirs.root} are not carried; ${kept}`,
    );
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

  // Once every session of the former single file has a file of its own, the
  // single file is no longer the store. A write that failed leaves it, so
  // the next load still reads the sessions that did not land.
  private after(failed: boolean): void {
    if (failed || this.carried === null) return;
    // The file its bytes sit in, as a set-aside moves it: a link stays one.
    const from = resolvedTarget(this.carried);
    const to = `${from}.migrated-${randomUUID()}`;
    this.carried = null;
    try {
      fs.renameSync(from, to);
      this.dirs.logger(
        "info",
        `${this.kind.name}: every session of ${from} has its own file in ${this.dirs.root}; kept as ${to}`,
      );
    } catch (e) {
      if (!isAbsent(e)) throw e;
    }
  }

  // [LAW:one-type-per-behavior] One run of a write's steps, whichever disk
  // carries them. Each effect is yielded for its driver to wait on, and what
  // it fails with is thrown back in here, so every session is tried and the
  // first error is thrown once they all were.
  private *land<R>(
    planned: Planned<V>,
    disk: Disk<R>,
  ): Generator<R, Wrote, void> {
    const wrote = { written: 0, removed: 0, bytes: 0 };
    let first = this.aside();
    for (const step of this.steps(planned.sessions)) {
      // Still owed: nothing of this store is written beside the unread file.
      if (this.unread.has(step.session)) continue;
      const file = this.dirs.fileOf(step.session, this.kind.file);
      const into = planned.into.get(step.session);
      // Removed since the write was decided: nothing of it is written.
      if (step.kind === "write" && into === undefined) continue;
      try {
        if (step.kind === "remove") yield disk.rm(file);
        else if (!this.dirs.make(step.session, into!)) continue;
        else {
          yield disk.publish(file, step.body);
          // Removed while the bytes were on their way: they are not what
          // the file holds, and none stay in a directory made since.
          if (!this.dirs.current(step.session, into!)) {
            yield disk.rm(file);
            continue;
          }
        }
        this.done(step, wrote);
      } catch (e) {
        // A directory the bound removed while this step waited on the disk
        // is gone on purpose: what was on its way to it went with it.
        const removed =
          isAbsent(e) &&
          into !== undefined &&
          !this.dirs.current(step.session, into);
        if (!removed) first ??= asError(e);
      }
    }
    this.after(first !== null);
    if (first !== null) throw first;
    return wrote;
  }

  plan(snapshot: ReadonlyMap<SessionId, V>): Planned<V> {
    return { sessions: snapshot, into: this.dirs.hold(snapshot.keys()) };
  }

  async write(planned: Planned<V>): Promise<Wrote> {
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

  writeNow(planned: Planned<V>): Wrote {
    const run = this.land(planned, atOnce(this.publish));
    let next = run.next();
    while (!next.done) next = run.next();
    return next.value;
  }
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
