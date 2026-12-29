import { PollTrace } from "./poll-misses.js";
import type { DaemonLogger } from "../utils/logger.js";
import { tickFromMilliseconds, type Tick } from "../utils/instant.js";
import { parsePaneHello, type PaneHello } from "./pane-subscription.js";
import type { PaneEnrollment } from "./foundations/protocol.js";
// A daemon's answer to a request: the checkpoint, then a reply per kind.

import { inspect } from "node:util";
import { randomUUID } from "node:crypto";
import { placementSeedOf } from "../config/layout-ops.js";
import type { DaemonParts } from "./daemon-parts.js";
import { cacheTallyFacts } from "./readings.js";
import { failedWith, framedResponse } from "./foundations/render-answers.js";
import { encodeHttpResponse } from "./foundations/http-request.js";
import {
  answerStatusline,
  located,
  NOTHING_TO_SETTLE,
  type StatuslineAnswer,
} from "./statusline-answer.js";
import type { Rendered } from "./stated-troubles.js";
import { failedBecause, type Delivery } from "./foundations/delivery.js";
import { checkRenderRequest, deadlineRead } from "./render-checkpoint.js";
import { launched, type HandledLaunch } from "./launch-reply.js";
import { takeUp } from "./take-up.js";
import type { EffectOutcome } from "../renderer-interface/interface.js";
import { type CheckedRenderRequest } from "../renderer-interface/request-context.js";
import {
  PROTOCOL_VERSION,
  SESSION_RENDER_KIND,
  ENVIRONMENT_NEEDED,
  URL_FRAME_VERSIONS,
  ACTS_ON_DAEMON,
  ACTS_ON_DESKTOP,
  awaitsVerdict,
  type ActsOn,
  type DesktopAct,
  type ErrorCode,
  type Inbound,
  type OwnerFacts,
  type Request,
  type Response,
  type LaunchRequest,
  type SubscribeRequest,
} from "./foundations/protocol";
import { parseDelivered } from "../click/gesture.js";
import type { PointerOwner } from "./frame-feed.js";
import type { Asked } from "../utils/outcome.js";
import { parseSessionId, type SessionId } from "./foundations/session-id";
import type {
  MailboxStats,
  RendererMemoryPanel,
  RendererPanel,
  SourceSnapshots,
} from "./foundations/stats-snapshot";
import type { RendererProcessState } from "./renderer-process.js";
import { parseClick, type ReadClick } from "./click-reading.js";
import type { RendererName } from "./foundations/renderer-name.js";
import type { RendererHost } from "./renderer-host.js";
import { stageFields } from "./foundations/stages.js";
import type { HostOutcome } from "./acts.js";
import {
  badRequest,
  ClickAbandoned,
  DaemonClosing,
  renderFailure,
  type Failure,
} from "./foundations/verb-error";
import { failureOf } from "./foundations/host-failure";
import { elapsedMs, spanMs } from "../time.js";
import { waitWithin } from "../utils/reading.js";
import { transcriptReads } from "../utils/transcript-fs.js";
import { eventLine } from "../utils/logfmt.js";
import {
  rateLimitsSeen,
  transcriptSaid,
  type FrameSeen,
} from "./foundations/sightings";
import { type HookSections } from "./foundations/hook-sections";
import { sectionsOfSighting } from "./foundations/session-sighting";
import { DEBUG_WHATS, isDebugWhat } from "./foundations/debug-types";
import { recordingCommandOf } from "./foundations/recording-command.js";
import {
  LANE_NAMES,
  ownsPointer,
  parseLane,
  type Lane,
} from "../config/lanes.js";
import { instantAt, instantOf } from "../utils/instant.js";
import {
  latenessOf,
  clientEndsOf,
  type Lateness,
  REQUEST_TIMEOUT_MS,
  timeoutResponse,
} from "./foundations/request-deadline.js";
import type { RendererStats } from "../renderer-interface/renderer-stats.js";
import {
  noteFacts,
  requestEvent,
  type Acceptance,
  type RequestFacts,
  type RequestOutcome,
} from "./foundations/request-event.js";

// A click as its connection knows it: whether its client has left.
interface ClickInFlight {
  readonly received: Tick;
  readonly gone: () => boolean;
}

// [LAW:no-ambient-temporal-coupling] A request whose semantics include "then
// exit" (the shutdown verb) must not exit
// until its response has flushed — but handleRequest cannot see the socket.
// So the exit is returned as data (its after-flush) and the
// connection boundary, which owns the flush, sequences shutdown on the write
// completion. No timer stands between respond and exit.
// [LAW:effects-at-boundaries] handleRequest computes the description; the
// socket boundary performs it.
export interface Reply {
  // [LAW:single-enforcer] The response as its client is sent it, framed once
  // where the reply is made (`replyOf`): one too big to send is RENDER_FAILED
  // here, with why it was `unsent`, so whoever records the request records
  // what its client got.
  readonly resp: Response;
  readonly frame: Buffer;
  readonly unsent: Error | null;
  readonly afterFlush: AfterFlush;
  // [LAW:effects-at-boundaries] Told by the reply's sender, once, what became
  // of the response — only the connection knows: a render's answer is a
  // present its renderer is owed an `effect-done` for, and its event is
  // judged and written here.
  readonly settled: (delivery: Delivery) => void;
}
// A subscription is the one request answered by a stream rather than a reply:
// the connection boundary turns its socket over to the session's feed. The URL
// handler's frame is answered by its verdict, whether its link opened, as soon
// as it is read, and its click lands after: the app tells a refusal at once,
// and a slow click that lands is never told as failed.
export type HandledRequest =
  | ({ kind: "reply" } & Reply)
  // A launch the host holds until its connection closes.
  | Extract<HandledLaunch, { kind: "launch" }>
  | { kind: "pane-enroll"; hello: PaneHello }
  | {
      kind: "subscribe";
      sessionId: SessionId;
      lane: Lane;
      // Set when the subscriber is a follower that owns the session's pointer.
      owner: PointerOwner | null;
    }
  | { kind: "url"; told: Told };

// [LAW:types-are-the-program] When a URL frame's writer is told what became of
// its link, and what: never (a version 1 writer hangs up at once), at once with
// whether its link opened and the click landing after, or once the click has
// landed, with the acts it left for the writer. Each variant owns the landing.
// [LAW:no-ambient-temporal-coupling] The click is started by whoever writes the
// verdict, once it is written where the writer is told at once, so no work of
// the click's stands before it.
export type Told =
  | { readonly when: "never"; readonly land: () => Promise<void> }
  | {
      readonly when: "at-once";
      readonly verdict: Response;
      readonly land: () => Promise<void>;
    }
  | { readonly when: "landed"; readonly land: () => Promise<Reply> };

// [LAW:dataflow-not-control-flow] A verdict told as soon as the frame is read,
// to a writer that reads one (every version from 2).
const toldAtOnce = (
  urlV: unknown,
  verdict: Response,
  land: () => Promise<void>,
): Told =>
  awaitsVerdict(urlV)
    ? { when: "at-once", verdict, land }
    : { when: "never", land };

