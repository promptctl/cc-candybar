// The single client-side daemon socket round-trip: connect with a timeout,
// send one framed request, await one framed response, always destroy the
// socket, and classify every failure into the transient/permanent split.
//
// [LAW:one-type-per-behavior] This round-trip used to be implemented three
// times (render/click in client.ts, stats in client-stats.ts, debug in
// client-debug.ts), differing only in timeout values and which payload field
// the caller wanted — configuration, not behavior. Callers now pass their
// budgets and payload projector as VALUES through this one boundary; the
// stats/debug paths inherited classification fixes (post-2l6) they had
// silently drifted away from. [LAW:dataflow-not-control-flow] There is no
// caller-identity flag here — a new caller is a new argument set, not a new
// branch.

import net from "node:net";
import type { Duplex } from "node:stream";
import type { World } from "../host";
import { socketPath } from "./paths";
import {
  ClientTimeoutError,
  PROTOCOL_VERSION,
  ProtocolError,
  sendOne,
  type TimeoutPhase,
  type Request,
  type Response,
  type PermanentOutcome,
} from "./foundations/protocol";
import type { Timekeeper } from "../time";

// Per-caller timeout policy, carried as data. The render hot path runs tight
// budgets (a statusline refresh must not stall the host); operator-driven
// CLIs (stats/debug) legitimately afford slower ones.
export interface RoundTripBudgets {
  readonly connectMs: number;
  readonly budgetMs: number;
}

// [LAW:types-are-the-program] The outcome carries its own recovery
// semantics. `transient` failures mean no daemon is listening — kicking a
// fresh daemon is the right response. `permanent` failures mean
// the daemon refused our request semantically — kicking does NOT help
// because the next daemon will refuse the same request the same way. `busy`
// means a daemon is listening and out of time: its own TIMEOUT reply, or our
// clock running out on the connect or the deadline. A kick cannot cure it —
// the candidate loses the bind to the live owner (socket-lease.ts) — and
// whether the request reached it is the `phase`. The caller's branch is no longer
// uniform: it matches on `kind` and routes kick vs. show-error off the type,
// not off a stringified `reason`.
// This asymmetry was missing in the previous shape and is the root of the
// 452-corpse spiral (kz8.5).
export type RoundTripOutcome<T> = { kind: "ok"; value: T } | FailureOutcome;

export type FailureOutcome = TransientOutcome | BusyOutcome | PermanentOutcome;

export interface TransientOutcome {
  kind: "transient";
  cause: "unreachable" | "io_error";
  message: string;
}

// `phase` is whose clock ended the wait, and how far the request had got. Only
// a click request's reader (url-handle) reads it: a render's TIMEOUT means a
// draw the daemon dropped or a guard that fired, and its callers act on `busy`
// alone.
// - "connect": our clock, before the listener accepted the request.
// - "deadline": our clock, after the request was sent.
// - "backstop": the daemon answered TIMEOUT. A click's TIMEOUT has one sender,
//   the guard, so to a click it means no complete frame was read before the
//   guard answered, and the click is refused if one arrives
//   (request-deadline.ts).
export type BusyPhase = TimeoutPhase | "backstop";

export interface BusyOutcome {
  kind: "busy";
  phase: BusyPhase;
  message: string;
}

// [LAW:single-enforcer] The protocol version is stamped here, on every
// outbound request — a caller cannot mis-stamp or omit it.
type Unversioned<R> = R extends { v: number } ? Omit<R, "v"> : never;
export type UnversionedRequest = Unversioned<Request>;

type OkResponse = Extract<Response, { ok: true }>;

// One round-trip, classified. `request` builds the request from the instant
// the client will hang up (epoch milliseconds), known once the connect is
// done and the budget starts, so a render request can state it. `project`
// extracts the caller's payload from an ok response and returns undefined
// when the response, though ok, does not carry the expected shape (the daemon
// is up, it just answered the wrong question) — that maps to
// permanent/malformed_response, not a kick. The payload types themselves
// never enter this module [LAW:one-way-deps].
export async function requestOutcome<T>(
  world: ClientWorld,
  request: (deadline: number) => UnversionedRequest,
  budgets: RoundTripBudgets,
  project: (resp: OkResponse) => T | undefined,
  expiresAt?: number,
): Promise<RoundTripOutcome<T>> {
  let sock: net.Socket;
  const remaining =
    expiresAt === undefined ? Infinity : expiresAt - world.clock.now();
  if (remaining <= 0)
    return interpretException(new ClientTimeoutError("deadline"));
  try {
    sock = await connectWithTimeout(
      socketPath(world.host),
      Math.min(budgets.connectMs, remaining),
      world.clock,
      remaining <= budgets.connectMs ? "deadline" : "connect",
    );
  } catch (e) {
    return interpretException(e);
  }
  return exchangeOutcome(
    sock,
    world.clock,
    request,
    budgets,
    project,
    expiresAt,
  );
}

