// When a statusline client hangs up.
//
// Only the client knows when it will hang up: the native client counts its
// budget from before it connects, the Node client from after, and the daemon
// reads a request late by an unknown amount under load. So the client states
// it, as `deadline` on the request, and the daemon reads the instant it
// names. A request is answered from one draw. The deadline is read for lateness
// diagnostics (the `deadline=` log field), and a draw is abandoned once its
// client has hung up.

import type { RequestId } from "../../renderer-interface/interface.js";
import {
  PROTOCOL_VERSION,
  SESSION_RENDER_KIND,
  type Refusal,
  type Request,
} from "./protocol";

// [LAW:single-enforcer] The one backstop: the connection's own timer answers
// TIMEOUT at this, whatever its request is still doing. A frame not yet read is
// always bounded by it, and one read is bounded for the kinds
// `BACKSTOP_BOUNDS_READ` names.
export const REQUEST_TIMEOUT_MS = 200;

// A renderer-picker click waits through both phases of attachRelaunch.
// The session's statusline keeps its own short request budget.
export const PREPARE_ATTACH_MS = 16_000;
export const RESTART_MS = 30_000;
export const ATTACH_BUDGET_MS = PREPARE_ATTACH_MS + RESTART_MS;

// [LAW:types-are-the-program] Whether the backstop still answers for a request
// once its frame is read, by kind: the compiler names a kind added to the
// protocol until it says. A kind it does not bound is held once read, answered
// with its own outcome however long that takes. So the daemon's TIMEOUT
// answer to one means no complete frame of it was read before the backstop
// answered: it did not run, and it can be given again, because its reply does
// not carry out one read after that answer (src/daemon/reply.ts). A client's
// own clock can still end its wait on a held request, and that says nothing of
// whether it ran.
// - A click is held because it is the person's decision, and no deadline the
//   daemon keeps removes one.
// - A recording command is held because it can queue behind a turn, replace a
//   process or publish a file, and its client states how long it waits for
//   that (src/recording-cli.ts). [LAW:one-source-of-truth] A bound here would
//   be a second, shorter statement of it, answered to a command the daemon is
//   carrying out.
// A render's TIMEOUT stays bounded, since the statusline client relies on it
// for a draw that is slow.
export const BACKSTOP_BOUNDS_READ: Readonly<Record<Request["kind"], boolean>> =
  {
    render: true,
    [SESSION_RENDER_KIND]: true,
    subscribe: true,
    "pane-enroll": true,
    pointer: true,
    // A read of a few small files, which a re-read on the next start repeats.
    "feeder-start": true,
    shutdown: true,
    stats: true,
    click: false,
    // A launch stands for its agent's whole life; its birth's turn is
    // answered by nothing the client waits for.
    launch: false,
    recording: false,
    debug: true,
  };

// [LAW:parse-dont-validate] The kind is untrusted JSON: one no request carries
// is refused at once, so the backstop still bounds it.
export const backstopBoundsRead = (kind: unknown): boolean =>
  typeof kind !== "string" ||
  !Object.hasOwn(BACKSTOP_BOUNDS_READ, kind) ||
  BACKSTOP_BOUNDS_READ[kind as Request["kind"]];

// [LAW:single-enforcer] The timeout sent by the connection backstop or by
// the render that learned its reply cannot arrive within its own deadline. A
// recording command's reply makes it too, for a frame read after the backstop
// answered: it repeats the answer its client already has, and reaches no one.
export const timeoutResponse = (
  request: RequestId,
  error = `request exceeded ${REQUEST_TIMEOUT_MS}ms`,
): Refusal => ({
  ok: false,
  error,
  code: "TIMEOUT",
  daemonV: PROTOCOL_VERSION,
  request,
});

// [LAW:parse-dont-validate] When the client hangs up, as the checkpoint
// parsed it: the epoch milliseconds it stated, or nothing, from a client whose
// clock cannot state one (the native client's, set before 1970).
export type ClientDeadline =
  | { readonly kind: "stated"; readonly at: number }
  | { readonly kind: "unstated" };

// The request's `deadline` field, parsed: a client that cannot state one sends
// none, and anything but epoch milliseconds is refused, never read as "no
// deadline" — a broken client's wait would silently become one that states none.
export function parseClientDeadline(
  raw: unknown,
): ClientDeadline | { readonly kind: "refused"; readonly problem: string } {
  if (raw === undefined) return { kind: "unstated" };
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0
    ? { kind: "stated", at: raw }
    : {
        kind: "refused",
        problem: `request 'deadline' is not epoch milliseconds: ${JSON.stringify(raw)}`,
      };
}

// The request's arrival on both clocks: the wall clock a stated deadline is
// spelled in, and the monotonic one the connection's timer runs on.
export interface Arrival {
  readonly epochMs: number;
  readonly monoMs: number;
}

// [LAW:one-source-of-truth] When the client hangs up, on the clock the
// connection's timer runs on: the instant it stated, translated from the wall
// clock at arrival, or nothing for a client that states none. The reply reads the
// recipient's loss against this beside the connection's own backstop and hang-up.
export function clientEndsOf(
  deadline: ClientDeadline,
  arrival: Arrival,
): number | null {
  return deadline.kind === "stated"
    ? arrival.monoMs + (deadline.at - arrival.epochMs)
    : null;
}

// [LAW:types-are-the-program] Whether a statusline request was read after
// its client had stopped waiting: a delay before the daemon did any work on
// it, in the machine's scheduling or the daemon's own loop. A request whose
// deadline was never read says nothing either way.
export type Lateness = "late" | "in-time" | "unknown";

// The client states its deadline in wall time, so lateness is read on the wall
// clock at arrival, the instant `clientEndsOf` translates it from. A wall
// clock stepped between the client's stamp and the daemon's read moves both.
export const latenessOf = (
  deadline: ClientDeadline | null,
  arrival: Arrival,
): Lateness =>
  deadline?.kind !== "stated"
    ? "unknown"
    : deadline.at <= arrival.epochMs
      ? "late"
      : "in-time";