// [LAW:one-type-per-behavior] What follows a reply's write, and how a reply
// dropped unwritten is said: a dropped exit warns, since the daemon stays up.
export interface AfterFlush {
  readonly perform: (exit: (code: number) => void) => void;
  readonly dropped: (what: string) => Parameters<DaemonLogger>;
}
export const STAY_UP: AfterFlush = {
  perform: () => {},
  dropped: (what) => ["info", what],
};
export const exitAfterFlush = (code: number): AfterFlush => ({
  perform: (exit) => exit(code),
  dropped: () => ["warn", "exit-after-flush"],
});

// The one way a reply is made.
export function replyOf(
  resp: Response,
  afterFlush: AfterFlush = STAY_UP,
  settled: (delivery: Delivery) => void = NOTHING_TO_SETTLE,
): Reply {
  const { sent, frame, unsent } = framedResponse(resp);
  return { resp: sent, frame, unsent, afterFlush, settled };
}

// [LAW:single-enforcer] The one way a reply to an HTTP request is made: the
// response as an HTTP answer (foundations/http-request.ts), which ends the
// connection as a framed reply does.
export const httpReplyOf = (resp: Response): Reply => ({
  resp,
  frame: encodeHttpResponse(resp),
  unsent: null,
  afterFlush: STAY_UP,
  settled: NOTHING_TO_SETTLE,
});

const stay = (resp: Response): Reply => replyOf(resp);

export type RenderRecord = { readonly reply: Reply } & Rendered;

// [LAW:single-enforcer] A render's reply and the outcome its event and the
// stats record, from the one framing, so the record is the answer its client
// is sent: a render too big to send is a failure in the daemon's own record
// as it is to its client, stating what its frame met.
export function renderRecord(
  rendered: Rendered & {
    readonly resp: Response;
    readonly settled: (delivery: Delivery) => void;
  },
): RenderRecord {
  const reply = replyOf(rendered.resp, STAY_UP, rendered.settled);
  return reply.unsent === null
    ? { ...rendered, reply }
    : {
        reply,
        outcome: renderFailure(failureOf(reply.unsent)),
        clean: false,
        stated: rendered.stated,
      };
}

// How a request's reply fared, as its connection says: whether the client was
// told TIMEOUT, and whether it hung up.
interface Fate {
  readonly timedOut: () => boolean;
  readonly clientLeft: () => boolean;
}

// A statusline request's arrival: when, on the monotonic clock, and whether
// its client had already stopped waiting.
interface Arrived {
  readonly at: number;
  readonly lateness: Lateness;
}

// [LAW:single-enforcer] What every statusline request's end tells the
// daemon's stats and its saturation judge: how it fared against its client's
// wait, once its reply's fate is known.
function timed(parts: DaemonParts, arrived: Arrived, delivery: Delivery): void {
  const hungUp = delivery.kind === "hung-up";
  if (arrived.lateness === "late") parts.stats.requestsArrivedLate++;
  if (hungUp) parts.stats.requestsHungUpOn++;
  parts.saturation.heard(arrived.at, arrived.lateness, hungUp);
}

// [LAW:single-enforcer] The one end of every render request: it is counted,
// with its time, as it ends, and its event is judged once its reply's fate is
// known, from the connection's flush (src/daemon/stated-troubles.ts). A
// render that went plainly writes none and is counted so; any other writes
// its event, from the facts the render reached and what the judge says it
// states of what went wrong.
function endedRender(
  parts: DaemonParts,
  accepted: Acceptance,
  timedOut: () => boolean,
  facts: RequestFacts,
  rendered: RenderRecord,
  took: number,
  arrived: Arrived,
  poll?: PollTrace,
  finishPoll?: (delivered: boolean) => void,
): Reply {
  const { stats } = parts;
  const { reply } = rendered;
  if (rendered.outcome.kind !== "ok") stats.requestsErrored++;
  stats.recordTook(took);
  // And which request this was, the id a TIMEOUT reply carries.
  noteFacts(facts, { req: String(accepted.id) });
  return {
    ...reply,
    settled: (delivery) => {
      // [LAW:single-enforcer] An embedded page can supersede a frame it
      // displayed. Only a timeout or a departed peer is a missed poll.
      poll?.finish(
        delivery.kind === "hung-up"
          ? "hung-up"
          : timedOut() || (!reply.resp.ok && reply.resp.code === "TIMEOUT")
            ? "timeout"
            : null,
        parts.pollMiss,
      );
      // [LAW:no-ambient-temporal-coupling] The socket has settled. Open
      // the selected panel before its first ANSI receipt reports the height.
      try {
        finishPoll?.(reply.resp.ok && delivery.kind === "taken");
      } finally {
        reply.settled(delivery);
      }
      timed(parts, arrived, delivery);
      // [LAW:nothing-unseen] How its reply fared: whether the client was told
      // TIMEOUT while the render ran on, whether it hung up before the answer
      // came, whether its request was read after the client's deadline, and
      // whether it took the answer, with why not, which the others may not
      // explain.
      noteFacts(facts, {
        timedOut: timedOut() ? "Y" : "N",
        clientLeft: delivery.kind === "hung-up" ? "Y" : "N",
        late: arrived.lateness,
        delivered: delivery.kind === "taken" ? "Y" : "N",
        ...(delivery.kind === "taken" ? {} : { undelivered: delivery.lost }),
      });
      const verdict = parts.statedTroubles.judge(
        rendered,
        delivery.kind === "taken",
      );
      // [LAW:dataflow-not-control-flow] exception: a render that went plainly
      // writes no event, which is the point of the judge; it is counted.
      if (verdict.kind === "plain") {
        stats.judged("plain");
        return;
      }
      noteFacts(facts, verdict.notes);
      const { level, line } = requestEvent(
        "render",
        facts,
        rendered.outcome,
        took,
      );
      parts.log(level, line);
      stats.judged("written");
    },
  };
}
const replied = (reply: Reply): HandledRequest => ({ kind: "reply", ...reply });

// [LAW:no-silent-failure] A late request gets a normal verdict without opening
// a world document or taking a renderer turn. Ingress preserves the close as
// its render or click outcome even when there is no renderer left to record it.
// [LAW:single-enforcer] A click refused for the close ends as every click
// does, its event written by the one writer of click events, with the failure
// made where it is refused.
const closingClick = (call: ReplyCall, failure: Failure): Promise<Clicked> =>
  clickEvent(call, async () => nothingLeft(failure));

// How each kind of request is refused for the close.
type Closing = (call: ReplyCall) => Promise<Reply>;
const closingRequest: Closing = async () =>
  stay(failedWith(failureOf(new DaemonClosing("request")).message));
const closingClickReply: Closing = async (call) => {
  const failure = failureOf(new DaemonClosing("click"));
  return stay(clickReply((await closingClick(call, failure)).outcome));
};
// [LAW:single-enforcer] A render refused for the close ends as every render
// does, stating nothing of what went wrong: it reached no checkout.
// [LAW:no-ambient-temporal-coupling] Counted before any await, as every
// render is, so the close's wait for its judgment never misses it.
const closingRender: Closing = async ({ parts, accepted, timedOut }) => {
  const failure = failureOf(new DaemonClosing("render"));
  const reply = stay(failedWith(failure.message));
  parts.stats.requestsTotal++;
  return endedRender(
    parts,
    accepted,
    timedOut,
    [],
    { reply, outcome: failure, clean: false, stated: null },
    elapsedMs(parts.clock, accepted.at),
    // Its deadline was never read.
    { at: accepted.at, lateness: "unknown" },
  );
};

