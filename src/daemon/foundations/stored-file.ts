// What a stored file's load says of what it could not use, shared by the
// host's stores, their parsers and the repository gate.
import type { Asked } from "../../utils/outcome.js";
import type { SessionId } from "./session-id.js";
import { readOr, type Read } from "../../renderer-interface/wire-read.js";

// [LAW:one-source-of-truth] How every stored file that did not read is said:
// what could not be read and why, then where its bytes are now and what that
// means.
export const unreadText = (reason: string, where: string): string =>
  `could not be read: ${reason} — ${where}`;

// [LAW:types-are-the-program] A read that failed names the location that did
// not read, so a write planned from it knows what to set aside. Its reason
// starts with that location, as the reader's and the parse's reasons do.
export interface Unread {
  readonly kind: "failed";
  readonly reason: string;
  readonly file: string;
}

// [LAW:single-enforcer] What a stored file that did not read holds for every
// reader and every write planned from it: its store's empty value. Nothing
// it held is trusted, and its bytes are set aside before any write.
export const readOrEmpty = <T>(
  result:
    | { readonly kind: "ok"; readonly value: T }
    | { readonly kind: "failed" },
  empty: T,
): T => (result.kind === "ok" ? result.value : empty);

// An unread file as it was set aside: the name it was read under and why it
// did not read, and the file its bytes sat in (a link's target) and where
// they are now.
export interface SetAside {
  readonly file: string;
  readonly reason: string;
  readonly from: string;
  readonly to: string;
}

// [LAW:types-are-the-program] What a load gave up of one session, and why
// this build refuses it: the session whole, or a part of its value.
export interface DroppedPart {
  // The part, or null for the session whole.
  readonly part: string | null;
  readonly why: string;
}

export interface Dropped extends DroppedPart {
  readonly session: string;
}

// A session's value as a load keeps it, and what of it the load gave up.
export interface Kept<V> {
  readonly value: V;
  readonly dropped: readonly DroppedPart[];
}

export const kept = <V>(
  value: V,
  dropped: readonly DroppedPart[] = [],
): Asked<Kept<V>> => ({ kind: "ok", value: { value, dropped } });

// [LAW:types-are-the-program] What a store found of its file: none, a file
// that read (and what of it this build dropped), one that did not, set aside
// under `to`, or files that could not be listed, which nothing is saved over.
export type Found =
  | { readonly kind: "absent" }
  | {
      readonly kind: "read";
      readonly sessions: number;
      readonly dropped: readonly Dropped[];
    }
  | { readonly kind: "set-aside"; readonly reason: string; readonly to: string }
  | { readonly kind: "refused"; readonly reason: string };

// [LAW:single-enforcer] A stored document from its text: the value its
// parse keeps, or why not, read after the name of the file it came from.
export function documentOf<T>(
  text: string,
  parse: (doc: unknown) => Asked<T>,
): Asked<T> {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    // [LAW:one-way-deps] JSON.parse with no reviver throws only a SyntaxError,
    // so its message is read without the node-only error helper: the
    // portable renderer imports this module.
    return {
      kind: "failed",
      reason: `is not JSON: ${(e as SyntaxError).message}`,
    };
  }
  return parse(doc);
}

// [LAW:one-type-per-behavior] What one per-session file holds: the name its
// log lines say, the file it is in a session's directory, each session's
// value as the file keeps it, and as a load parses it back, or why not, read
// after the file's name. A value the parse keeps can still give up parts
// this build reads nothing of, each named in what the load dropped.
export interface SessionFileKind<V> {
  readonly name: string;
  readonly file: string;
  readonly record: (value: V) => unknown;
  readonly parse: (value: unknown) => Asked<Kept<V>>;
}

// [LAW:one-type-per-behavior] A kind whose file holds one value of a wire
// type: read by the parse the wire reads it with, then held to what the
// shape cannot say by `checked`. [LAW:single-enforcer] A value this build
// cannot read refuses the file, which is dropped as every unreadable session
// file is.
export function wireKind<V>(
  name: string,
  file: string,
  read: Read<V>,
  checked: (value: V) => Asked<Kept<V>>,
): SessionFileKind<V> {
  return {
    name,
    file,
    record: (value) => value,
    parse: (value) =>
      readOr(
        (raw) => checked(read(raw)),
        value,
        (unread) => ({ kind: "failed", reason: unread.message }),
      ),
  };
}

// [LAW:types-are-the-program] What a per-session file's load holds: its
// sessions, and what the load found of them. A per-session store is never
// set aside whole: a session's file that did not read is that session's
// alone, and a root that could not be listed is every session's files,
// refused. How many sessions it holds is its map's, counted by its holder.
export interface Loaded<V> {
  readonly sessions: ReadonlyMap<SessionId, V>;
  readonly found:
    | { readonly kind: "absent" }
    | { readonly kind: "read"; readonly dropped: readonly Dropped[] }
    | Extract<Found, { kind: "refused" }>;
}

// [LAW:one-type-per-behavior] One report for every store that keeps a file:
// the per-session stores at their load, the repository answers when a write
// sets their book aside.
export interface StoreReport {
  // The store, as the bar names it.
  readonly store: string;
  readonly file: string;
  readonly found: Found;
}

// [LAW:no-silent-failure] A file that does not hold what the daemon last
// meant to write it: a per-session file behind what the daemon holds (one
// whose files could not be listed, which nothing is saved to while this
// daemon runs, or one whose last write failed), or a config file a failed
// settings write left changed, whose restoration failed. It stands on every
// bar, about its file, until a write lands.
export interface StoreUnsavedWarning {
  readonly kind: "store-unsaved";
  readonly file: string;
  readonly message: string;
}

