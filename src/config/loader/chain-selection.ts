// [LAW:decomposition] Which of a chain's files the bar takes, and what a write
// is blamed for: pure rules over loads the loader made, apart from how a file
// is parsed, merged or validated.

import type { LoadSource } from "../config-snapshot.js";
import { BrokenFileError, ConfigError } from "./diagnostics.js";

// What a write rule reads of a load: the files it left out.
interface Judged {
  readonly broken: readonly BrokenFileError[];
}

// Every non-empty subset of `files`, chain order kept within each: the
// largest first, and of one size, the one keeping lower files first — so the
// first that loads leaves files out in favour of those beneath them. The
// chain holds at most a user, a project and a local file, so this is at most
// seven sets, and a good chain stops at the first.
export function* largestFirst<T>(files: readonly T[]): Generator<readonly T[]> {
  for (let size = files.length; size >= 1; size--)
    yield* subsetsOfSize(files, size);
}

function* subsetsOfSize<T>(
  files: readonly T[],
  size: number,
): Generator<readonly T[]> {
  if (size === 0) {
    yield [];
    return;
  }
  for (let i = 0; i + size <= files.length; i++)
    for (const rest of subsetsOfSize(files.slice(i + 1), size - 1))
      yield [files[i]!, ...rest];
}

// [LAW:single-enforcer] Each file of `chain` that could not be read, as the
// broken file it is: what a load leaves out, and what an open edit's preview,
// which pinned the file's text before the read failed, says it can no longer
// write.
export function unreadableFiles(
  chain: LoadSource["chain"],
): readonly BrokenFileError[] {
  return chain.flatMap(({ path, content }) =>
    content.kind === "unreadable"
      ? [
          new BrokenFileError(
            path,
            new ConfigError(path, [
              { path: "", message: `could not be read: ${content.error}` },
            ]),
          ),
        ]
      : [],
  );
}

/**
 * Why a write is refused, given the chain its files load to before it and
 * after it, or null when it is not: it is to blame for every file it writes
 * that the chain after leaves out, and every other file the chain after
 * leaves out that the chain before did not.
 *
 * [LAW:single-enforcer] The one rule a click's write and the host's landing of
 * it are both refused by, in one wording. A file already broken elsewhere in
 * the chain is its author's, and refuses no write that leaves it as it was.
 */
export function writeRefusal(
  was: Judged,
  will: Judged,
  written: ReadonlySet<string>,
): string | null {
  const broken = will.broken.filter(
    (e) => written.has(e.file) || !leftOut(was, e.file),
  );
  return broken.length === 0
    ? null
    : `a config file would not load after this click — ${broken.map((e) => e.message).join("\n")}`;
}

// [LAW:one-source-of-truth] Whether `chain` leaves the file at `path` out as
// broken: what it took, and a file absent from the disk, are not.
export function leftOut(chain: Judged, path: string): boolean {
  return chain.broken.some((e) => e.file === path);
}