// [LAW:single-enforcer] The close refuses every request before the
// checkpoint reads it, so a daemon shutting down says so whatever it was sent,
// and a client retries against the next one. Only the event the refusal is
// written as reads the untrusted kind: one no reply is for is a plain request.
const closingOf = (kind: unknown): Closing =>
  isReplyKind(kind) ? REPLIES[kind].closing : closingRequest;

// The in-process request, whose kind the compiler proved, refused for the close.
export const refuseClosingReply = (
  call: ReplyCall,
  req: ReplyRequest,
): Promise<Reply> => REPLIES[req.kind].closing(call);

// A url frame refused for the close is told so at once, and its click's
// event is written as it lands, as every url click's is.
export async function refuseClosingInbound(
  call: ReplyCall,
  inbound: Inbound,
): Promise<HandledRequest> {
  if (inbound.kind !== "url")
    return replied(await closingOf(inbound.req?.kind)(call));
  const failure = failureOf(new DaemonClosing("click"));
  return {
    kind: "url",
    told: toldAtOnce(
      inbound.frame.urlV,
      clickReply(failure),
      async () => void (await closingClick(call, failure)),
    ),
  };
}

// [LAW:types-are-the-program] Every request kind answered with a reply: all
// but a subscribe, a pane enrollment and a launch. Each has its row in
// `REPLIES`.
export type ReplyRequest = Exclude<
  Request,
  SubscribeRequest | PaneEnrollment | LaunchRequest
>;
type ReplyKind = ReplyRequest["kind"];
type RequestOf<K extends ReplyKind> = Extract<ReplyRequest, { kind: K }>;
// [LAW:parse-dont-validate] The one reading of an untrusted request kind: a
// name no reply is for, or no name at all, which `Object.hasOwn` would coerce
// into one, is no kind.
const isReplyKind = (kind: unknown): kind is ReplyKind =>
  typeof kind === "string" && Object.hasOwn(REPLIES, kind);

// [LAW:single-enforcer] The checkpoint's one refusal: the request is
// answered, never streamed, and the connection stays up.
type RefusalCode = Extract<ErrorCode, "BAD_REQUEST" | "VERSION_MISMATCH">;
const refused = (code: RefusalCode, error: string): Response => ({
  ok: false,
  error,
  code,
  daemonV: PROTOCOL_VERSION,
});
const refusal = (code: RefusalCode, error: string) =>
  stay(refused(code, error));
const refuse = (code: RefusalCode, error: string): HandledRequest =>
  replied(refusal(code, error));

// [LAW:parse-dont-validate] An owner's report of its pointer, read once into
// what the feed holds. The report is untrusted JSON: the id names the owner, the
// gestures are what it delivers, and `hover` is the action under the pointer
// or null.
function parseOwner(raw: unknown): Asked<PointerOwner> {
  const bad = (reason: string): Asked<PointerOwner> => ({
    kind: "failed",
    reason,
  });
  if (typeof raw !== "object" || raw === null)
    return bad("owner is an object of id, gestures and hover");
  const { id, gestures, hover, mouseDown } = raw as Partial<
    Record<keyof OwnerFacts, unknown>
  >;
  if (typeof id !== "string" || id === "")
    return bad("owner.id is a non-empty string");
  if (!Array.isArray(gestures))
    return bad("owner.gestures is a list of the gestures delivered");
  if (hover !== null && typeof hover !== "string")
    return bad("owner.hover is the hovered action's name, or null");
  if (mouseDown !== undefined && typeof mouseDown !== "boolean")
    return bad("owner.mouseDown must be a boolean when supplied");
  const delivered = parseDelivered(gestures);
  if (delivered.kind !== "ok")
    return bad(`owner.gestures: ${delivered.reason}`);
  return {
    kind: "ok",
    value: {
      id,
      pointer: {
        gestures: delivered.value,
        hover,
        ...(mouseDown && { mouseDown }),
      },
    },
  };
}

// A subscribe past the connection's checkpoint: the subscription it opens, or
// the reply refusing it.
// [LAW:parse-dont-validate] Trust boundary: the session id and the lane are
// untrusted JSON; the id keys the feed and the lane is what its toggle gates.
function subscription(req: SubscribeRequest): HandledRequest {
  const sessionId = parseSessionId(req.sessionId);
  if (!sessionId.ok)
    return refuse("BAD_REQUEST", `subscribe's sessionId ${sessionId.problem}`);
  // [LAW:no-silent-failure] A subscribe is refused only for what it got
  // wrong: a missing lane is a malformed request like an unknown one, so
  // both take the lane parser's refusal. VERSION_MISMATCH answers only a
  // version difference.
  const lane = parseLane(req.lane);
  if (lane === null)
    return refuse(
      "BAD_REQUEST",
      `subscribe needs a lane, one of ${LANE_NAMES.join(", ")}: got ${JSON.stringify(req.lane)}`,
    );
  if (req.owner === undefined)
    return {
      kind: "subscribe",
      sessionId: sessionId.id,
      lane,
      owner: null,
    };
  if (!ownsPointer(lane))
    return refuse(
      "BAD_REQUEST",
      `only a lane whose frames say where a pointer acts has an owner (${LANE_NAMES.filter(ownsPointer).join(", ")}): got ${lane}`,
    );
  const owner = parseOwner(req.owner);
  if (owner.kind !== "ok")
    return refuse("BAD_REQUEST", `subscribe's ${owner.reason}`);
  return {
    kind: "subscribe",
    sessionId: sessionId.id,
    lane,
    owner: owner.value,
  };
}

export async function handleRequest(
  parts: DaemonParts,
  inbound: Inbound,
  timedOut: () => boolean,
  accepted: Acceptance,
  clientLeft: () => boolean,
): Promise<HandledRequest> {
  // The connection classified the frame (classifyInbound): the URL handler's,
  // which carries its own version and is judged by the click path (every one
  // of them writes a click event, refused ones included), or a request, which
  // the `v` gate below admits.
  if (inbound.kind === "url")
    return urlClick({ parts, timedOut, accepted, clientLeft }, inbound.frame);
  const req = inbound.req;
  if (
    !req ||
    typeof req !== "object" ||
    typeof (req as Request).v !== "number"
  ) {
    return refuse("BAD_REQUEST", "malformed request");
  }

  if (req.v !== PROTOCOL_VERSION) {
    // [LAW:one-source-of-truth] A mismatch in either direction stays up and
    // answers VERSION_MISMATCH, which the client surfaces without kicking.
    // The host changes bundle only when the install's record or the running
    // bundle moves (the binary watch), never because a client claims a newer
    // protocol: a worktree's client ahead of the installed bundle would end the
    // installed host on every respawn, and every bar would flap.
    // A host that ended on a client's claim would be respawned from the same
    // recorded bundle into the same mismatch, once per request.
    parts.log(
      "info",
      `version mismatch: client=${req.v} ${req.v > PROTOCOL_VERSION ? ">" : "<"} daemon=${PROTOCOL_VERSION}; staying up`,
    );
    return refuse(
      "VERSION_MISMATCH",
      `protocol v${req.v} not supported (daemon at v${PROTOCOL_VERSION})`,
    );
  }

  if (req.kind === "pane-enroll") {
    const hello = parsePaneHello(req);
    return hello
      ? { kind: "pane-enroll", hello }
      : refuse("BAD_REQUEST", "invalid pane enrollment identity");
  }
  if (req.kind === "subscribe") return subscription(req);
  // [LAW:parse-dont-validate] The wire's one reading of the request's kind: the
  // frame is untrusted JSON, so a kind no reply is for is refused here.
  if (req.kind === "launch") {
    const handled = await launched(parts, req, accepted.id);
    return handled.kind === "launch"
      ? handled
      : refuse("BAD_REQUEST", `launch refused: ${handled.problem}`);
  }
  if (!isReplyKind(req.kind)) return refuse("BAD_REQUEST", "unknown kind");
  return replied(await replyTo({ parts, timedOut, accepted, clientLeft }, req));
}

