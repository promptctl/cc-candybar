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
import type { SetAside, Unread } from "./foundations/stored-file.js";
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
  readonly read?: (file: string) => string | null;
  readonly state: StateFileWrite | null;
}

// The last publication of a batch whose files are all it publishes: nothing
// lands after them.
export const NO_FINISH = (): void => {};

interface Restoration extends FileRewrite {
  readonly mode?: number;
}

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
  private readonly pending = new Map<string, Restoration & { entry: string }>();
  private loaded = false;
  private readonly journal: string;

  constructor(
    stateDir: string,
    private readonly write: WriteConfigFile,
  ) {
    this.journal = path.join(stateDir, "settings-recovery.json");
  }

  private load(): void {
    if (this.loaded) return;
    const text = readTextIfPresent(this.journal);
    if (text !== null) {
      const records: unknown = JSON.parse(text);
      if (!Array.isArray(records))
        throw new Error(`invalid settings recovery record in ${this.journal}`);
      for (const item of records) {
        if (
          !item ||
          typeof item.file !== "string" ||
          !path.isAbsolute(item.file) ||
          !(typeof item.was === "string" || item.was === null) ||
          !(typeof item.will === "string" || item.will === null) ||
          !(item.mode === undefined || Number.isInteger(item.mode))
        )
          throw new Error(`invalid file restoration in ${this.journal}`);
        const entry =
          item.entry ?? directoryEntries()(resolvedTarget(item.file));
        if (typeof entry !== "string" || !path.isAbsolute(entry))
          throw new Error(`invalid restoration entry in ${this.journal}`);
        this.pending.set(entry, { ...item, entry });
      }
    }
    this.loaded = true;
  }

  private keep(): void {
    if (this.pending.size)
      writeAtomic(
        this.journal,
        JSON.stringify([...this.pending.values()]),
        0o600,
      );
    else fs.rmSync(this.journal, { force: true });
  }

  remember(rewrite: Restoration): void {
    this.load();
    const file = directoryEntries()(resolvedTarget(rewrite.file));
    this.pending.set(file, { ...rewrite, entry: file });
    this.keep();
  }

  recover(): string[] {
    this.load();
    const restored: string[] = [];
    for (const [entry, record] of this.pending) {
      const file =
        directoryEntries()(resolvedTarget(record.file)) === entry
          ? record.file
          : entry;
      try {
        restoreFile({ ...record, file }, readTextIfPresent(file), this.write);
      } catch {
        continue;
      } // The guard and its original diagnostic still stand.
      this.pending.delete(entry);
      restored.push(file);
    }
    if (restored.length) this.keep();
    return restored;
  }

  holds(file: string): boolean {
    this.load();
    return this.pending.has(directoryEntries()(resolvedTarget(file)));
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
    for (const { file, was, will } of state === null
      ? rewrites
      : [...rewrites, state.rewrite]) {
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
          const record = { file, was, will, mode: removedMode };
          try {
            restoreFile(record, read ? read(file) : will, write);
          } catch (error) {
            recovery.remember(record);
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
