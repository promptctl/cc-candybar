// [LAW:one-source-of-truth] Which session each Claude Code process is
// showing, as its clients report it. A process that starts showing a session
// the host holds nothing of was showing another just before: `/clear` gives
// the conversation a new id, and the new session starts from what was kept
// for that one.

import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import { evictedPast, putNewest } from "../utils/recency.js";
import type { SessionId } from "./foundations/session-id.js";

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
  | "source-not-held"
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
    // `configDir`, or null for a process with no record.
    private readonly startOf: (configDir: string, pid: number) => string | null,
  ) {}

  // [LAW:types-are-the-program] Where this request's session came from, when
  // `fresh` says the host holds nothing of it and its process has just begun
  // to show it: undefined otherwise. A process id is reused once its process
  // ends, so the earlier session counts only when the process that showed it
  // started when this one did: a process with no record of its start
  // continues nothing.
  heard(req: CheckedRenderRequest, fresh: boolean): Continuity | undefined {
    const pid = req.hints.parentPid;
    const configDir = req.sourceConfigDir;
    if (pid === undefined || configDir === undefined)
      return fresh ? { kind: "none", why: "process-not-reported" } : undefined;
    const session = req.hookData.session_id;
    const before = this.shown.get(pid);
    // The steady state: no file read. The process keeps its place as one
    // still heard.
    if (before?.session === session) {
      putNewest(this.shown, pid, before);
      return undefined;
    }
    const start = this.startOf(configDir, pid);
    putNewest(this.shown, pid, { session, start });
    evictedPast(this.shown, MAX_PROCESSES);
    if (!fresh) return undefined;
    if (before === undefined)
      return { kind: "none", why: "process-showed-none" };
    if (start === null) return { kind: "none", why: "process-has-no-record" };
    return before.start === start
      ? { kind: "continues", session: before.session }
      : { kind: "none", why: "process-id-reused" };
  }
}
