import { applyChanges, diffChanges } from "../config/config-changes.js";
// [LAW:single-enforcer] The config files and repository decisions from one
// turn share a batch and its reverse-order restoration. Each rewrite carries
// the bytes its plan observed.
import fs from "node:fs";
import { directoryEntries } from "../utils/directory-entry.js";
import path from "node:path";
import { readTextIfPresent } from "../utils/regular-text.js";
import { randomUUID } from "node:crypto";
import {
  asError,
  filePermissions,
  resolvedTarget,
  writeAtomic,
} from "../utils/atomic-write.js";
import {
  failureKept,
  keptFailure,
  toldWhenChanged,
  type KeptFailure,
  type SetAside,
  type StoreReport,
  type Unread,
} from "./foundations/stored-file.js";
import { nothing } from "../utils/nothing.js";
import { UndoLog, type UndoFailure } from "../utils/undo-log.js";

export interface FileRewrite {
  readonly file: string;
  readonly was: string | null;
  readonly will: string | null;
}

// [LAW:effects-at-boundaries] A publication replaces one file or leaves its
// prior bytes in place. Restoration uses the same operation as publication.
export type WriteConfigFile = (
  file: string,
  text: string | null,
  mode?: number,
) => void;

export const writeConfigFile: WriteConfigFile = (file, text, mode) =>
  text === null
    ? fs.rmSync(resolvedTarget(file), { force: true })
    : writeAtomic(file, text, mode);

// [LAW:single-enforcer] The one set-aside of a stored file that did not read,
// for every store that keeps one. What goes is the file its bytes sit in, a
// link's target, which is the file a write through the link would replace,
// and it goes to an unsearched name beside itself. So the link stays a link,
// and the next write creates a fresh target. Returns where the bytes went.
export function setAside(file: string): Pick<SetAside, "from" | "to"> {
  const from = resolvedTarget(file);
  const to = `${from}.unread-${randomUUID()}`;
  fs.renameSync(from, to);
  return { from, to };
}

// [LAW:types-are-the-program] A failed publication with failed restorations
// carries the specific paths that need to be observed again.
export type RevisionWrite =
  | {
      readonly kind: "ok";
      readonly files: readonly string[];
      // Where the batch set an unread file aside, if it did.
      readonly setAside: SetAside | null;
    }
  | { readonly kind: "failed"; readonly error: Error }
  | {
      readonly kind: "incomplete";
      readonly error: Error;
      readonly unrestored: readonly [UndoFailure, ...UndoFailure[]];
    };

// [LAW:types-are-the-program] A state file's write: its rewrite, and the
// file that did not read there, set aside before anything is written. One
// value, so a file set aside is always written again at its name.
export interface StateFileWrite {
  readonly setAside: Unread | null;
  readonly rewrite: FileRewrite;
}

// One turn's batch: the config rewrites, and a state file's write.
export interface Revisions {
  readonly rewrites: Iterable<FileRewrite>;
  // Last atomic publication (the session layer). Its failure restores the preceding files.
  readonly finish: () => void;
  // Keeps a restoration that failed, for the next click to retry.
  readonly recovery: Pick<RewriteRecovery, "remember">;
  // A file as it stands when its restoration runs, so an edit made to it
  // since the batch wrote it is kept.
  readonly read: (file: string) => string | null;
  readonly state: StateFileWrite | null;
}

// The last publication of a batch whose files are all it publishes: nothing
// lands after them.
export const NO_FINISH: () => void = nothing;

// How a file is put back as it was.
export interface Restoration extends FileRewrite {
  // [LAW:no-ambient-temporal-coupling] The directory entry the write landed
  // in, resolved before its batch wrote anything: a restoration that fails is
  // kept and told by it, with no walk of a path that may no longer resolve.
  readonly entry: string;
  readonly mode?: number;
}

// A restoration still owed, with the failure that left it owed.
type Pending = Restoration & { readonly error: KeptFailure };

// The store's name on a bar, for a journal that does not read.
const STORE = "Settings recovery";

// What a record of a build that kept no failure is told by.
const NO_FAILURE_KEPT: KeptFailure = {
  message: "the build that recorded it kept no reason",
};

