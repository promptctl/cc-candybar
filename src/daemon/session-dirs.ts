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
// count is the whole of the cleanup: past it the directory idle longest goes.
export const MAX_SESSION_DIRS = 256;

const codeOf = (e: unknown): string | undefined =>
  (e as NodeJS.ErrnoException).code;
const isAbsent = (e: unknown): boolean => codeOf(e) === "ENOENT";

// What one write of a store's sessions did, for its log line.
export interface Wrote {
  readonly written: number;
  readonly touched: number;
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
  // The session had a request, so its directory is not idle.
  heard(session: SessionId): void;
  // Rejects, or throws, with the first error once every session was tried;
  // what did land is not written again.
  write(snapshot: ReadonlyMap<SessionId, unknown>): Promise<Wrote>;
  writeNow(snapshot: ReadonlyMap<SessionId, unknown>): Wrote;
}

// One step of bringing a store's files to the sessions as they stand.
type Step =
  | { readonly kind: "remove"; readonly session: SessionId }
  | {
      readonly kind: "write";
      readonly session: SessionId;
      readonly body: string;
      readonly stamp: number;
    }
  | {
      readonly kind: "touch";
      readonly session: SessionId;
      readonly stamp: number;
    };

// What a store's file is known to hold for a session, and its modified time.
interface Known {
  readonly body: string;
  readonly stamp: number;
}

// [LAW:single-enforcer] One root of session directories: which exist, how
// long each has been idle, and the bound on how many there are.
export class SessionDirs {
  // [LAW:one-source-of-truth] When each directory was last written to or its
  // session last heard: the one recency the bound reads. The files' modified
  // times are its record on disk, read once at the load and brought up to it
  // by each store's writes, within that store's order period.
  private readonly stamps = new Map<SessionId, number>();
  private last = 0;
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

  // A modified time later than every one given before, so the files' times
  // order their sessions whatever the wall clock does.
  stamp(): number {
    this.last = Math.max(Math.floor(this.clock.now()), this.last + 1);
    return this.last;
  }

  // A directory, and a modified time of something in it.
  noted(session: SessionId, stamp: number): void {
    if ((this.stamps.get(session) ?? -1) < stamp)
      this.stamps.set(session, stamp);
    this.last = Math.max(this.last, stamp);
  }

  // [LAW:no-ambient-temporal-coupling] A request of the session: its
  // directory is the newest now, not when a store's order next reaches its
  // file, so the bound never takes a session someone is looking at.
  heard(session: SessionId): void {
    if (this.stamps.has(session)) this.stamps.set(session, this.stamp());
  }

  // [LAW:single-enforcer] The one way a session's directory comes to be:
  // every write into one passes here first, so a directory on the disk is
  // one the bound counts, whatever removed it a moment before.
  admit(session: SessionId, stamp: number = this.stamp()): void {
    fs.mkdirSync(this.dirOf(session), { recursive: true, mode: 0o700 });
    this.noted(session, stamp);
  }

  // Whether the bound counts a directory for the session.
  holds(session: SessionId): boolean {
    return this.stamps.has(session);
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
      if (id.ok) sessions.push(id.id);
      else
        dropped.push({
          session: entry.name,
          part: null,
          why: `session id ${id.problem}`,
        });
    }
    return { sessions, dropped };
  }

  // [LAW:single-enforcer] The bound: while the root holds more directories
  // than it may, the one idle longest goes whole, and every store hears it.
  // [LAW:no-ambient-temporal-coupling] Synchronous, so no write of another
  // store begins between the choice and the removal.
  enforce(): void {
    while (this.stamps.size > this.bound) {
      let oldest: SessionId | undefined;
      let least = Infinity;
      for (const [session, stamp] of this.stamps)
        if (stamp < least) {
          oldest = session;
          least = stamp;
        }
      if (oldest === undefined) return;
      try {
        fs.rmSync(this.dirOf(oldest), { recursive: true, force: true });
      } catch (e) {
        // [LAW:no-silent-failure] A directory that would not go is still
        // the session's, held and counted as it was: nobody is told it went.
        // It is tried last from here, so the next write tries another, and
        // the root stays over its bound for as long as this one is stuck.
        this.stamps.set(oldest, this.stamp());
        this.logger(
          "warn",
          `session directory could not be removed, so ${this.root} holds more than its bound of ${this.bound}: ${this.dirOf(oldest)}: ${asError(e).message}`,
        );
        return;
      }
      this.stamps.delete(oldest);
      this.logger(
        "info",
        `session directory removed past the bound of ${this.bound}: ${this.dirOf(oldest)}`,
      );
      for (const listener of this.listeners) listener(oldest);
    }
  }

  // A store removed its file from a session's directory. A directory left
  // empty is no session's and goes. One that still holds anything stays, and
  // is counted until the bound takes it: another store's file, a file set
  // aside as unread, a write another store has staged.
  vacated(session: SessionId): void {
    const dir = this.dirOf(session);
    try {
      fs.rmdirSync(dir);
    } catch (e) {
      const code = codeOf(e);
      if (code === "ENOTEMPTY" || code === "EEXIST") return;
      if (code !== "ENOENT") {
        // [LAW:no-silent-failure] Still there, so still counted.
        this.logger(
          "warn",
          `session directory could not be removed: ${dir}: ${asError(e).message}`,
        );
        return;
      }
    }
    this.stamps.delete(session);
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
  readonly utimes: (file: string, stamp: number) => R;
}
const behind = (publish: Publish): Disk<Promise<unknown>> => ({
  rm: (file) => fs.promises.rm(file, { force: true }),
  publish: publish.behind,
  utimes: (file, stamp) => fs.promises.utimes(file, stamp / 1000, stamp / 1000),
});
const atOnce = (publish: Publish): Disk<void> => ({
  rm: (file) => fs.rmSync(file, { force: true }),
  publish: publish.now,
  utimes: (file, stamp) => fs.utimesSync(file, stamp / 1000, stamp / 1000),
});