// [LAW:locality-or-seam] The round trip over a connection already made, which
// is the part of a request that decides what the client saw. The socket is the
// process boundary and stays in requestOutcome; a test hands this a stream and
// a held clock, and reaches the real deadline, framing and classification
// without a listener whose accept can land late. Closes `sock` when done.
export async function exchangeOutcome<T>(
  sock: Duplex,
  clock: Pick<Timekeeper, "now" | "after">,
  request: (deadline: number) => UnversionedRequest,
  budgets: RoundTripBudgets,
  project: (resp: OkResponse) => T | undefined,
  expiresAt?: number,
): Promise<RoundTripOutcome<T>> {
  try {
    // [LAW:one-source-of-truth] One instant: the one the request states and
    // the one the client's own timer gives up at.
    const now = clock.now();
    const deadline = expiresAt ?? now + budgets.budgetMs;
    if (deadline <= now) throw new ClientTimeoutError("deadline");
    const req = request(deadline);
    const resp: Response = await sendOne(
      sock,
      { v: PROTOCOL_VERSION, ...req },
      deadline,
      clock,
    );
    return interpretResponse(req.kind, resp, project);
  } catch (e) {
    return interpretException(e);
  } finally {
    sock.destroy();
  }
}

// What a client of the daemon runs on: the machine it asks about, and the
// clock its deadline is figured by.
export type ClientWorld = Pick<World, "host" | "clock">;

// [LAW:types-are-the-program] One place that turns a wire-level Response
// into a typed Outcome. Every daemon client goes through this, so the
// kick-vs-show-error decision has a single source of truth.
//
// [LAW:no-defensive-null-guards] This function sits AT the trust boundary —
// `resp` is `frame as Response`, an unchecked cast from socket JSON. The
// per-field type-narrowings and the default branch below are not defensive
// guards against an internal bug; they are the explicit handling at the
// wire edge for fields whose runtime types the JSON cast cannot enforce.
// Every untrusted access flows through asString/isProtocolVersion so the
// downstream Outcome shape carries values of the declared types only.

// [LAW:single-enforcer] Narrowing primitives used everywhere we read a
// field off the cast `resp`. Centralised so a future "validate the whole
// frame" approach has one place to evolve from. Each helper expresses an
// exact type predicate; mixing semantics (e.g. "any finite number" with
// "non-negative integer") would weaken the type [LAW:types-are-the-program].
function asString(v: unknown, fallback: string): string {
  return typeof v === "string" ? v : fallback;
}

// [LAW:one-type-per-behavior] Mirrors the Rust client's reading of
// `daemonV`: a protocol version is a positive integer, so both runtimes
// derive the same PermanentOutcome from the same wire payload.
function isProtocolVersion(v: unknown): v is number {
  return (
    Number.isSafeInteger(v) && (v as number) > 0 && (v as number) <= 0xffff_ffff
  );
}

export function interpretResponse<T>(
  kind: Request["kind"],
  resp: Response,
  project: (resp: OkResponse) => T | undefined,
): RoundTripOutcome<T> {
  // Treat the cast `resp` as a bag of unknowns; each access is narrowed
  // explicitly. The typed parameter still documents the *expected* shape
  // for readers, but the runtime trusts only what it can verify per field.
  const raw = resp as {
    ok?: unknown;
    error?: unknown;
    code?: unknown;
    daemonV?: unknown;
  };
  if (raw.ok === true) {
    const value = project(resp as OkResponse);
    if (value !== undefined) {
      return { kind: "ok", value };
    }
    // Ok response without the payload this request asked for — not our
    // shape. Treat as a permanent malformed-response so the caller does NOT
    // kick (the daemon is up, just answered the wrong question).
    return {
      kind: "permanent",
      cause: "malformed_response",
      message: `ok response without payload for "${kind}" request`,
    };
  }
  const errorMessage = asString(raw.error, "(no error message)");
  switch (raw.code) {
    case "VERSION_MISMATCH":
      // [LAW:no-silent-failure] Every daemon says its version on a mismatch;
      // one that does not answered with no outcome a client can name.
      return isProtocolVersion(raw.daemonV)
        ? {
            kind: "permanent",
            cause: "version_mismatch",
            clientV: PROTOCOL_VERSION,
            daemonV: raw.daemonV,
          }
        : {
            kind: "permanent",
            cause: "malformed_response",
            message: `version mismatch without the daemon's version: ${errorMessage}`,
          };
    case "TIMEOUT":
      // Daemon is alive, and it ended the wait. The phase is read for a click
      // only (see BusyPhase), which is why one value covers every sender.
      return { kind: "busy", phase: "backstop", message: errorMessage };
    case "BAD_REQUEST":
      return { kind: "permanent", cause: "bad_request", message: errorMessage };
    case "RENDER_FAILED":
      return {
        kind: "permanent",
        cause: "render_failed",
        message: errorMessage,
      };
    case "SWITCHED_OFF":
      return {
        kind: "permanent",
        cause: "switched_off",
        message: errorMessage,
      };
    default:
      // Unknown wire code — mirrors rust-client's `_ => MalformedResponse(...)`
      // so both runtimes converge on the same observable behavior for any
      // code the client doesn't recognize. String() handles missing /
      // non-string values without crashing.
      return {
        kind: "permanent",
        cause: "malformed_response",
        message: `unknown error code: ${String(raw.code)}`,
      };
  }
}