// What one write of a per-session file came to, its error kept whole. Nothing
// pending is landed: an earlier write landed it.
export type Landed =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: Error };
export const LANDED: Landed = { ok: true };

// What a store tells the daemon after a write: why its file is behind what
// the daemon holds, the failing write's error whole, or null once a write has
// landed.
export interface StoreStanding {
  // The store, as the bar names it.
  readonly store: string;
  readonly file: string;
  readonly behind: Error | null;
}

// What a failed write came to, as the same thing every time its cause is: a
// system error's code, or the message of an error that has none. The message
// is not the cause of a system error: a failed write's names a staged file
// unique to the attempt.
const causeOf = (error: Error): string =>
  (error as Error & { readonly code?: string }).code ?? error.message;

// [LAW:one-source-of-truth] A failure as a journal keeps it, to be told again
// to a host that starts later: its message, and the code a system error's
// cause is, so the one told again is the same standing as the one kept.
export interface KeptFailure {
  readonly message: string;
  readonly code?: string;
}

export const keptFailure = (error: Error): KeptFailure => {
  const { code } = error as Error & { readonly code?: unknown };
  return { message: error.message, ...(typeof code === "string" && { code }) };
};

export const failureKept = ({ message, code }: KeptFailure): Error =>
  Object.assign(new Error(message), code === undefined ? {} : { code });

// [LAW:single-enforcer] How a file's standing reaches whoever shows it, for
// every teller of one: told when it changes. `failed` is the write's error,
// or null for one that landed. A failure is the same standing while its cause
// is, and a subject no failure was told of is not told it landed.
// `identityOf` is what makes two tellings the same subject's.
// [LAW:one-source-of-truth] What it records is what was last told, and
// nothing else rides on it: `told` is skipped while a cause stands, so a
// caller changes what it keeps of a subject before it calls this, never
// inside `told`.
export function toldWhenChanged<Subject>(
  identityOf: (subject: Subject) => string,
  told: (subject: Subject, failed: Error | null) => void,
): (subject: Subject, failed: Error | null) => void {
  // The cause each standing failure was told by.
  const causes = new Map<string, string>();
  return (subject, failed) => {
    const identity = identityOf(subject);
    if (failed === null) {
      if (!causes.delete(identity)) return;
    } else {
      const cause = causeOf(failed);
      if (causes.get(identity) === cause) return;
      causes.set(identity, cause);
    }
    told(subject, failed);
  };
}

// [LAW:one-type-per-behavior] Whoever hears what a storage's writes came to:
// every storage tells its holder through one of these.
export class Landings {
  private readonly listeners: Array<(landed: Landed) => void> = [];

  listen(listener: (landed: Landed) => void): void {
    this.listeners.push(listener);
  }

  tell(landed: Landed): Landed {
    for (const listener of this.listeners) listener(landed);
    return landed;
  }
}

// [LAW:one-source-of-truth] How every per-session file says it is behind
// what the daemon holds, whichever write found it.
export const behindText = (store: string, file: string, error: Error): string =>
  `${store} (${file}) has not been saved: the file retains its last saved contents, and unsaved changes will be lost if the daemon restarts — ${error.message}`;

// [LAW:one-source-of-truth] What the bar says of a store's file, or null for
// one with nothing to say: a file kept aside, one nothing is saved to, and
// what a load dropped, grouped by what and why so a renamed key dropped from
// every session is one line. An unread reason already names its file.
export function reportText({ store, file, found }: StoreReport): string | null {
  switch (found.kind) {
    case "absent":
      return null;
    case "set-aside":
    case "refused":
      return unreadReport(store, found);
    case "read":
      return found.dropped.length === 0
        ? null
        : `${store} (${file}): the following entries could not be read and were discarded during load: ${droppedText(found.dropped, SHOWN_SESSIONS)}`;
  }
}

// [LAW:nothing-unseen] The log's line for every report, so a store that
// found nothing is told apart from one that never looked. The bar's event
// leaves, so the log is what keeps every dropped session's name.
export function reportLine(report: StoreReport): string {
  const { store, file, found } = report;
  switch (found.kind) {
    case "absent":
      return `${store}: no file at ${file}; the store is empty`;
    case "read":
      return `${store}: read ${file}, sessions=${found.sessions} dropped=${found.dropped.length}${found.dropped.length === 0 ? "" : `: ${droppedText(found.dropped, Infinity)}`}`;
    case "set-aside":
    case "refused":
      return unreadReport(store, found);
  }
}

function unreadReport(
  store: string,
  found: Extract<Found, { kind: "set-aside" | "refused" }>,
): string {
  const where =
    found.kind === "set-aside"
      ? `the original was retained as ${found.to}, and the store restarted empty`
      : "no data will be saved to it until the daemon restarts";
  return `${store} ${unreadText(found.reason, where)}`;
}

const SHOWN_SESSIONS = 3;

// The sessions named per group: the bar's line names a few, the log all.
function droppedText(dropped: readonly Dropped[], shown: number): string {
  const groups = new Map<string, string[]>();
  for (const { session, part, why } of dropped) {
    const what = part === null ? `a session (${why})` : `${part} (${why})`;
    const sessions = groups.get(what);
    if (sessions === undefined) groups.set(what, [session]);
    else sessions.push(session);
  }
  return [...groups]
    .map(([what, sessions]) => {
      const named = sessions.slice(0, shown).map((s) => JSON.stringify(s));
      const more = sessions.length - named.length;
      return `${what} in ${named.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
    })
    .join("; ");
}