export interface ReplyCall extends Fate {
  readonly parts: DaemonParts;
  readonly accepted: Acceptance;
}

// [LAW:one-type-per-behavior] Each request kind's row: its reply, given the
// request of that kind, and its refusal for the close.
type Replies = {
  readonly [K in ReplyKind]: {
    readonly reply: (call: ReplyCall, req: RequestOf<K>) => Promise<Reply>;
    readonly closing: Closing;
  };
};
const answer = <K extends ReplyKind>(
  kind: K,
  call: ReplyCall,
  req: RequestOf<K>,
): Promise<Reply> => REPLIES[kind].reply(call, req);

// The reply to a request of any kind but a subscribe, past the connection's
// checkpoint, or from the site (site/transport.ts) in process, whose requests
// the compiler types.
export const replyTo = (call: ReplyCall, req: ReplyRequest): Promise<Reply> =>
  answer(req.kind, call, req);

const replyToRender = async (
  { parts, timedOut, accepted, clientLeft }: ReplyCall,
  req: Extract<ReplyRequest, { kind: "render" | typeof SESSION_RENDER_KIND }>,
): Promise<Reply> => {
  const { stats, clock, renderSightings } = parts;
  // [LAW:effects-at-boundaries] The render request's two clock reads: the
  // instant it arrived at, which its client sightings are stamped with, and the
  // monotonic start its wait and duration are measured from, so a clock
  // stepped meanwhile moves neither. The bar is drawn at its turn's own
  // readings, made as its slot comes.
  const started = new Date(clock.now());
  const at = instantOf(started);
  const t0 = clock.monotonic();
  const initialCpu = parts.threadCpuMs();
  const arrival = { epochMs: started.getTime(), monoMs: t0 };
  const queuedMs = spanMs(accepted.at, t0);
  // [LAW:nothing-unseen] A render request's event, judged here on every exit
  // that reaches a render — a refusal and a throw included; an environment
  // ask is no render, and is judged against its client's wait alone — from the facts the render
  // reached, so a failing render is described like any other. Only a render
  // that went plainly writes none (src/daemon/stated-troubles.ts). A throw
  // is this request's own RENDER_FAILED reply, so the event is the one
  // record of it and the connection's catch never sees a render.
  const facts: RequestFacts = [];
  // Where this request came in the order they arrived: renders of one session
  // can finish out of it.
  // [LAW:one-source-of-truth] The request's id, its place in the order the
  // daemon accepted requests, is that order.
  const order = accepted.id;
  // [LAW:single-enforcer] A render REQUEST is a client sighting — the
  // frames a feed draws from a session's data are not, so this is the one
  // write, here rather than in drawRender. It is written as the request
  // arrives, `drawing`, and again once its render settles, carrying what the
  // frame drew — both stamped with the instant and order it arrived in.
  const sighted = (
    req: CheckedRenderRequest,
    sections: HookSections,
    frame: FrameSeen,
  ): void =>
    renderSightings.see(
      req.sighting.sessionId,
      {
        client: req.hints.client ?? null,
        termCols: req.hints.termCols ?? null,
        rateLimits: rateLimitsSeen(sections),
        dataDir: req.sighting.dataDir ?? null,
        projectDir: req.requested.projectDir,
        transcript: transcriptSaid(
          req.sighting.transcript?.path ?? "",
          sections,
        ),
        frame,
      },
      at,
      order,
    );
  // The request's end, on every exit, and its reply. How long the request
  // was queued, from the connection's accept, before it began: the
  // daemon's own delay and the client's sending of its frame both count,
  // so a round trip longer than `took` is time spent there.
  let poll: PollTrace | undefined;
  let finishPoll: ((delivered: boolean) => void) | undefined;
  const recorded = (rendered: RenderRecord, lateness: Lateness): Reply => {
    noteFacts(facts, { queued: `${queuedMs}ms` });
    return endedRender(
      parts,
      accepted,
      timedOut,
      facts,
      rendered,
      elapsedMs(clock, t0),
      { at: t0, lateness },
      poll,
      finishPoll,
    );
  };
  const failedDraw = (error: unknown, stated: Rendered["stated"]) => {
    const failure = renderFailure(failureOf(error));
    return renderRecord({
      outcome: failure,
      clean: false,
      stated,
      resp: failedWith(failure.message),
      settled: NOTHING_TO_SETTLE,
    });
  };
  let checked: ReturnType<typeof checkRenderRequest>;
  try {
    checked = checkRenderRequest(req, stats, parts.log, {
      reportedFor: (session, key) =>
        parts.sessionBook.reportedFor(session, key),
      launchedEnvironment: (pid) => parts.launches.environmentOf(pid),
      accountHome: parts.accountHome,
    });
  } catch (error) {
    stats.requestsTotal++;
    // A request the checkpoint threw on has no deadline read.
    return recorded(failedDraw(error, null), "unknown");
  }
  // [LAW:one-source-of-truth] A request is late by the deadline the
  // checkpoint read, whatever its verdict, and the instant it arrived at,
  // which the client's deadline is read against.
  const lateness = latenessOf(deadlineRead(checked), arrival);
  if ("need" in checked) {
    stats.environmentMisses++;
    // [LAW:nothing-unseen] Asking for the environment is a statusline
    // request's answer too, and is judged against its client's wait. It is
    // no render, so it is counted as an environment miss, not a render.
    return replyOf(
      { ok: true, need: ENVIRONMENT_NEEDED },
      STAY_UP,
      (delivery) => timed(parts, { at: t0, lateness }, delivery),
    );
  }
  // [LAW:no-ambient-temporal-coupling] Counted before the render's first
  // await: the close waits for every counted render to be judged, so one
  // admitted before it is never missed.
  stats.requestsTotal++;
  const draw = async (): Promise<RenderRecord> => {
    let answered: StatuslineAnswer | undefined;
    try {
      if (!checked.ok) return renderRecord(refusedRender(checked.problems));
      const clientEndsAt = clientEndsOf(checked.req.deadline, arrival);
      const trace = new PollTrace(
        clock,
        (name) => memoryPanelOf(parts.rendererProcess(name), parts.limits),
        {
          id: order,
          session: checked.req.sighting.sessionId,
          arrival: arrival.epochMs,
          deadline: checked.req.deadline,
        },
        clientEndsAt,
        parts.threadCpuMs,
        t0,
        initialCpu,
        accepted.lost,
      );
      poll = trace;
      trace.prepared("checkpoint");
      // [LAW:single-enforcer] Judged against the launches before the
      // request becomes the session's data: one that joins a launch is
      // held as part of it, and one an ended launch's agent sent too late
      // brings nothing back.
      const admission = parts.launches.admit(
        checked.req.sighting,
        checked.req.hints.launchId,
      );
      if (admission.kind === "refused")
        return renderRecord(exitedAgentRender(admission.reason));
      const renderer = parts.rendererFor(
        checked.req,
        checked.registration.execution,
        order,
      );
      // [LAW:parse-dont-validate] What the host reads of the sighting's
      // sections, its sightings' marks, read once where it takes the
      // request. The renderer reads its own where it takes it.
      const sections = sectionsOfSighting(checked.req.sighting);
      sighted(checked.req, sections, "drawing");
      // [LAW:one-source-of-truth] Its answer is its own client's, drawn for
      // a request and never pushed: its `encoding` says how that answer is
      // spelled, and no feed reads it (src/daemon/frame-feed.ts).
      finishPoll = parts.collector.beginPoll(checked.req, order);
      // [LAW:no-ambient-temporal-coupling] Account for a process's /clear
      // before yielding. The order of disk completions says nothing about
      // which session the process now owns.
      const sessionArrival = takeUp(parts, checked, order);
      trace.prepared("admission");
      const current = () =>
        parts.displayRequest(checked.req.sighting.sessionId) ?? checked.req;
      let latest, metadata;
      // [LAW:one-source-of-truth] Keep the directory, its failure and the
      // session's current request together across the wait.
      do {
        latest = current();
        metadata = await parts.prepareCheckout(latest);
        if (parts.closing.aborted) {
          noteFacts(facts, {
            sid: checked.req.sighting.sessionId,
            renderer: renderer.name,
            ended: "closed",
          });
          return failedDraw(new DaemonClosing("render"), null);
        }
      } while (latest !== current());
      trace.prepared("checkout");
      const prepared = located(
        latest,
        metadata.location,
        metadata.gitDirectory,
      );
      answered = await answerStatusline(
        renderer,
        parts.publishFrame,
        parts.collector,
        clock,
        parts.closing,
        prepared,
        // [LAW:one-source-of-truth] The book's, the newest request's, so a
        // request that arrived behind a newer one runs nothing in its older
        // environment.
        parts.sessionBook.environmentOf(checked.req.sighting.sessionId),
        order,
        sessionArrival,
        {
          original: checked.req,
          clientEndsAt,
          // [LAW:no-ambient-temporal-coupling] Loss of the only recipient
          // comes from the connection's phase or its reply deadline.
          gone: () => {
            const gone =
              timedOut() ||
              clientLeft() ||
              (clientEndsAt !== null && clock.monotonic() >= clientEndsAt);
            // A synchronous observation can precede the timer callback.
            if (gone) trace.capture();
            return gone;
          },
          site: parts.heldSite(checked.req),
          took: parts.statuslineTaken,
        },
        facts,
        parts.selectedAfterContext,
        poll,
      );
      // The event's first fact is the session the draw names, which readers
      // of the log find a session's renders by, so where the environment
      // came from is said after the draw.
      noteFacts(facts, {
        env: checked.environmentFrom,
        ...cacheTallyFacts(parts.payloadProviders),
      });
      const rendered = renderRecord(answered);
      sighted(
        checked.req,
        sections,
        rendered.reply.unsent === null ? answered.seen : "failed",
      );
      return rendered;
    } catch (error) {
      // [LAW:single-enforcer] If the answer never reaches the connection,
      // it still settles the present that the renderer handed back. The
      // answer answers its own throws, so one with no answer came before
      // the request's checkout was looked up, and states nothing.
      answered?.settled(
        failedBecause(`its reply was never made: ${failureOf(error).message}`),
      );
      return failedDraw(error, answered?.stated ?? null);
    }
  };
  return recorded(await draw(), lateness);
};

