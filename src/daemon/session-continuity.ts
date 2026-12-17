// [LAW:one-source-of-truth] Which session each Claude Code process is
// showing, as its clients report it. A process that starts showing a session
// the host holds nothing of was showing another just before: `/clear` gives
// the conversation a new id, and the new session starts from what was kept
// for that one.

import { evictedPast, putNewest } from "../utils/recency.js";
import type { SessionId } from "./foundations/session-id.js";

// [LAW:types-are-the-program][LAW:parse-dont-validate] Whether a render
// request identified an agent process whose startup record can link
// `/clear` session continuity: both pid and the agent's record directory
// together, or absent. Host-only — never crosses the renderer wire.
export type ProcessRecordSource =
  | {
      readonly kind: "process";
      readonly pid: number;
      readonly recordDir: string;
    }
  | { readonly kind: "none" };

// [LAW:carrying-cost] Nothing says when a process ends, so the record is
// bounded by count: past it the process heard longest ago goes, which is one
// that has ended. A process still drawing is heard every tick, so it is never
// the one.
const MAX_PROCESSES = 256;

// [LAW:types-are-the-program] Where a session new to the host came from: the
// session its process was showing, or why the host ties it to none.
export type Continuity =
  | { readonly kind: "continues"; readonly session: SessionId }
  | {
      readonly kind: "none";
      readonly why:
        | "process-not-reported"
        | "process-showed-none"
        | "process-has-no-record"
        | "process-id-reused";
    };

// [LAW:types-are-the-program] What became of a new session continuing
// another: the source's files copied, or why nothing was. A source file that
// could not be read stands on every bar by its name.
export type Continued =
  | "copied"
  | "source-empty"
  | "source-unreadable"
  | "not-new";

// [LAW:nothing-unseen] What the log says of a new session: what tied it, or
// which fact was missing.
export const continuityFacts = (
  continuity: Continuity,
): Readonly<Record<string, string>> =>
  continuity.kind === "continues"
    ? { continuity: "continues", continues: continuity.session }
    : { continuity: continuity.why };

interface Shown {
  readonly session: SessionId;
  // When the process started, by Claude Code's own record of it, or null
  // when it keeps none (a headless run).
  readonly start: string | null;
}

export class SessionContinuity {
  private readonly shown = new Map<number, Shown>();

  constructor(
    // When the Claude Code process `pid` started, by its record under
    // `recordDir`, or null for a process with no record.
    private readonly startOf: (recordDir: string, pid: number) => string | null,
  ) {}

  // [LAW:types-are-the-program] Determine whether a new session continues the
  // previous session shown by the same Claude Code process, consuming the
  // ProcessRecordSource already parsed by checkRenderRequest. Returns
  // undefined when the session is not new or unchanged. A reused pid only
  // continues when the process start timestamp matches.
  observe(
    session: SessionId,
    source: ProcessRecordSource,
    isNewSession: boolean,
  ): Continuity | undefined {
    if (source.kind === "none")
      return isNewSession
        ? { kind: "none", why: "process-not-reported" }
        : undefined;
    const { pid, recordDir } = source;
    const previous = this.shown.get(pid);
    // Steady state: no file read; keep an active process fresh in the LRU.
    if (previous?.session === session) {
      putNewest(this.shown, pid, previous);
      return undefined;
    }
    const start = this.startOf(recordDir, pid);
    putNewest(this.shown, pid, { session, start });
    evictedPast(this.shown, MAX_PROCESSES);
    if (!isNewSession) return undefined;
    if (previous === undefined)
      return { kind: "none", why: "process-showed-none" };
    if (start === null) return { kind: "none", why: "process-has-no-record" };
    return previous.start === start
      ? { kind: "continues", session: previous.session }
      : { kind: "none", why: "process-id-reused" };
  }
}