class DirFile<V> implements SessionDisk<V> {
  readonly file: string;
  private readonly known = new Map<SessionId, Known>();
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

  heard(session: SessionId): void {
    this.dirs.heard(session);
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
  // store's parse, and one either refuses is named and dropped alone. The
  // sessions come oldest first, by their files' modified times.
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
    const read: Array<{ id: SessionId; value: V; known: Known }> = [];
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
      let stamp: number;
      try {
        text = readTextIfPresent(file);
        stamp = text === null ? 0 : Math.round(fs.statSync(file).mtimeMs);
      } catch (e) {
        // Nothing says how idle a file nobody could read is, so its
        // directory is kept as the newest.
        this.dirs.noted(id, this.dirs.stamp());
        refuse(`${this.kind.file} could not be read: ${asError(e).message}`);
        continue;
      }
      this.dirs.noted(id, stamp);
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
      read.push({ id, value: entry.value.value, known: { body: text, stamp } });
    }
    read.sort(
      (a, b) => a.known.stamp - b.known.stamp || (a.id < b.id ? -1 : 1),
    );
    for (const { id, known } of read) this.known.set(id, known);
    const sessions = new Map(read.map(({ id, value }) => [id, value]));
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
  // they stand: a file for each session whose value moved, a later modified
  // time for each whose place did, and none for a session no longer held.
  // The snapshot's order is recency, so each file's time must exceed the one
  // before it.
  private steps(snapshot: ReadonlyMap<SessionId, unknown>): Step[] {
    const steps: Step[] = [];
    for (const session of this.known.keys())
      if (!snapshot.has(session)) steps.push({ kind: "remove", session });
    let floor = -1;
    for (const [session, value] of snapshot) {
      const body = JSON.stringify(this.kind.record(value as V));
      const known = this.known.get(session);
      let stamp = known?.stamp ?? -1;
      if (known?.body !== body) {
        stamp = this.dirs.stamp();
        steps.push({ kind: "write", session, body, stamp });
      } else if (stamp <= floor) {
        stamp = this.dirs.stamp();
        steps.push({ kind: "touch", session, stamp });
      }
      // [LAW:no-ambient-temporal-coupling] Noted before the write begins, so
      // the bound never takes a directory a write is on its way to.
      this.dirs.noted(session, stamp);
      floor = stamp;
    }
    return steps;
  }

  private done(step: Step, wrote: Mutable<Wrote>): void {
    switch (step.kind) {
      case "remove":
        this.known.delete(step.session);
        this.dirs.vacated(step.session);
        wrote.removed++;
        return;
      case "write":
        this.known.set(step.session, { body: step.body, stamp: step.stamp });
        wrote.written++;
        wrote.bytes += Buffer.byteLength(step.body);
        return;
      case "touch": {
        const known = this.known.get(step.session);
        if (known !== undefined)
          this.known.set(step.session, { ...known, stamp: step.stamp });
        wrote.touched++;
        return;
      }
    }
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

  // A touch of a file that is gone: what was known of it is forgotten, so
  // the next write makes it again.
  private missing(step: Step, e: unknown): boolean {
    if (step.kind !== "touch" || !isAbsent(e)) return false;
    this.known.delete(step.session);
    return true;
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
    this.dirs.enforce();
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
    snapshot: ReadonlyMap<SessionId, unknown>,
    disk: Disk<R>,
  ): Generator<R, Wrote, void> {
    const wrote = { written: 0, touched: 0, removed: 0, bytes: 0 };
    let first = this.aside();
    for (const step of this.steps(snapshot)) {
      // Still owed: nothing of this store is written beside the unread file.
      if (this.unread.has(step.session)) continue;
      const file = this.dirs.fileOf(step.session, this.kind.file);
      try {
        if (step.kind === "remove") yield disk.rm(file);
        else {
          if (step.kind === "write") {
            this.dirs.admit(step.session, step.stamp);
            yield disk.publish(file, step.body);
          }
          yield disk.utimes(file, step.stamp);
        }
        this.done(step, wrote);
      } catch (e) {
        // A directory the bound removed while this step waited on the disk
        // is gone on purpose: what was on its way to it went with it.
        const removed = isAbsent(e) && !this.dirs.holds(step.session);
        if (!removed && !this.missing(step, e)) first ??= asError(e);
        // A directory made for a file that did not land holds nothing.
        if (step.kind === "write") this.dirs.vacated(step.session);
      }
    }
    this.after(first !== null);
    if (first !== null) throw first;
    return wrote;
  }

  async write(snapshot: ReadonlyMap<SessionId, unknown>): Promise<Wrote> {
    const run = this.land(snapshot, behind(this.publish));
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

  writeNow(snapshot: ReadonlyMap<SessionId, unknown>): Wrote {
    const run = this.land(snapshot, atOnce(this.publish));
    let next = run.next();
    while (!next.done) next = run.next();
    return next.value;
  }
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