// [LAW:parse-dont-validate] The journal's text as the pending set it holds,
// by directory entry. A text that is no such set throws why, naming the
// journal. A record of a build that kept no entry takes its file's, and one
// of a build that kept no failure is told by a failure that says so.
function pendingIn(text: string | null, journal: string): Map<string, Pending> {
  const pending = new Map<string, Pending>();
  if (text === null) return pending;
  let records: unknown;
  try {
    records = JSON.parse(text);
  } catch (e) {
    throw new Error(`${journal} is not JSON: ${asError(e).message}`);
  }
  if (!Array.isArray(records))
    throw new Error(`invalid settings recovery record in ${journal}`);
  for (const item of records) {
    if (
      !item ||
      typeof item.file !== "string" ||
      !path.isAbsolute(item.file) ||
      !(typeof item.was === "string" || item.was === null) ||
      !(typeof item.will === "string" || item.will === null) ||
      !(item.mode === undefined || Number.isInteger(item.mode))
    )
      throw new Error(`invalid file restoration in ${journal}`);
    const entry = item.entry ?? directoryEntries()(resolvedTarget(item.file));
    if (typeof entry !== "string" || !path.isAbsolute(entry))
      throw new Error(`invalid restoration entry in ${journal}`);
    const error = item.error ?? NO_FAILURE_KEPT;
    if (
      !error ||
      typeof error.message !== "string" ||
      !(error.code === undefined || typeof error.code === "string")
    )
      throw new Error(`invalid restoration failure in ${journal}`);
    pending.set(entry, { ...item, entry, error });
  }
  return pending;
}

// [LAW:types-are-the-program] The pending set as a host holds it: not read
// from its journal yet, read, or refused, with why, which every use of the
// set then throws.
type Held =
  | { readonly kind: "unread" }
  | { readonly kind: "read"; readonly pending: ReadonlyMap<string, Pending> }
  | { readonly kind: "refused"; readonly error: Error };

// [LAW:no-silent-failure] What a recovery tells of one file it owes a
// restoration: why the restoration last failed, the error whole, or null once
// the file is restored.
export interface RestorationStanding {
  // [LAW:one-source-of-truth] The directory entry the failed write landed in:
  // the one identity of a restoration, for whoever keeps or tells it.
  readonly entry: string;
  // The file as the failed write's own outcome spelled it, so every message
  // about it names it alike.
  readonly file: string;
  readonly unrestored: Error | null;
}

// [LAW:one-source-of-truth] How every bar says a file is still unrestored.
export const unrestoredText = (file: string, error: Error): string =>
  `${file} still contains the result of a failed settings write: restoration failed, so no setting will be saved to this file until restoration succeeds; restoration is retried on each click — ${error.message}`;

function restoreFile(
  { file, was, will, mode }: Restoration,
  current: string | null,
  write: WriteConfigFile,
): void {
  if (current === was) return;
  if (current === will) return write(file, was, mode);
  const inverse = diffChanges(will, was);
  const restored = applyChanges(current, inverse);
  if (restored.kind === "applied") return write(file, restored.text, mode);
  // A previous recovery may have landed before its receipt was removed.
  if (applyChanges(current, diffChanges(was, will)).kind === "applied") return;
  throw new Error(`${file} changed after publication`);
}

// Failed restorations are shared by every renderer and retained over host
// restarts. Only a read-matching inverse may write a file during recovery.
export class RewriteRecovery {
  // What is owed: the restorations a failed write left pending.
  private held: Held = { kind: "unread" };
  private readonly journal: string;
  // [LAW:no-silent-failure] What every bar hears of a restoration: the
  // failure its file is unrestored by, when its cause is new, and its
  // landing. A retry has no caller to fail: its click goes on, so this is the
  // one way a file still unrestored reaches every bar.
  // [LAW:one-source-of-truth] What a bar was last told is the teller's own,
  // apart from what is owed: its telling reads and changes nothing of the
  // set.
  private readonly tell: (
    restoration: Restoration,
    unrestored: Error | null,
  ) => void;

  constructor(
    stateDir: string,
    private readonly write: WriteConfigFile,
    told: (standing: RestorationStanding) => void,
  ) {
    this.journal = path.join(stateDir, "settings-recovery.json");
    this.tell = toldWhenChanged(
      ({ entry }) => entry,
      ({ entry, file }, unrestored) => told({ entry, file, unrestored }),
    );
  }

  // [LAW:single-enforcer] The one owner of what is owed. The set's membership
  // changes when a restoration is remembered, `left` the failure that left
  // its file owed, and when a retry lands, `left` null, and at no other time.
  // Each change is kept in the journal, then held, then handed to the teller.
  // So no bar is told of a restoration the journal does not hold, a journal
  // that refuses a change leaves the set as it was and throws why, and
  // nothing a telling does changes what is owed.
  private owes(restoration: Restoration, left: Error | null): void {
    const pending = new Map(this.pending());
    if (left === null) pending.delete(restoration.entry);
    else
      pending.set(restoration.entry, {
        ...restoration,
        error: keptFailure(left),
      });
    if (pending.size === 0) fs.rmSync(this.journal, { force: true });
    else
      writeAtomic(this.journal, JSON.stringify([...pending.values()]), 0o600);
    this.held = { kind: "read", pending };
    this.tell(restoration, left);
  }

