// [LAW:single-enforcer] The host's one holder of each session's config layer
// (src/config/session-config.ts): the `config.json5` in the session's
// directory. The renderer reads what the text means; the host reads the file
// as it hands the session to a renderer, lands each write on the file as it
// stands, and hears every write that is not its own while the session is
// handed.

import fs from "node:fs";
import type { SessionPickChange } from "../renderer-interface/interface.js";
import { isSettingKey } from "../config/session-key.js";
import {
  sessionConfigLanded,
  picksOf,
  readSessionConfig,
  sessionConfigWith,
  settingPicksOf,
  refusedPick,
} from "../config/session-config.js";
import { isHarmonySetting } from "../renderer-interface/settings-schema.js";
import { GLOBAL_FIELDS } from "../config/globals-fields.js";
import { nodeAt, parseDocument } from "../config/json5-edit.js";
import type {
  SessionPicks,
  StoreWrite,
} from "../renderer-interface/stored-state.js";
import {
  asError,
  filePermissions,
  publishByRename,
  resolvedTarget,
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
import {
  sessionDirOf,
  standingOf,
  type SessionDirs,
  type SessionRead,
} from "./session-dirs.js";
import path from "node:path";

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

// [LAW:one-source-of-truth] Where a session's config layer is kept under a
// root of session directories, for the host and for a command run at the
// session's prompt alike.
export const sessionConfigFileOf = (root: string, session: SessionId): string =>
  path.join(sessionDirOf(root, session), SESSION_FILES.config);

// [LAW:single-enforcer] A layer put on its file, by every writer of one: no
// file for null, else the text published whole, through a link to the file
// it names, keeping the mode someone gave the file. It makes no directory:
// one missing throws ENOENT, so the session directories keep their one
// maker (session-dirs.ts).
export function putSessionConfig(file: string, text: string | null): void {
  const target = resolvedTarget(file);
  if (text === null) {
    fs.rmSync(target, { force: true });
    return;
  }
  publishByRename(target, text, filePermissions(target) ?? 0o600);
}

// [LAW:effects-at-boundaries] The config layers as the disk holds them. A
// write is on the file before it returns: the poll that hears a hand edit
// compares the file with what the renderer holds, and a write still on its
// way would read as someone else's.
export function sessionConfigFiles(dirs: SessionDirs): SessionConfigStorage {
  const fileOf = (session: SessionId): string =>
    sessionConfigFileOf(dirs.root, session);
  return {
    fileOf,
    watchOf: (session) =>
      watchTargetsOf({ named: [fileOf(session)], whole: [] }),
    read: (session) => readTextIfPresent(fileOf(session)),
    write: (session, text) => {
      // A layer written is held, and its directory made, before it is put;
      // a layer removed needs neither.
      if (text !== null) {
        const holding = dirs.hold([session]).get(session);
        if (holding === undefined || !dirs.make(session, holding))
          throw new Error(`the session is past the bound on how many are kept`);
      }
      putSessionConfig(fileOf(session), text);
    },
    evicted: (listener) => dirs.evicted(listener),
  };
}

type ConfigPut = Extract<StoreWrite, { readonly store: "session-config" }>;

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
  handed(session: SessionId, picks: SessionPicks | null = null): string | null {
    const disk = this.read(session);
    const text =
      standingOf(disk) === "unreadable"
        ? disk.value
        : this.adoptHarmony(session, disk.value, picks);
    this.held.set(session, digestOf(text));
    const spec = this.storage.watchOf(session);
    if (spec !== null && !this.watches.has(session))
      this.watches.set(
        session,
        this.hear(spec, () => this.reread(session)),
      );
    return text;
  }

  // [LAW:no-ambient-temporal-coupling] The host publishes the adopted values
  // first. The renderer removes a legacy pick only upon seeing the same value
  // in its handed config, so a failed write or restart cannot lose the source.
  private adoptHarmony(
    session: SessionId,
    text: string | null,
    picks: SessionPicks | null,
  ): string | null {
    const entries = Object.entries(picks ?? {});
    const candidates = entries.filter(
      ([key, raw]) =>
        isHarmonySetting(key) && GLOBAL_FIELDS[key].parse(raw) !== null,
    );
    if (!candidates.length) return text;
    const config = readSessionConfig(text);
    if (config.kind === "unreadable") return text;
    const document = text === null ? null : parseDocument(text);
    const missing = candidates.filter(
      ([key]) =>
        document === null || nodeAt(document, ["globals", key]) === undefined,
    );
    if (!missing.length) return text;
    // A pre-config session also has legacy settings which the renderer used
    // to adopt on first boot. Creating its first file must carry those along.
    const prior =
      text === null
        ? entries.filter(([key]) => !isHarmonySetting(key))
        : config.picks;
    const next = sessionConfigWith(
      config,
      settingPicksOf([...prior, ...missing]),
    );
    return this.wrote(session, next) ? next : text;
  }

  // [LAW:single-enforcer] Compare just the picks the transaction read. The
  // write and its receipt include any independent edits already on disk.
  prepare(session: SessionId, changes: readonly SessionPickChange[]) {
    const project = (disk: string | null): string | null => {
      const config = readSessionConfig(disk);
      if (config.kind === "unreadable")
        throw new Error(`${this.storage.fileOf(session)}: ${config.problem}`);
      const next = new Map(picksOf(config));
      for (const { key, before, after } of changes) {
        if (!isSettingKey(key))
          throw new Error(`unknown session setting "${key}"`);
        if ((next.get(key) ?? null) !== before)
          throw new Error(`session setting "${key}" changed since it was read`);
        if (after === null) next.delete(key);
        else {
          const refusal = refusedPick(key, after);
          if (refusal !== null) throw new Error(refusal);
          next.set(key, after);
        }
      }
      return sessionConfigWith(config, settingPicksOf(next));
    };
    const disk = this.storage.read(session);
    const proposed = project(disk);
    return () => {
      // Other layer publications may have run since preflight.
      const latest = this.storage.read(session);
      const text = latest === disk ? proposed : project(latest);
      if (text !== latest) this.storage.write(session, text);
      this.held.set(session, digestOf(text));
      this.reached(session);
      return text;
    };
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
  take({ key, value, was }: ConfigPut): void {
    const text = this.landed(key, was, value);
    this.held.set(key, digestOf(text));
    if (text !== value) this.changed(key, text);
  }

  // [LAW:one-type-per-behavior] The session's layer as its file stands, read
  // as every session store's is: a file that cannot be read is held as none,
  // and stands on every bar by its own name until it answers.
  read(session: SessionId): SessionRead<string> {
    try {
      const value = this.storage.read(session);
      this.reached(session);
      return { value, dropped: [] };
    } catch (e) {
      const error = asError(e);
      this.failed(session, error);
      return {
        value: null,
        dropped: [{ session, part: null, why: error.message }],
      };
    }
  }

  // The session's layer written whole, as a continued session's copy is. A
  // file that refuses stands on every bar by its own name.
  put(session: SessionId, text: string | null): void {
    this.wrote(session, text);
  }

  // [LAW:dataflow-not-control-flow] The daemon's close: what is heard stops,
  // and a session handed after it is heard by nothing. Whether a write is
  // taken after the close is the ledger's to say (session-stores.ts).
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
    const disk = this.read(key);
    if (standingOf(disk) === "unreadable") return was;
    const text = sessionConfigLanded(disk.value, was, value);
    return text === disk.value || this.wrote(key, text) ? text : was;
  }

  // Whether the file took the text.
  private wrote(session: SessionId, text: string | null): boolean {
    try {
      this.storage.write(session, text);
      this.reached(session);
      return true;
    } catch (e) {
      this.failed(session, asError(e));
      return false;
    }
  }

  private reread(session: SessionId): void {
    const read = this.read(session);
    const digest = digestOf(read.value);
    if (
      standingOf(read) === "unreadable" ||
      !this.held.has(session) ||
      this.held.get(session) === digest
    )
      return;
    this.held.set(session, digest);
    this.changed(session, read.value);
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