const replyToStats = async ({ parts }: ReplyCall): Promise<Reply> => {
  const { clock, limits, watcherRegistry: watchers } = parts;
  const { gitProvider, usageStore, windows } = parts.payloadProviders;
  // [LAW:single-enforcer] Stats requests do NOT bump request counters —
  // observability shouldn't pollute the metric being observed.
  // [LAW:nothing-unseen] Each mailbox as the request found it, before its
  // own input joins it: the input holding it and everything ahead.
  const held = parts
    .renderers()
    .map((runtime) => ({ ...runtime, mailbox: runtime.renderer.stats() }));
  const renderers = await Promise.all(
    held.map(({ renderer, process, mailbox }) =>
      rendererPanel(
        {
          name: renderer.name,
          ask: (until) =>
            renderer
              .command({ kind: "stats" }, until)
              .then(({ stats }) => stats),
          process,
          mailbox,
        },
        limits,
        clock,
        parts.closing,
      ),
    ),
  );
  return stay({
    ok: true,
    stats: parts.stats.snapshot({
      gitCache: gitProvider.getStats(),
      usageCache: usageStore.getStats(),
      sources: sourceSnapshots(parts),
      fileEvents: parts.fileEvents.stats(),
      sourceRuns: parts.sourceRuns.stats(),
      runs: parts.runs.stats(),
      transcriptReads: transcriptReads(),
      transcriptParses: windows.stats(),
      collector: parts.collector.stats(),
      launches: parts.launches.size,
      frameFeeds: parts.frameFeeds.getStats(),
      watchersActive: watchers.size(),
      dirWatchesActive: watchers.dirWatches(),
      polledPaths: watchers.polledPaths(),
      clients: parts.renderSightings.list(instantAt(clock)),
      bundle: parts.bundle,
      sourceDigest: parts.sourceDigest,
      linkKeyId: parts.linkSigner.keyId(),
      host: limits.host(),
      renderers,
    }),
  });
};

