// [LAW:one-source-of-truth] Which session each Claude Code process is
// showing, as its clients report it. A process that starts showing a session
// the host holds nothing of was showing another just before: `/clear` gives
// the conversation a new id, and the new session starts from what was kept
// for that one.

import { observable, runInAction } from "mobx";
import { evictedPast } from "../utils/recency.js";
import type { SessionId } from "./foundations/session-id.js";

// [LAW:types-are-the-program][LAW:parse-dont-validate] Whether a render
// request identified the agent process it draws for, and where that agent
// keeps the startup records that link `/clear` session continuity, if it
// keeps any. Host-only — never crosses the renderer wire.
export type ProcessRecordSource =
  | {
      readonly kind: "process";
      readonly pid: number;
      readonly recordDir: string;
    }
  | { readonly kind: "process-without-records"; readonly pid: number }
  | { readonly kind: "none" };

// [LAW:carrying-cost] The host doesn't see every process exit. Keep the
// processes heard most recently, including one still drawing every tick.
const MAX_PROCESSES = 256;

// [LAW:types-are-the-program] What the host knew before taking the request
// up. Only a new session has a predecessor or a reason none could be found.
export type Arrival =
  | { readonly kind: "known" }
  | { readonly kind: "continues"; readonly session: SessionId }
  | {
      readonly kind: "fresh";
      readonly why:
        | "process-not-reported"
        | "process-showed-none"
        | "agent-keeps-no-records"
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
  arrival: Exclude<Arrival, { kind: "known" }>,
): Readonly<Record<string, string>> =>
  arrival.kind === "continues"
    ? { continuity: arrival.kind, continues: arrival.session }
    : { continuity: arrival.why };

interface Shown {
  readonly session: SessionId;
  // When the process started, by Claude Code's own record of it, or null
  // when it keeps none (a headless run).
  readonly start: string | null;
}

export class SessionContinuity {
  // [LAW:no-ambient-temporal-coupling] Observable, so what a process shows
  // re-runs every answer that depends on it, the moment a request says so.
  private readonly shown = observable.map<number, Shown>({}, { deep: false });
  // [LAW:carrying-cost] The processes, heard longest ago first. Plain, since
  // a process drawing the same session again changes no fact anyone reads.
  private readonly recency = new Set<number>();

  constructor(
    // When the Claude Code process `pid` started, by its record under
    // `recordDir`, or null for a process with no record.
    private readonly startOf: (recordDir: string, pid: number) => string | null,
  ) {}

  // The session process `pid` last asked a statusline for, or undefined for
  // one never heard.
  requested(pid: number): SessionId | undefined {
    return this.shown.get(pid)?.session;
  }

  // [LAW:one-source-of-truth] A known session can still be the next /clear's
  // predecessor. Keep the process record current even on a resume.
  observe(
    session: SessionId,
    source: ProcessRecordSource,
    isNewSession: boolean,
  ): Arrival {
    if (source.kind === "none")
      return isNewSession
        ? { kind: "fresh", why: "process-not-reported" }
        : { kind: "known" };
    const { pid } = source;
    this.recency.delete(pid);
    this.recency.add(pid);
    const previous = this.shown.get(pid);
    // Steady state: no file read and no write.
    if (previous?.session === session) return { kind: "known" };
    const start =
      source.kind === "process" ? this.startOf(source.recordDir, pid) : null;
    runInAction(() => {
      this.shown.set(pid, { session, start });
      for (const gone of evictedPast(this.recency, MAX_PROCESSES))
        this.shown.delete(gone);
    });
    if (!isNewSession) return { kind: "known" };
    if (previous === undefined)
      return { kind: "fresh", why: "process-showed-none" };
    if (source.kind === "process-without-records")
      return { kind: "fresh", why: "agent-keeps-no-records" };
    if (start === null) return { kind: "fresh", why: "process-has-no-record" };
    return previous.start === start
      ? { kind: "continues", session: previous.session }
      : { kind: "fresh", why: "process-id-reused" };
  }
}