// Exceptions reaching this function come from three distinct classes:
//   - Connect/IO failures — transient. A respawn has a real chance of
//     recovering (daemon dead, socket vanished).
//   - Timeouts — busy: a live listener that ran out of time.
//   - Protocol violations from sendOne's reject path — permanent. A frame
//     that will not cross the wire: the daemon's answer oversized or not
//     JSON, or our own request past the frame cap, which the encoder
//     refuses before it is sent and whose message says so. Retrying would
//     hit the same frame identically; this is the same recovery class as a
//     wire-level VERSION_MISMATCH, so we route through
//     PermanentCause::MalformedResponse and the user sees a glyph naming the
//     failure rather than a blank line plus a kick.
//
// [LAW:types-are-the-program] The protocol-violation discriminator is
// carried structurally by `ProtocolError` (exported from protocol.ts) —
// not by substring-matching the error message, which would silently drift
// if Node's JSON.parse wording changes across versions/locales. The frame
// reader wraps every JSON.parse failure in one, so no SyntaxError reaches
// here.
//
// [LAW:one-type-per-behavior] Mirrors rust-client's classify_io_error —
// InvalidData/InvalidInput map to Permanent(MalformedResponse), everything
// else stays transient. The two runtimes agree on the recovery class for
// every observable wire failure, an oversized request included (its
// write_frame refuses one as InvalidData).
export function interpretException(e: unknown): FailureOutcome {
  if (e instanceof ProtocolError) {
    return {
      kind: "permanent",
      cause: "malformed_response",
      message: e.message,
    };
  }
  const message = e instanceof Error ? e.message : String(e);
  // A dead daemon never times out: a missing socket file is ENOENT and an
  // unbound one ECONNREFUSED, both immediate. So a client timeout means a
  // listener holds the socket and has not answered in time. The one miss: a
  // starved client whose timer beats that immediate error reports a dead
  // daemon busy, and the next tick kicks it.
  if (e instanceof ClientTimeoutError) {
    return { kind: "busy", phase: e.phase, message };
  }
  if (
    message.includes("ECONNREFUSED") ||
    message.includes("ENOENT") ||
    message.includes("ENOTSOCK")
  ) {
    return { kind: "transient", cause: "unreachable", message };
  }
  return { kind: "transient", cause: "io_error", message };
}

function connectWithTimeout(
  path: string,
  timeoutMs: number,
  clock: Pick<Timekeeper, "after">,
  phase: TimeoutPhase,
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ path });
    const clearTimer = clock.after(`socket timeout ${path}`, timeoutMs, () => {
      sock.destroy();
      reject(new ClientTimeoutError(phase));
    });
    sock.once("connect", () => {
      clearTimer();
      resolve(sock);
    });
    sock.once("error", (err) => {
      clearTimer();
      reject(err);
    });
  });
}

// [LAW:single-enforcer] One plain-text rendering of a failed outcome for
// operator-facing CLIs (daemon-stats, vars/segments/config). The statusline
// glyph (src/render/error-glyph.ts) and the url-handle formatter
// (src/install/index.ts) are deliberately separate presentations with their
// own contracts (ANSI styling and Rust-parity truncation; per-cause click
// diagnostics). The spawn hint appears only on transient failures — on a
// busy failure a daemon holds the socket and on a permanent one it answered,
// so it is demonstrably running, and suggesting a respawn would send the
// operator down the wrong path.
export function describeFailure(outcome: FailureOutcome): string {
  if (outcome.kind === "busy") {
    return `daemon busy (${outcome.message})`;
  }
  if (outcome.kind === "transient") {
    return (
      `daemon unavailable (${outcome.cause}: ${outcome.message})\n` +
      "Hint: daemon may not be running. Run `cc-candybar` once to spawn it."
    );
  }
  switch (outcome.cause) {
    case "version_mismatch": {
      return `daemon protocol mismatch (client v${outcome.clientV} ≠ daemon v${outcome.daemonV})`;
    }
    case "bad_request":
    case "render_failed":
    case "switched_off":
    case "malformed_response":
      return `daemon error (${outcome.cause}): ${outcome.message}`;
  }
}