const REPLIES: Replies = {
  shutdown: {
    closing: closingRequest,
    reply: async () => replyOf({ ok: true, output: "" }, exitAfterFlush(0)),
  },
  recording: {
    closing: closingRequest,
    reply: async ({ parts, timedOut, accepted }, req) => {
      try {
        // [LAW:parse-dont-validate] Parsed first: the line below names the
        // command's renderer, and nothing an untrusted request says is logged
        // as fact before it is parsed. So a malformed command read late is
        // answered BAD_REQUEST and writes no `recording` line: nothing
        // well-formed was there to carry out.
        const command = recordingCommandOf(req.command);
        // [LAW:no-ambient-temporal-coupling] The daemon's TIMEOUT answer to a
        // recording command means it did not run (`BACKSTOP_BOUNDS_READ`), so
        // one read after its client was told that is not carried out. Its
        // reply is that same TIMEOUT, which the connection drops and logs as
        // dropped. Read once, on the parsed command and before it is carried
        // out: a command read in time is held, and its client is told nothing
        // before its own outcome.
        if (timedOut()) {
          // [LAW:nothing-unseen] Named by its renderer, as the event's other
          // lines are, and said under the request's id, which its TIMEOUT
          // answer carried. The connection's drop line says a reply went to no
          // one, and why: the client was already told TIMEOUT. It says neither
          // which request that was nor whether it ran.
          parts.log(
            "info",
            eventLine("recording", [
              ["renderer", command.renderer],
              ["req", String(accepted.id)],
              ["outcome", "not-carried-out"],
              ["reason", "its client was already told TIMEOUT"],
            ]),
          );
          return stay(timeoutResponse(accepted.id));
        }
        return stay({ ok: true, output: await parts.recordRenderer(command) });
      } catch (error) {
        // A command the client got wrong is refused; one the renderer failed
        // to carry out is the daemon's failure.
        const failure = failureOf(error);
        return failure.kind === "bad-request"
          ? refusal("BAD_REQUEST", failure.message)
          : stay(failedWith(failure.message));
      }
    },
  },
  pointer: {
    closing: closingRequest,
    reply: async ({ parts }, req) => {
      const session = parseSessionId(req.sessionId);
      if (!session.ok)
        return refusal("BAD_REQUEST", `pointer's sessionId ${session.problem}`);
      const owner = parseOwner(req.owner);
      if (owner.kind !== "ok")
        return refusal("BAD_REQUEST", `pointer's ${owner.reason}`);
      const admitted = parts.frameFeeds.pointerOf(session.id, owner.value);
      return admitted.kind === "ok"
        ? stay({ ok: true, output: "" })
        : refusal("BAD_REQUEST", admitted.reason);
    },
  },
  // [LAW:one-source-of-truth] Carries nothing: the start's refusal file is
  // what is read.
  "feeder-start": {
    closing: closingRequest,
    reply: async ({ parts }) => {
      parts.feederStarted();
      return stay({ ok: true, output: "" });
    },
  },
  stats: { closing: closingRequest, reply: replyToStats },
  render: { reply: replyToRender, closing: closingRender },
  [SESSION_RENDER_KIND]: { reply: replyToRender, closing: closingRender },
  click: {
    closing: closingClickReply,
    reply: async (call, req) => {
      const { outcome } = await clickEvent(call, (facts, click) =>
        clickOutcome(call.parts, req, facts, click),
      );
      return stay(clickReply(outcome));
    },
  },
  debug: {
    closing: closingRequest,
    reply: async ({ parts }, req) => {
      // [LAW:single-enforcer] One trust-boundary check at the wire edge —
      // `what` is untrusted JSON. isDebugWhat narrows it to the discriminated
      // union the introspector consumes; an invalid value short-circuits
      // here, not deep inside buildDebugSnapshot.
      // [LAW:no-silent-failure] Include the allowed values so a CLI consumer
      // (or operator) sees what is supported without grep.
      if (!isDebugWhat(req.what))
        return refusal(
          "BAD_REQUEST",
          `unknown debug 'what': ${String(req.what)} (have: ${DEBUG_WHATS.join(", ")})`,
        );
      const { snapshot } = await parts.renderer.command({
        kind: "debug",
        what: req.what,
      });
      return stay({ ok: true, debug: snapshot });
    },
  },
};

// [LAW:no-ambient-temporal-coupling] How long the stats reply waits for any
// one renderer's own answer: half the connection backstop's bound on the
// request, so the host's snapshot and the write fit in the rest.
export const RENDERER_STATS_WAIT_MS = REQUEST_TIMEOUT_MS / 2;

// [LAW:one-type-per-behavior] One renderer's panel, built alike for every
// renderer: its memory where it is, its mailbox, and its own answer of
// itself, or why there was none, so one renderer that cannot answer fails its
// panel and not the reply. One not running is not asked, so a stats request
// is no input it refused, and one starting or busy is waited for only as
// long as the reply can spare: its mailbox says what holds it.
export async function rendererPanel(
  {
    name,
    ask,
    process: state,
    mailbox,
  }: {
    readonly name: RendererName;
    // Its own answer of itself, through its mailbox, while it is waited for.
    readonly ask: (until: AbortSignal) => Promise<RendererStats>;
    readonly process: RendererProcessState;
    readonly mailbox: MailboxStats;
  },
  limits: Pick<DaemonParts["limits"], "renderer">,
  clock: Pick<DaemonParts["clock"], "after" | "failed">,
  closing: AbortSignal,
): Promise<RendererPanel> {
  return {
    name,
    process: memoryPanelOf(state, limits),
    mailbox,
    stats:
      state.kind === "not-running"
        ? {
            kind: "failed",
            reason: `not asked: it is not running: ${state.why}`,
          }
        : await askedWithin(name, ask, clock, closing),
  };
}

// [LAW:single-enforcer] The one bounded wait, so a reply the close ends
// stops waiting with it.
async function askedWithin(
  name: RendererName,
  ask: (until: AbortSignal) => Promise<RendererStats>,
  clock: Pick<DaemonParts["clock"], "after" | "failed">,
  closing: AbortSignal,
): Promise<Asked<RendererStats>> {
  try {
    const waited = await waitWithin(
      `renderer ${name} stats wait`,
      ask,
      RENDERER_STATS_WAIT_MS,
      clock,
      closing,
    );
    switch (waited.end) {
      case "answered":
        return { kind: "ok", value: waited.value };
      case "deadline":
        return {
          kind: "failed",
          reason: `no answer within ${RENDERER_STATS_WAIT_MS} ms`,
        };
      case "closed":
        return { kind: "failed", reason: "the daemon closed" };
    }
  } catch (thrown) {
    return { kind: "failed", reason: failureOf(thrown).detail };
  }
}

// Where a renderer's memory is, as its panel says it: a process of its own is
// read against the limit as the backstop last read it.
function memoryPanelOf(
  state: RendererProcessState,
  limits: Pick<DaemonParts["limits"], "renderer">,
): RendererMemoryPanel {
  switch (state.kind) {
    case "in-host":
    case "not-running":
      return state;
    case "spawned":
      return { kind: "process", memory: limits.renderer(state.process) };
  }
}

// [LAW:nothing-unseen] Every source's refreshes from the one ledger, beside
// how many homes of each scope the host's owners keep and how many a view
// holds.
function sourceSnapshots(parts: DaemonParts): SourceSnapshots {
  const {
    payloadProviders: {
      gitProvider,
      tmuxService,
      usageStore,
      managedStorage,
      hostService,
      transcriptLanes,
    },
    refreshLedger,
  } = parts;
  const git = gitProvider.getStats();
  const tmux = tmuxService.getStats();
  const today = usageStore.scanStats();
  const storage = managedStorage.stats();
  return {
    records: refreshLedger.snapshot(),
    homes: {
      daemon: 1,
      configDir: today.entries,
      repo: git.size,
      session: usageStore.getStats().size,
      pane: tmux.entries,
    },
    referenced: {
      git: git.referenced,
      tmux: tmux.referenced,
      host: hostService.referencedCount(),
      today: today.referenced,
      pluginStorage: storage.referenced,
      transcript: transcriptLanes.stats().referenced,
    },
    pluginStorage: {
      folders: storage.folders,
      faults: storage.faults,
      lost: storage.lost,
    },
  };
}

