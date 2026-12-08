// [LAW:single-enforcer] The config files and repository decisions from one
// turn share a batch and its reverse-order restoration. Each rewrite carries
// the bytes its plan observed.
import fs from "node:fs";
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
  readonly state: StateFileWrite | null;
}

export function writeRevisions(
  { rewrites, state }: Revisions,
  write: WriteConfigFile = writeConfigFile,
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
        log.landed(file, () => write(file, was, removedMode));
    }
    return { kind: "ok", files, setAside: aside };
  } catch (cause) {
    const error = asError(cause);
    const [first, ...remaining] = log.undo();
    return first === undefined
      ? { kind: "failed", error }
      : { kind: "incomplete", error, unrestored: [first, ...remaining] };
  }
}
