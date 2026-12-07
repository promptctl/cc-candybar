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
} from "../utils/atomic-write.js";
import { readTextIfPresent } from "../utils/regular-text.js";
import { ok } from "../utils/outcome.js";
import type { Timekeeper } from "../time.js";
import { parseSessionId, type SessionId } from "./foundations/session-id.js";
import type { Dropped } from "./foundations/stored-file.js";
import { SESSION_FILES } from "./foundations/session-files.js";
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

const STATE_FILE_NAMES: ReadonlySet<string> = new Set(
  Object.values(SESSION_FILES),
);

const isAbsent = (e: unknown): boolean =>
  (e as NodeJS.ErrnoException).code === "ENOENT";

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
  // [LAW:one-source-of-truth] Each directory's newest modified time, as the
  // stores' files carry it. A store's order reaches its files within its
  // order period, so a directory's idleness is known that closely.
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
      this.stamps.delete(oldest);
      try {
        fs.rmSync(this.dirOf(oldest), { recursive: true, force: true });
        this.logger(
          "info",
          `session directory removed past the bound of ${this.bound}: ${this.dirOf(oldest)}`,
        );
      } catch (e) {
        // [LAW:no-silent-failure] A directory that would not go is said, and
        // is no longer counted, so one stuck directory removes no other.
        this.logger(
          "warn",
          `session directory could not be removed: ${this.dirOf(oldest)}: ${asError(e).message}`,
        );
      }
      for (const listener of this.listeners) listener(oldest);
    }
  }

  // A store removed its file from a session's directory: a directory left
  // holding no store's file is no session's, and goes with whatever else it
  // held (a file set aside, a staged write). Synchronous, as the bound is.
  vacated(session: SessionId): void {
    const dir = this.dirOf(session);
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch (e) {
      if (isAbsent(e)) this.stamps.delete(session);
      return;
    }
    if (names.some((name) => STATE_FILE_NAMES.has(name))) return;
    fs.rmSync(dir, { recursive: true, force: true });
    this.stamps.delete(session);
  }

  // [LAW:one-type-per-behavior] One store's file in every session directory.
  // `legacy` is the single file that held every session before the
  // directories did: it is read while no session directory holds this
  // store's file, and set aside once its sessions are written to theirs.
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
const PUBLISH: Publish = {
  behind: (file, body) => publishByRenameAsync(file, body, 0o600),
  now: (file, body) => publishByRename(file, body, 0o600),
};

class DirFile<V> implements SessionDisk<V> {
  readonly file: string;
  private readonly known = new Map<SessionId, Known>();
  // Files that did not read, set aside before the first write.
  private unread: string[] = [];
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

  setAside(file: string): FileRetirement {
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
    this.unread = [];
    this.carried = null;
    for (const id of listed.sessions) {
      const file = this.dirs.fileOf(id, this.kind.file);
      const refuse = (why: string): void => {
        dropped.push({ session: id, part: null, why });
        this.unread.push(file);
      };
      let text: string | null;
      let stamp: number;
      try {
        text = readTextIfPresent(file);
        stamp = text === null ? 0 : Math.round(fs.statSync(file).mtimeMs);
      } catch (e) {
        this.dirs.noted(id, 0);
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
    if (read.length === 0 && this.unread.length === 0) {
      const former = this.former();
      if (former !== null) return former;
    }
    read.sort(
      (a, b) => a.known.stamp - b.known.stamp || (a.id < b.id ? -1 : 1),
    );
    for (const { id, known } of read) this.known.set(id, known);
    return {
      result: ok({
        sessions: new Map(read.map(({ id, value }) => [id, value])),
        dropped,
      }),
      paths: [root],
      source: listed.sessions.length > 0 ? root : null,
    };
  }

  // The former single file's read, when there is one to carry forward.
  private former(): StateObservation<Loaded<V>> | null {
    if (this.legacy === undefined) return null;
    const observed = sessionFileOnDisk(this.kind, this.legacy).observe();
    if (observed.source === null) return null;
    if (observed.result.kind === "ok") this.carried = this.legacy;
    return observed;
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
  // the write it refused is refused again until it can be.
  private before(): void {
    while (this.unread.length > 0) {
      const file = this.unread[0]!;
      try {
        const { to } = setAside(file);
        this.dirs.logger("warn", `${file} did not read; kept as ${to}`);
      } catch (e) {
        if (!isAbsent(e)) throw e;
      }
      this.unread.shift();
    }
  }

  // Once every session of the former single file has a file of its own, the
  // single file is no longer the store.
  private after(failed: boolean): void {
    this.dirs.enforce();
    if (failed || this.carried === null) return;
    const from = this.carried;
    this.carried = null;
    try {
      fs.renameSync(from, `${from}.migrated-${randomUUID()}`);
    } catch (e) {
      if (!isAbsent(e)) throw e;
    }
  }

  async write(snapshot: ReadonlyMap<SessionId, unknown>): Promise<Wrote> {
    this.before();
    const wrote = { written: 0, touched: 0, removed: 0, bytes: 0 };
    let first: Error | null = null;
    for (const step of this.steps(snapshot)) {
      const file = this.dirs.fileOf(step.session, this.kind.file);
      try {
        if (step.kind === "remove") await fs.promises.rm(file, { force: true });
        else {
          if (step.kind === "write") {
            await fs.promises.mkdir(path.dirname(file), {
              recursive: true,
              mode: 0o700,
            });
            await this.publish.behind(file, step.body);
          }
          await fs.promises.utimes(file, step.stamp / 1000, step.stamp / 1000);
        }
        this.done(step, wrote);
      } catch (e) {
        if (!this.missing(step, e)) first ??= asError(e);
      }
    }
    this.after(first !== null);
    if (first !== null) throw first;
    return wrote;
  }

  writeNow(snapshot: ReadonlyMap<SessionId, unknown>): Wrote {
    this.before();
    const wrote = { written: 0, touched: 0, removed: 0, bytes: 0 };
    let first: Error | null = null;
    for (const step of this.steps(snapshot)) {
      const file = this.dirs.fileOf(step.session, this.kind.file);
      try {
        if (step.kind === "remove") fs.rmSync(file, { force: true });
        else {
          if (step.kind === "write") {
            fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
            this.publish.now(file, step.body);
          }
          fs.utimesSync(file, step.stamp / 1000, step.stamp / 1000);
        }
        this.done(step, wrote);
      } catch (e) {
        if (!this.missing(step, e)) first ??= asError(e);
      }
    }
    this.after(first !== null);
    if (first !== null) throw first;
    return wrote;
  }
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