// [LAW:nothing-unseen][LAW:single-enforcer] One click event per click,
// however it arrived (a `click` request, the URL handler's frame), whatever
// its outcome: how long it was queued behind the loop from its accept, how
// long it then took, and what it learned on the way (who delivered it, a
// status-line click's link, the verb that ran, its session). A field absent
// means it stopped before it.
async function clickEvent(
  { parts, accepted, timedOut, clientLeft }: ReplyCall,
  run: (facts: RequestFacts, click: ClickInFlight) => Promise<Clicked>,
): Promise<Clicked> {
  const { clock } = parts;
  const t0 = clock.monotonic();
  const facts: RequestFacts = [
    ["req", String(accepted.id)],
    ["queued", `${spanMs(accepted.at, t0)}ms`],
  ];
  // When a click still waiting in the mailbox is refused: its client was told
  // TIMEOUT, which says the click did not run, or a client that waited for the
  // answer left. The connection knows which clients wait (the forwarder does
  // not), so its `clientLeft` already says so. How long its turn took to come
  // refuses nothing.
  const click: ClickInFlight = {
    received: tickFromMilliseconds(accepted.at),
    gone: () => timedOut() || clientLeft(),
  };
  // [LAW:single-enforcer] Whatever a click throws is its outcome, whichever
  // arm it took, so every click writes its event.
  const { outcome, desktop } = await run(facts, click).catch(
    (thrown: unknown): Clicked => nothingLeft(failureOf(thrown)),
  );
  // Whether the client was told TIMEOUT, and whether a client that waited
  // hung up, by the time the click was done.
  noteFacts(facts, {
    timedOut: timedOut() ? "Y" : "N",
    clientLeft: clientLeft() ? "Y" : "N",
  });
  const { level, line } = requestEvent(
    "click",
    facts,
    outcome,
    elapsedMs(clock, t0),
  );
  parts.log(level, line);
  return { outcome, desktop };
}

// A click as it ended: its outcome, and the acts it left to the machine its
// writer runs on, in the order asked, which are part of what it came to
// however it ended: a click that failed after asking one still asked it.
interface Clicked {
  readonly outcome: RequestOutcome;
  readonly desktop: readonly DesktopAct[];
}

const nothingLeft = (outcome: RequestOutcome): Clicked => ({
  outcome,
  desktop: [],
});

// [LAW:parse-dont-validate][LAW:no-silent-failure] A click request run to its
// outcome. Its url is untrusted JSON, refused here unless it is a string, and
// whatever the click then throws is its outcome too, so every click writes its
// event: a refusal of the link or its arguments is a bad request, and anything
// else thrown is the daemon's failure — a program the click ran, or a bug —
// recorded with the stack that says which.
async function clickOutcome(
  parts: DaemonParts,
  req: { readonly url: unknown },
  facts: RequestFacts,
  click: ClickInFlight,
): Promise<Clicked> {
  noteFacts(facts, { via: "cli" });
  const { url } = req;
  if (typeof url !== "string")
    return nothingLeft(
      badRequest(`a click's url is a string, got ${typeof url}`),
    );
  return ranClick(
    parts,
    routeClick(parts, parseClick(url, parts.linkSigner), ACTS_ON_DAEMON),
    facts,
    click,
  );
}

// [LAW:parse-dont-validate] The URL handler's frame as a click: a frame of a
// version the daemon does not speak, or one with no url, is refused like a
// link that does not open.
function readUrlFrame(
  frame: Record<string, unknown>,
  parts: DaemonParts,
): RoutedClick {
  const { urlV, url, actsOn = ACTS_ON_DAEMON } = frame;
  if (typeof urlV !== "number" || !URL_FRAME_VERSIONS.has(urlV))
    return refusedClick(
      `the URL handler's frame version ${inspect(urlV)} is not one this daemon speaks (${[...URL_FRAME_VERSIONS].join(", ")})`,
    );
  if (typeof url !== "string")
    return refusedClick("the URL handler's frame carries no url string");
  // [LAW:parse-dont-validate] Where the click's copy and open act, read once
  // here: a place this daemon does not know is refused, and so is a frame whose
  // writer reads no verdict to carry acts on the desktop in.
  if (actsOn !== ACTS_ON_DAEMON && actsOn !== ACTS_ON_DESKTOP)
    return refusedClick(
      `the URL handler's frame asks its acts on ${inspect(actsOn)}, which is not a place this daemon knows (${ACTS_ON_DAEMON}, ${ACTS_ON_DESKTOP})`,
    );
  if (actsOn === ACTS_ON_DESKTOP && !awaitsVerdict(urlV))
    return refusedClick(
      `a version ${urlV} frame reads no verdict, so the acts it asks on the desktop cannot reach it`,
    );
  return routeClick(parts, parseClick(url, parts.linkSigner), actsOn);
}

// [LAW:no-silent-failure] The URL handler's frame, answered with its verdict
// the moment it is read and run to its outcome after. A link that does not
// open is refused here, as a bad request on the click's event and in the
// verdict, whose writer shows it as a notification, never dropped. A verb's
// own failure is held on the bar; a writer told once its click landed is also
// told it (`landedReply`), because it never sees the bar.
function urlClick(
  call: ReplyCall,
  frame: Record<string, unknown>,
): HandledRequest {
  const { parts } = call;
  const read = readUrlFrame(frame, parts);
  const onDesktop = read.kind === "link" && read.actsOn === ACTS_ON_DESKTOP;
  // [LAW:nothing-unseen] Where the click's acts went, and how many went to the
  // desktop: zero acts and no count are different facts.
  const land = (): Promise<Clicked> =>
    clickEvent(call, async (facts, click) => {
      noteFacts(facts, {
        via: "forwarder",
        urlV: String(frame.urlV),
        ...(read.kind === "link" ? { actsOn: read.actsOn } : {}),
      });
      const clicked = await ranClick(parts, read, facts, click);
      noteFacts(facts, { desktop: String(clicked.desktop.length) });
      return clicked;
    });
  return {
    kind: "url",
    told: onDesktop
      ? { when: "landed", land: async () => landedReply(parts, await land()) }
      : toldAtOnce(
          frame.urlV,
          read.kind === "refused"
            ? clickReply(read.failure)
            : { ok: true, output: "" },
          async () => void (await land()),
        ),
  };
}

// [LAW:single-enforcer] The verdict of a writer told once its click landed: the
// acts it left for the writer to carry out, and its failure when it failed,
// whether or not it asked for any act. One shape says "the link was taken and
// its click then failed", so the writer never mistakes a verb's own failure for
// a link refused or a forward that took nothing. The bar holds the failure too,
// as for any click.
// [LAW:no-silent-failure] A verdict its writer never took (it gave up waiting,
// or the verdict could not be sent) takes its acts and its failure with it, and
// the daemon says so.
function landedReply(parts: DaemonParts, { desktop, outcome }: Clicked): Reply {
  return replyOf(
    {
      ok: true,
      output: "",
      desktopActs: desktop,
      ...(outcome.kind === "ok" ? {} : { desktopError: outcome.message }),
    },
    STAY_UP,
    (delivery) => {
      const lost = [
        ...(desktop.length > 0
          ? [`${desktop.length} copy or open act(s)`]
          : []),
        ...(outcome.kind === "ok" ? [] : ["the click's failure"]),
      ];
      if (delivery.kind !== "taken" && lost.length > 0)
        parts.log(
          "warn",
          `${lost.join(" and ")} for the machine the URL handler runs on did not reach it: the verdict that carries them was lost: ${delivery.lost}`,
        );
    },
  );
}

