// [LAW:single-enforcer] The host's one holder of each session's config layer
// (src/config/session-config.ts): the `config.json5` in the session's
// directory. The renderer reads what the text means; the host reads the file
// as it hands the session to a renderer, lands each write on the file as it
// stands, and hears every write that is not its own while the session is
// handed.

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
import { sha256Text } from "../utils/sha256.js";
import type { WatcherRegistry } from "./cache/watchers.js";
import { SESSION_FILES } from "./foundations/session-files.js";
import type { SessionId } from "./foundations/session-id.js";
import type { StoreStanding } from "./foundations/stored-file.js";
import {
  watchTargetsOf,
  type PathsWatch,
} from "./foundations/watch-targets.js";
import type { SessionDirs } from "./session-dirs.js";
import type { Standing } from "./profile-stores.js";

const STORE = "Session config";

// [LAW:locality-or-seam] Where the sessions' config layers are kept: a file
// in each session's directory, or nowhere.
export interface SessionConfigStorage {
  // Where a session's is kept, as the bar names it.
  fileOf(session: SessionId): string;
  // What to watch to hear a hand edit of a session's layer, or null for one
  // kept nowhere.
  watchOf(session: SessionId): PathsWatch | null;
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
    read: (session) => texts.get(session) ?? null,
    write: (session, text) =>
      void (text === null ? texts.delete(session) : texts.set(session, text)),
    evicted: () => {},
  };
}

// [LAW:effects-at-boundaries] The config layers as the disk holds them. A
// write is on the file before it returns: the poll that hears a hand edit
// compares the file with what the renderer holds, and a write still on its
// way would read as someone else's.
export function sessionConfigFiles(dirs: SessionDirs): SessionConfigStorage {
  const fileOf = (session: SessionId): string =>
    dirs.fileOf(session, SESSION_FILES.config);
  return {
    fileOf,
    watchOf: (session) =>
      watchTargetsOf({ named: [fileOf(session)], whole: [] }),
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

// What a copy of one store's file came to.
export type Copied = "copied" | "absent" | "failed";

// [LAW:one-source-of-truth] A layer's text as a digest, so the host tells the
// renderer's text from the file's without keeping a second copy of it.
const digestOf = (text: string | null): string | null =>
  text === null ? null : sha256Text(text);

export class SessionConfigs {
  // [LAW:one-source-of-truth] Each handed session's layer as its renderer
  // holds it, by digest (null for none): a file that reads otherwise was
  // written by someone else. The text itself is the renderer's and the
  // file's.
  private readonly held = new Map<SessionId, string | null>();
  private readonly watches = new Map<SessionId, () => void>();
  // [LAW:no-silent-failure] The sessions whose file last refused a read or a
  // write. Each stands by its own file until that file answers: another
  // session's write landing says nothing of this one's.
  private readonly behind = new Set<SessionId>();
  // How a layer's file is heard, until the daemon's close: what it returns
  // stops hearing it.
  private hear: (watch: PathsWatch, heard: () => void) => () => void;

  constructor(
    private readonly storage: SessionConfigStorage,
    watchers: Pick<WatcherRegistry, "acquire">,
    // The renderer is handed a layer's text it does not hold.
    private readonly changed: (session: SessionId, text: string | null) => void,
    private readonly log: DaemonLogger,
    private readonly told: (standing: StoreStanding) => void,
  ) {
    this.hear = ({ key, targets }, heard) => {
      const handle = watchers.acquire(key, targets, heard);
      return () => handle.release();
    };
    storage.evicted((session) => {
      this.released(session);
      this.reached(session);
    });
  }

  // [LAW:one-source-of-truth] A session handed to its renderer: the layer as
  // its file stands, heard from here until the session is released, so a
  // setting written there by hand or by another program reaches its bar
  // within the poll's period. A file that cannot be read stands on every bar
  // and is handed as none.
  handed(session: SessionId): string | null {
    let text: string | null = null;
    try {
      text = this.storage.read(session);
      this.reached(session);
    } catch (e) {
      this.failed(session, asError(e));
    }
    this.held.set(session, digestOf(text));
    const spec = this.storage.watchOf(session);
    if (spec !== null && !this.watches.has(session))
      this.watches.set(
        session,
        this.hear(spec, () => this.reread(session)),
      );
    return text;
  }

  // The renderer let go of the session: its file is no longer heard.
  released(session: SessionId): void {
    this.watches.get(session)?.();
    this.watches.delete(session);
    this.held.delete(session);
  }

  // [LAW:single-enforcer] A renderer's write of a layer. The settings it
  // moved are landed on the file as it stands, so a hand edit to another
  // setting stays.
  // [LAW:one-source-of-truth] The renderer drew its text before this landed
  // it, so every put is answered with the text the file holds whenever that
  // is not the text it wrote, and a put the file refused with the text it
  // wrote from: its bar then shows what the file holds and never a setting
  // no file does.
  put({ key, value, was }: ConfigPut): void {
    const text = this.landed(key, was, value);
    this.held.set(key, digestOf(text));
    if (text !== value) this.changed(key, text);
  }

  // [LAW:one-source-of-truth] A session that continues another starts from a
  // copy of its layer's file, read from the profile that served the source.
  // [LAW:no-silent-failure] A file that refuses stands on every bar by its
  // own name: the source's read, or the target's write.
  copied(source: SessionConfigs, from: SessionId, to: SessionId): Copied {
    let text: string | null;
    try {
      text = source.storage.read(from);
      source.reached(from);
    } catch (e) {
      source.failed(from, asError(e));
      return "failed";
    }
    if (text === null) return "absent";
    try {
      this.storage.write(to, text);
      this.reached(to);
      return "copied";
    } catch (e) {
      this.failed(to, asError(e));
      return "failed";
    }
  }

  // [LAW:parse-dont-validate] The session's layer as its file stands, and a
  // file that cannot be read stands on every bar.
  standing(session: SessionId): Standing {
    try {
      const text = this.storage.read(session);
      this.reached(session);
      return text === null ? "absent" : "present";
    } catch (e) {
      this.failed(session, asError(e));
      return "unreadable";
    }
  }

  // [LAW:dataflow-not-control-flow] The daemon's close: what is heard stops,
  // and a session handed after it is heard by nothing. Whether a write is
  // taken after the close is the ledger's to say (profile-stores.ts).
  close(): void {
    this.hear = () => () => {};
    for (const session of [...this.watches.keys()]) this.released(session);
  }

  // The layer's text once the write is landed on its file, or the text the
  // renderer wrote from for a file that refused the read or the write.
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
      return was;
    }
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
    const digest = digestOf(text);
    if (!this.held.has(session) || this.held.get(session) === digest) return;
    this.held.set(session, digest);
    this.changed(session, text);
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
