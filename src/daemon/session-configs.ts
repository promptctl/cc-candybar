// [LAW:single-enforcer] The host's one holder of every session's config layer
// (src/config/session-config.ts): the text of the `config.json5` in the
// session's directory. The renderer reads what the text means; the host keeps
// the text, lands each write on the file as it stands, and hears every write
// that is not its own.

import fs from "node:fs";
import path from "node:path";
import {
  addressText,
  applyChanges,
  diffChanges,
} from "../config/config-changes.js";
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
  // Where they are kept, as the bar names it.
  readonly file: string;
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
    file: "(kept nowhere)",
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
    file: path.join(dirs.root, "*", SESSION_FILES.config),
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
          dirs.noted(session, Math.round(fs.statSync(file).mtimeMs));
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
        dirs.vacated(session);
        return;
      }
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      // A file someone made keeps the mode they gave it.
      writeAtomic(file, text, filePermissions(file) ?? 0o600);
      dirs.noted(session, dirs.stamp());
      dirs.enforce();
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
  private behind = false;
  // [LAW:one-type-per-behavior] Closed as every held store is: what a turn
  // writes after the close is held for the next boot and reaches no file.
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
    });
  }

  load(): void {
    for (const [session, text] of this.storage.load())
      this.held.set(session, text);
  }

  current(): Readonly<Record<SessionId, string>> {
    return Object.fromEntries(this.held);
  }

  // [LAW:single-enforcer] A renderer's write of a layer. What it changed is
  // landed on the file as it stands, setting by setting, so a hand edit to
  // another setting stays, and a change to a setting someone else has moved
  // since is refused. Either way the renderer is handed the file's text when
  // it is not the text it wrote.
  put({ key, value, was }: ConfigPut): void {
    if (this.closed) {
      this.hold(key, value);
      return;
    }
    let disk: string | null;
    try {
      disk = this.storage.read(key);
    } catch (e) {
      this.failed(asError(e));
      return;
    }
    const applied = applyChanges(disk, diffChanges(was, value));
    if (applied.kind !== "applied") {
      this.log(
        "warn",
        `${STORE} of ${JSON.stringify(key)}: ${addressText(applied.at)} changed in the file since the bar read it, so the bar's change to it was not written`,
      );
      this.hold(key, disk);
      this.changed(key, disk);
      return;
    }
    if (applied.text !== disk)
      try {
        this.storage.write(key, applied.text);
      } catch (e) {
        this.failed(asError(e));
        return;
      }
    this.reached();
    this.hold(key, applied.text);
    if (applied.text !== value) this.changed(key, applied.text);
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
      this.failed(asError(e));
      return;
    }
    this.reached();
    if (text === (this.held.get(session) ?? null)) return;
    this.hold(session, text);
    this.changed(session, text);
  }

  private hold(session: SessionId, text: string | null): void {
    if (text === null) this.held.delete(session);
    else this.held.set(session, text);
  }

  // The files answered: a standing failure is over.
  private reached(): void {
    if (!this.behind) return;
    this.behind = false;
    this.told({ store: STORE, file: this.storage.file, behind: null });
  }

  // [LAW:no-silent-failure] A layer that could not be read or written stands
  // on every bar, as every store's file that is behind does.
  private failed(error: Error): void {
    this.behind = true;
    this.log("warn", `${STORE} save failed: ${error.message}`);
    this.told({ store: STORE, file: this.storage.file, behind: error });
  }
}
