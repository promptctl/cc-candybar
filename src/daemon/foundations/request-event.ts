import type { RequestId } from "../../renderer-interface/interface.js";
import type { Monotonic } from "../../time.js";
import type { LogLevel } from "../../utils/logger";
import { eventLine, type Field } from "../../utils/logfmt.js";
import type { Failure } from "./verb-error.js";

// The requests that write an event: a statusline render and a click.
export type RequestKind = "render" | "click";

// [LAW:nothing-unseen] A request as its connection accepted it: which one, in
// the order the daemon accepted them, and when, on the monotonic clock. The id
// is the request's correlation id: its event records it, and a TIMEOUT reply
// carries it, so a client told TIMEOUT finds what its own request became.
export interface Acceptance {
  readonly id: RequestId;
  readonly at: Monotonic;
  // [LAW:effects-at-boundaries] A connection can lose the recipient while
  // the renderer is still busy. Embedded requests have no socket to lose.
  readonly lost?: AbortSignal;
}

// How one request ended. A request the daemon refused and one whose handler
// threw are outcomes of the same unit of work as one that succeeded, so the
// one event records all three (brandon-unfiled-3248.87p): `bad-request` is
// the client's fault, `threw` the daemon's — a program it ran, or a bug —
// and its stack says which.
export type RequestOutcome = { readonly kind: "ok" } | Failure;

// What a request has learned so far, in the order it learned it. A request
// that stops early carries only the facts it reached, so a field absent from
// the event means "not reached", never "none" (which each field spells `-`).
export type RequestFacts = Field[];

export function noteFacts(
  facts: RequestFacts,
  learned: Readonly<Record<string, string>>,
): void {
  for (const entry of Object.entries(learned)) facts.push(entry);
}

// [LAW:single-enforcer] The level an outcome is logged at, on a request's
// event and on a turn's line alike: a close that cut a click off, or a client
// that left, failed at nothing of its own.
export const LEVEL: Record<RequestOutcome["kind"], LogLevel> = {
  ok: "info",
  "bad-request": "warn",
  threw: "error",
  closing: "info",
  abandoned: "info",
  // The supervisor says the renderer's end once, as a warning; a request
  // that found none says it on its own event.
  down: "warn",
};

// The outcome's own detail: a failure's detail carries an Error's stack.
function detailOf(outcome: RequestOutcome): RequestFacts {
  switch (outcome.kind) {
    case "ok":
      return [];
    case "bad-request":
      return [["problems", outcome.message]];
    case "threw":
      return [["error", outcome.detail]];
    case "closing":
      return [["closing", outcome.message]];
    case "abandoned":
      return [["abandoned", "1"]];
    case "down":
      return [["down", outcome.message]];
  }
}

// [LAW:nothing-unseen][LAW:single-enforcer] The one request event: a click
// writes it once, whatever its outcome, and so does every render but one that
// went plainly (src/daemon/stated-troubles.ts). The requests that fail are
// described by the same fields as the ones that succeed, and every request
// kind is read the same way: its name, then each fact as a logfmt field.
export function requestEvent(
  kind: RequestKind,
  facts: RequestFacts,
  outcome: RequestOutcome,
  tookMs: number,
): { readonly level: LogLevel; readonly line: string } {
  return drawEvent(kind, [...facts, ["took", `${tookMs}ms`]], outcome);
}

// The same event for a draw no clock of its own times: a feed's frame, drawn
// in a renderer's turn, which the host times.
export function drawEvent(
  kind: RequestKind,
  facts: RequestFacts,
  outcome: RequestOutcome,
): { readonly level: LogLevel; readonly line: string } {
  const fields: RequestFacts = [
    ...facts,
    ["outcome", outcome.kind],
    ...detailOf(outcome),
  ];
  return {
    level: LEVEL[outcome.kind],
    line: eventLine(kind, fields),
  };
}
