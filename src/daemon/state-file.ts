// A stored JSON document with a read and a guarded update.
// [LAW:one-type-per-behavior] Every such file holds to one policy — absent is
// the store's empty value, anything else must read, and nothing is written
// over a file that does not: a write planned from a read that failed sets the
// file aside first (`setAside` in file-rewrites.ts) and starts from the empty
// value — so the policy is this one store, and each file supplies its path,
// empty value and parser.
//
// [LAW:effects-at-boundaries] The parsers are pure; the file is read and
// planned here and published by the shared file writer.

import { asError } from "../utils/atomic-write.js";
import type { FileRewrite } from "./file-rewrites.js";
import { ok, type Asked, type Ok } from "../utils/outcome.js";
import { readTextIfPresent } from "../utils/regular-text.js";
import {
  documentOf,
  readOrEmpty,
  type Unread,
} from "./foundations/stored-file.js";
export type { Unread } from "./foundations/stored-file.js";

export interface StateObservation<T> {
  readonly result: Ok<T> | Unread;
  // The file this result stands for, absent or not: what a watch follows.
  readonly file: string;
}

export interface StateFile<T> {
  readonly observe: () => StateObservation<T>;
  readonly read: () => Asked<T>;
  // The observed bytes and the changes an explicit update would publish.
  readonly plan: (next: (current: T) => T) => Planned<T>;
}

// [LAW:types-are-the-program] An update publishes nothing, or a rewrite of
// the file, so a file set aside is always written again at its name.
export interface Planned<T> {
  readonly value: T;
  readonly write: StateWrite | null;
}

export interface StateWrite {
  // A file that did not read, set aside before anything is written.
  readonly setAside: Unread | null;
  readonly rewrite: FileRewrite;
}

// [LAW:single-enforcer] What any write planned from an observation starts
// from. A file that read, or none, is the value it holds. One that did not is
// set aside, and the write starts from empty, so no store ever writes over
// bytes it could not read, and none has to wait for a person to repair the
// file before it saves again.
export function writeBase<T>(
  observed: StateObservation<T>,
  empty: T,
): { readonly current: T; readonly setAside: Unread | null } {
  const { result } = observed;
  return {
    current: readOrEmpty(result, empty),
    setAside: result.kind === "ok" ? null : result,
  };
}

// [LAW:one-source-of-truth] How every state file spells what it holds.
const textOf = (value: unknown): string =>
  `${JSON.stringify(value, null, 2)}\n`;

export function stateFile<T>(
  file: string,
  empty: T,
  parse: (doc: unknown) => Asked<T>,
  readText: (file: string) => string | null = readTextIfPresent,
): StateFile<T> {
  // The observed bytes ride along for the plan's restore.
  const observe = (): StateObservation<T> & {
    readonly text: string | null;
  } => {
    let text: string | null;
    try {
      text = readText(file);
    } catch (e) {
      const result: Unread = {
        kind: "failed",
        reason: asError(e).message,
        file,
      };
      return { result, file, text: null };
    }
    return {
      result: text === null ? ok(empty) : documentAt(file, text, parse),
      file,
      text,
    };
  };
  const plan = (next: (current: T) => T): Planned<T> => {
    const observed = observe();
    const { current, setAside } = writeBase(observed, empty);
    const value = next(current);
    // [LAW:one-source-of-truth] The same observation supplies both the
    // value and the precise bytes to restore if another write fails. A file
    // set aside is gone from its name before the write, so it restores as
    // absent there and the set-aside is undone after it.
    const write =
      setAside !== null || value !== current
        ? {
            setAside,
            rewrite: {
              file,
              was: setAside === null ? observed.text : null,
              will: textOf(value),
            },
          }
        : null;
    return { value, write };
  };
  return {
    observe: () => {
      const { text: _bytes, ...observed } = observe();
      return observed;
    },
    read: () => observe().result,
    plan,
  };
}

function documentAt<T>(
  file: string,
  text: string,
  parse: (doc: unknown) => Asked<T>,
): Ok<T> | Unread {
  const parsed = documentOf(text, parse);
  return parsed.kind === "ok"
    ? parsed
    : { kind: "failed", reason: `${file} ${parsed.reason}`, file };
}
