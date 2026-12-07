// [LAW:single-enforcer] The host's one holder of every session's config layer
// (src/config/session-config.ts): the text of the `config.json5` in the
// session's directory. The renderer reads what the text means; the host keeps
// the text, lands each write on the file as it stands, and hears every write
// that is not its own.

import fs from "node:fs";
import { sessionConfigLanded } from "../config/session-config.js";
import type { StoreWrite } from "../renderer-interface/stored-state.js";
import {
  asError,
  filePermissions,
  writeAtomic,
} from "../utils/atomic-write.js";
import type { DaemonLogger } from "../utils/logger.js";
import { readTextIfPresent } from "../utils/regular-text.js";
import type { WatcherRegistry } from "./cache/watchers.js";
import { SESSION_FILES } from "./foundations/session-files.js";
import type { SessionId } from "./foundations/session-id.js";
import type { StoreStanding } from "./foundations/stored-file.js";
import {
  watchTargetsOf,
  type PathsWatch,
} from "./foundations/watch-targets.js";
import type { SessionDirs } from "./session-dirs.js";

const STORE = "Session config";

// [LAW:locality-or-seam] Where the sessions' config layers are kept: a file
// in each session's directory, or nowhere.
export interface SessionConfigStorage {
  // Where a session's is kept, as the bar names it.
  fileOf(session: SessionId): string;
  // What to watch to hear a hand edit of a session's layer, or null for one
  // kept nowhere.
  watchOf(session: SessionId): PathsWatch | null;
  // Every session's layer that has a file. One that could not be read is
  // said and left out.
  load(): ReadonlyMap<SessionId, string>;
  // The layer's text as the file stands, null for none. Throws for a file
  // that is there and cannot be read.
  read(session: SessionId): string | null;
  // Throws when the file cannot be written.
  write(session: SessionId, text: string | null): void;
  evicted(listener: (session: SessionId) => void): void;
}

// [LAW:dataflow-not-control-flow] Kept nowhere: a write is read back and
// nothing outlives the daemon, so a daemon that keeps no files runs the same
// path.
export function ephemeralSessionConfigs(): SessionConfigStorage {
  const texts = new Map<SessionId, string>();
  return {
    fileOf: (session) => `(kept nowhere: ${session})`,
    watchOf: () => null,
    load: () => new Map(),
    read: (session) => texts.get(session) ?? null,
    write: (session, text) =>
      void (text === null ? texts.delete(session) : texts.set(session, text)),
    evicted: () => {},
  };
}

// [LAW:effects-at-boundaries] The config layers as the disk holds them. A
// write is on the file before it returns: the poll that hears a hand edit
// compares the file with what is held, and a write still on its way would
// read as someone else's.
export function sessionConfigFiles(
  dirs: SessionDirs,
  log: DaemonLogger,
): SessionConfigStorage {
  const fileOf = (session: SessionId): string =>
    dirs.fileOf(session, SESSION_FILES.config);
  return {
    fileOf,
    watchOf: (session) =>
      watchTargetsOf({ named: [fileOf(session)], whole: [] }),
    load: () => {
      const listed = dirs.list();
      const texts = new Map<SessionId, string>();
      if ("error" in listed) {
        log("warn", `${STORE}: ${listed.error}`);
        return texts;
      }
      for (const session of listed.sessions) {
        const file = fileOf(session);
        try {
          const text = readTextIfPresent(file);
          if (text === null) continue;
          texts.set(session, text);
        } catch (e) {
          // [LAW:no-silent-failure] The session's own bar says it too, when
          // the poll reads the file for it.
          log("warn", `${STORE}: ${asError(e).message}`);
        }
      }
      return texts;
    },
    read: (session) => readTextIfPresent(fileOf(session)),
    write: (session, text) => {
      const file = fileOf(session);
      if (text === null) {
        fs.rmSync(file, { force: true });
        return;
      }
      const holding = dirs.hold([session]).get(session);
      if (holding === undefined || !dirs.make(session, holding))
        throw new Error(`the session is past the bound on how many are kept`);
      // A file someone made keeps the mode they gave it.
      writeAtomic(file, text, filePermissions(file) ?? 0o600);
    },
    evicted: (listener) => dirs.evicted(listener),
  };
}

type ConfigPut = Extract<StoreWrite, { readonly store: "session-config" }>;