  // [LAW:no-silent-failure] The set, for a host that read it. One whose
  // journal did not read says why at every use, so a click fails by the
  // journal's own error; one not read yet is the host's own defect.
  private pending(): ReadonlyMap<string, Pending> {
    switch (this.held.kind) {
      case "read":
        return this.held.pending;
      case "refused":
        throw this.held.error;
      case "unread":
        throw new Error(`${this.journal} is used before its host read it`);
    }
  }

  // [LAW:no-ambient-temporal-coupling] Read once, as its host starts, so a
  // file left unrestored before a restart stands from the first frame: what
  // the journal holds is held, then each restoration is handed to the teller
  // by the failure its record keeps. Returns what the stores' own path has to
  // say of the read: nothing when the journal read, and why when it did not.
  // It never throws for a journal.
  load(): readonly StoreReport[] {
    if (this.held.kind !== "unread")
      throw new Error(`${this.journal} is read twice`);
    let pending: ReadonlyMap<string, Pending>;
    try {
      pending = pendingIn(readTextIfPresent(this.journal), this.journal);
    } catch (thrown) {
      const error = asError(thrown);
      this.held = { kind: "refused", error };
      return [
        {
          store: STORE,
          file: this.journal,
          found: { kind: "refused", reason: error.message },
        },
      ];
    }
    this.held = { kind: "read", pending };
    for (const restoration of pending.values())
      this.tell(restoration, failureKept(restoration.error));
    return [];
  }

  // A restoration that failed with `error`, owed from here for the next click
  // to retry. `error` is the failure its journal record keeps.
  remember(restoration: Restoration, error: Error): void {
    this.owes(restoration, error);
  }

  // Every pending restoration retried: the files restored. One that fails
  // again is owed as it was, so the guard on its file stands and its journal
  // record keeps the failure that left it owed: only the bars hear a retry's
  // failure.
  recover(): string[] {
    const restored: string[] = [];
    for (const restoration of this.pending().values()) {
      let file: string;
      try {
        file =
          directoryEntries()(resolvedTarget(restoration.file)) ===
          restoration.entry
            ? restoration.file
            : restoration.entry;
        restoreFile(
          { ...restoration, file },
          readTextIfPresent(file),
          this.write,
        );
      } catch (thrown) {
        this.tell(restoration, asError(thrown));
        continue;
      }
      this.owes(restoration, null);
      restored.push(file);
    }
    return restored;
  }

  holds(file: string): boolean {
    return this.pending().has(directoryEntries()(resolvedTarget(file)));
  }
}

export function writeRevisions(
  { rewrites, state, finish, recovery, read }: Revisions,
  write: WriteConfigFile,
): RevisionWrite {
  const log = new UndoLog();
  const files: string[] = [];
  // [LAW:no-ambient-temporal-coupling] The set-aside lands first, so no
  // rewrite can touch the bytes it keeps, and it is undone last.
  let aside: SetAside | null = null;
  const unread = state === null ? null : state.setAside;
  try {
    // [LAW:no-ambient-temporal-coupling] Each file's directory entry is
    // resolved before anything lands, so a restoration that fails is kept by
    // it whatever has become of the path since.
    const entryOf = directoryEntries();
    const planned = [
      ...(state === null ? rewrites : [...rewrites, state.rewrite]),
    ].map((rewrite) => ({
      ...rewrite,
      entry: entryOf(resolvedTarget(rewrite.file)),
    }));
    if (unread !== null) {
      const kept: SetAside = {
        file: unread.file,
        reason: unread.reason,
        ...setAside(unread.file),
      };
      aside = kept;
      files.push(kept.to);
      log.landed(kept.from, () => {
        try {
          fs.renameSync(kept.to, kept.from);
        } catch (rollback) {
          // [LAW:no-silent-failure] The one path where the bytes stay aside:
          // the failure says where they are.
          const { message } = asError(rollback);
          throw new Error(`${message} — its bytes are kept at ${kept.to}`);
        }
      });
    }
    for (const { file, was, will, entry } of planned) {
      // [LAW:effects-at-boundaries] A removed file loses its mode with its
      // directory entry. Capture it before unlink so restoration can stage
      // the original permissions before making the file visible again.
      const removedMode =
        will === null && was !== null ? filePermissions(file) : undefined;
      write(file, will);
      files.push(file);
      // Removing a file already absent leaves no previous entry to restore.
      if (will !== null || removedMode !== undefined)
        log.landed(file, () => {
          const record = { file, was, will, entry, mode: removedMode };
          try {
            restoreFile(record, read(file), write);
          } catch (error) {
            recovery.remember(record, asError(error));
            throw error;
          }
        });
    }
    finish();
    return { kind: "ok", files, setAside: aside };
  } catch (cause) {
    const error = asError(cause);
    const [first, ...remaining] = log.undo();
    return first === undefined
      ? { kind: "failed", error }
      : { kind: "incomplete", error, unrestored: [first, ...remaining] };
  }
}
