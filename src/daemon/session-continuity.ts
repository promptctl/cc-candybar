// [LAW:one-source-of-truth] Which session each Claude Code process is
// showing, as its clients report it. A process that starts showing a session
// the host holds nothing of was showing another just before: `/clear` gives
// the conversation a new id, and the new session starts from what was kept
// for that one.

import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import { putNewest } from "../utils/recency.js";
import type { SessionId } from "./foundations/session-id.js";

// As many processes as the host holds sessions of.
const MAX_PROCESSES = 256;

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

  // [LAW:types-are-the-program] The session this request's process was
  // showing before this one, when `fresh` says the host holds nothing of this
  // one. A process id is reused once its process ends, so the earlier session
  // counts only when the process that showed it started when this one did:
  // a process with no record of its start continues nothing.
  heard(req: CheckedRenderRequest, fresh: boolean): SessionId | undefined {
    const pid = req.hints.parentPid;
    const configDir = req.sourceConfigDir;
    if (pid === undefined || configDir === undefined) return undefined;
    const session = req.hookData.session_id;
    const before = this.shown.get(pid);
    // The steady state: one lookup, and no file read.
    if (before?.session === session) return undefined;
    const start = this.startOf(configDir, pid);
    putNewest(this.shown, pid, { session, start });
    for (const oldest of this.shown.keys()) {
      if (this.shown.size <= MAX_PROCESSES) break;
      this.shown.delete(oldest);
    }
    return fresh &&
      before !== undefined &&
      start !== null &&
      before.start === start
      ? before.session
      : undefined;
  }
}