export class SessionConfigs {
  // [LAW:one-source-of-truth] Each layer's text as the renderer holds it: what
  // the host last handed in or took from it. A file that reads otherwise was
  // written by someone else.
  private readonly held = new Map<SessionId, string>();
  private readonly watches = new Map<SessionId, () => void>();
  // [LAW:no-silent-failure] The sessions whose file last refused a read or a
  // write. Each stands by its own file until that file answers: another
  // session's write landing says nothing of this one's.
  private readonly behind = new Set<SessionId>();
  // [LAW:one-type-per-behavior] Closed as every held store is: what a turn
  // writes after the close reaches no file, since a next daemon may have
  // taken the files up. It is lost with this daemon, and the log says which.
  private closed = false;

  constructor(
    private readonly storage: SessionConfigStorage,
    private readonly watchers: Pick<WatcherRegistry, "acquire">,
    // The renderer is handed a layer's text it does not hold.
    private readonly changed: (session: SessionId, text: string | null) => void,
    private readonly log: DaemonLogger,
    private readonly told: (standing: StoreStanding) => void,
  ) {
    storage.evicted((session) => {
      this.held.delete(session);
      this.unfollow(session);
      this.reached(session);
    });
  }

  load(): void {
    for (const [session, text] of this.storage.load())
      this.held.set(session, text);
  }

  current(): Readonly<Record<SessionId, string>> {
    return Object.fromEntries(this.held);
  }

  // [LAW:single-enforcer] A renderer's write of a layer. The settings it
  // moved are landed on the file as it stands, so a hand edit to another
  // setting stays.
  // [LAW:one-source-of-truth] The renderer drew its text before this landed
  // it, so every put is answered with the text held here whenever that is
  // not the text it wrote, a put the file refused included: its bar then
  // shows what the file holds and never a setting no file does.
  put({ key, value, was }: ConfigPut): void {
    if (this.closed) {
      this.log(
        "warn",
        `${STORE} of ${JSON.stringify(key)}: written after the daemon's close, so it reached no file`,
      );
      this.hold(key, value);
      return;
    }
    const text = this.landed(key, was, value);
    this.hold(key, text);
    if (text !== value) this.changed(key, text);
  }

  // The layer's text once the write is landed on its file, or the text held
  // before it for a file that refused the read or the write.
  private landed(
    key: SessionId,
    was: string | null,
    value: string | null,
  ): string | null {
    try {
      const disk = this.storage.read(key);
      const text = sessionConfigLanded(disk, was, value);
      if (text !== disk) this.storage.write(key, text);
      this.reached(key);
      return text;
    } catch (e) {
      this.failed(key, asError(e));
      return this.held.get(key) ?? null;
    }
  }

  // [LAW:one-source-of-truth] A session with requests has its layer's file
  // polled, as every config file is: a setting written there by hand or by
  // another program reaches its bar within the poll's period.
  follow(session: SessionId): void {
    if (this.closed || this.watches.has(session)) return;
    const spec = this.storage.watchOf(session);
    if (spec === null) return;
    const handle = this.watchers.acquire(spec.key, spec.targets, () =>
      this.reread(session),
    );
    this.watches.set(session, () => handle.release());
    // What was written while nothing watched.
    this.reread(session);
  }

  unfollow(session: SessionId): void {
    this.watches.get(session)?.();
    this.watches.delete(session);
  }

  close(): void {
    this.closed = true;
    for (const session of [...this.watches.keys()]) this.unfollow(session);
  }

  private reread(session: SessionId): void {
    let text: string | null;
    try {
      text = this.storage.read(session);
    } catch (e) {
      this.failed(session, asError(e));
      return;
    }
    this.reached(session);
    if (text === (this.held.get(session) ?? null)) return;
    this.hold(session, text);
    this.changed(session, text);
  }

  private hold(session: SessionId, text: string | null): void {
    if (text === null) this.held.delete(session);
    else this.held.set(session, text);
  }

  // The session's file answered: its standing failure is over.
  private reached(session: SessionId): void {
    if (!this.behind.delete(session)) return;
    this.told({
      store: STORE,
      file: this.storage.fileOf(session),
      behind: null,
    });
  }

  // [LAW:no-silent-failure] A layer that could not be read or written stands
  // on every bar, by its own file, as every store's file that is behind does.
  private failed(session: SessionId, error: Error): void {
    this.behind.add(session);
    this.log(
      "warn",
      `${STORE} of ${JSON.stringify(session)} failed: ${error.message}`,
    );
    this.told({
      store: STORE,
      file: this.storage.fileOf(session),
      behind: error,
    });
  }
}