type ClickLink = Extract<ReadClick, { kind: "link" }>;
type RoutedClick =
  | (ClickLink & { readonly target: RendererHost; readonly actsOn: ActsOn })
  | {
      readonly kind: "refused";
      readonly failure: Failure;
      readonly signed: Extract<ReadClick, { kind: "refused" }>["signed"];
    };

function refusedClick(
  problem: string,
  signed?: Extract<ReadClick, { kind: "refused" }>["signed"],
): RoutedClick {
  return { kind: "refused", failure: badRequest(problem), signed };
}

// [LAW:single-enforcer] Both entrances resolve the signed publisher before
// they promise delivery. A link never admits a renderer bundle of its own.
function routeClick(
  parts: DaemonParts,
  read: ReadClick,
  actsOn: ActsOn,
): RoutedClick {
  if (read.kind === "refused") return refusedClick(read.problem, read.signed);

  const { source } = read;
  if (source === undefined) return { ...read, target: parts.renderer, actsOn };
  // [LAW:single-enforcer] A link goes to the renderer that drew it, even
  // after its session moved: only that renderer holds what the link
  // captured. Whether what its click writes lands is the session's hold,
  // decided where the write is taken (src/daemon/session-stores.ts).
  const target = parts.rendererForClick(source.renderer, source.session);
  if (target.kind !== "host")
    return {
      kind: "refused",
      failure: target,
      signed: { link: read.link, verb: read.click.verb },
    };
  return { ...read, target: target.host, actsOn };
}

// [LAW:types-are-the-program] A refused click has an outcome already.
// An admitted click enters the renderer mailbox.
async function ranClick(
  parts: DaemonParts,
  read: RoutedClick,
  facts: RequestFacts,
  click: ClickInFlight,
): Promise<Clicked> {
  switch (read.kind) {
    case "refused":
      if (read.signed !== undefined) noteFacts(facts, read.signed);
      return nothingLeft(read.failure);
    case "link":
      noteFacts(facts, { link: read.link });
      return handleClick(parts, read, facts, click);
  }
}

// [LAW:single-enforcer] A click that runs a verb is one turn of the renderer,
// which decides what it means and acts on it (src/renderer/click.ts); the
// host parses its session at the one session-id checkpoint, holds the session
// for as long as the turn runs, and records the turn on the click's event.
// [LAW:types-are-the-program] A turn that threw is the click's outcome by its
// failure's kind, never by its message (`failureOf`): a bad argument (an
// unknown verb, invalid arguments) is a bad request, anything else the
// daemon's failure.
async function handleClick(
  parts: DaemonParts,
  {
    click: admitted,
    source,
    relaunchPid,
    runEvidence,
    actsOn,
    target,
  }: Extract<RoutedClick, { kind: "link" }>,
  facts: RequestFacts,
  click: ClickInFlight,
): Promise<Clicked> {
  const { verb } = admitted;
  const session = admitted.session ?? null;
  noteFacts(facts, { verb, sid: session ?? "-", renderer: target.name });
  if (session !== null) parts.collector.clicked(session);
  // [LAW:no-ambient-temporal-coupling] Made as its turn comes: a click whose
  // client took a TIMEOUT never lands, since TIMEOUT told that client it did
  // not run, and one whose client left while it waited has no one to answer.
  if (relaunchPid !== undefined && session !== null)
    await parts.relaunchSession(session, relaunchPid, () => !click.gone());
  const delivered = await target.answerClick(session, actsOn, () =>
    relaunchPid === undefined && click.gone()
      ? failureOf(new ClickAbandoned(verb))
      : {
          kind: "event",
          runEvidence,
          event: {
            kind: "click",
            click: admitted,
            placementSeed: placementSeedOf(randomUUID()),
            received: click.received,
            context:
              admitted.scope === "global"
                ? null
                : parts.sessionBook.contextOf(
                    admitted.session,
                    source?.pid === undefined
                      ? parts.displayRequest(admitted.session)
                      : parts.processRequests.latest(
                          admitted.session,
                          source.pid,
                        ),
                  ),
          },
        },
  );
  // [LAW:nothing-unseen] How long the click waited for the renderer's turn.
  noteFacts(facts, { mailbox: `${delivered.queuedMs}ms` });
  facts.push(...delivered.record, ...stageFields(delivered.stages));
  // The acts the turn handed to the desktop, in the order asked, leave with
  // the click however it ended; what is left of its outcomes answers it.
  const { desktop, answered } = apartDesktop(delivered.settled);
  if (delivered.kind === "threw")
    return { outcome: delivered.failure, desktop };
  // [LAW:no-silent-failure] A click whose changes did not land, or whose act
  // did not go, says so in its answer: by the first that did not. A skipped
  // act's cause is its changes' own outcome, which answers instead.
  const missed = answered.find(
    (outcome): outcome is Answering =>
      outcome.kind !== "ok" && outcome.kind !== "skipped",
  );
  return {
    outcome: missed === undefined ? { kind: "ok" } : clickFailure(missed),
    desktop,
  };
}

type Answering = Exclude<EffectOutcome, { kind: "ok" | "skipped" }>;

// A turn's outcomes told apart: the acts the desktop carries out, which are
// part of no failure, and the rest, which answer the click.
function apartDesktop(settled: readonly HostOutcome[]): {
  readonly desktop: readonly DesktopAct[];
  readonly answered: readonly EffectOutcome[];
} {
  const desktop: DesktopAct[] = [];
  const answered: EffectOutcome[] = [];
  for (const outcome of settled)
    if (outcome.kind === "desktop") desktop.push(outcome.act);
    else answered.push(outcome);
  return { desktop, answered };
}

// [LAW:types-are-the-program] An effect's outcome as its click's: a refusal is
// the user's to act on, a close is the daemon's, anything else failed.
function clickFailure(outcome: Answering): RequestOutcome {
  const kind = CLICK_FAILURE[outcome.kind];
  return { kind, message: outcome.reason, detail: outcome.reason };
}

const CLICK_FAILURE = {
  refused: "bad-request",
  failed: "threw",
  closing: "closing",
} as const;

// [LAW:single-enforcer] The reply a click's outcome is answered with.
function clickReply(outcome: RequestOutcome): Response {
  switch (outcome.kind) {
    case "ok":
      return { ok: true, output: "" };
    case "bad-request":
      return refused("BAD_REQUEST", outcome.message);
    case "threw":
    case "closing":
    case "abandoned":
    case "down":
      return failedWith(outcome.message);
  }
}

// [LAW:types-are-the-program] The answer to a well-formed report from an
// agent that has exited: abandoned, since the agent that sent it is gone and
// nobody reads its bar, never a malformed request.
const exitedAgentRender = (reason: string) => ({
  outcome: {
    kind: "abandoned",
    message: reason,
    detail: reason,
  } satisfies Failure,
  clean: false as const,
  stated: null,
  resp: failedWith(reason),
  settled: NOTHING_TO_SETTLE,
});

// The answer to a request the checkpoint refused.
const refusedRender = (problems: string[]) => ({
  outcome: badRequest(...problems),
  clean: false as const,
  stated: null,
  resp: refused("BAD_REQUEST", `malformed hookData: ${problems.join("; ")}`),
  settled: NOTHING_TO_SETTLE,
});
