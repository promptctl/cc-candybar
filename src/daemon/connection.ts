import type { PaneHello } from "./pane-subscription.js";
// A daemon's connection: one request answered, or one session's frames pushed,
// over a stream. The socket is what a daemon's process hands it, and nothing
// here needs one, so a test runs a connection's behaviour in a jest worker.
// It needs two things of a stream that a socket gives by nature: Buffer chunks,
// and being destroyed when its peer vanishes, because a flush that never settles
// strands the exit.

import type { SessionId } from "./foundations/session-id.js";
import type { Duplex } from "node:stream";
import { inspect } from "node:util";
import type { ServedDaemon } from "./daemon.js";
import { framed, renderFailed } from "./foundations/render-answers.js";
import { NOTHING_TO_SETTLE } from "./statusline-answer.js";
import {
  failedBecause,
  hungUpBefore,
  supersededBecause,
  TAKEN,
  type Lost,
} from "./foundations/delivery.js";
import { peerClosedPipe } from "../proc/pipe.js";
import {
  LAUNCH_HELD,
  PROTOCOL_VERSION,
  classifyInbound,
  makeFrameReader,
  type Inbound,
} from "./foundations/protocol";
import {
  httpReplyOf,
  replyOf,
  STAY_UP,
  type HandledRequest,
  type Reply,
} from "./reply.js";
import {
  makeHttpRequestReader,
  startsHttp,
  type HttpRequest,
} from "./foundations/http-request.js";
import { parseObservation } from "./claude-observation.js";
import { OBSERVATION_PATH } from "../../plugin/hooks/observation.js";
import type { Response } from "./foundations/protocol";
import { type Lane } from "../config/lanes.js";
import type { PointerOwner } from "./frame-feed.js";
import { newestWins } from "../utils/newest-wins.js";
import {
  REQUEST_TIMEOUT_MS,
  backstopBoundsRead,
  timeoutResponse,
} from "./foundations/request-deadline.js";

// What a connection reads of its daemon.
export type ConnectionDaemon = Pick<
  ServedDaemon,
  | "stats"
  | "clock"
  | "handle"
  | "enroll"
  | "subscribe"
  | "exit"
  | "log"
  | "observeClaude"
>;

// What an answer owes its sender once its fate is known: the exit it carries,
// and whether the client took it.
type Owed = Pick<Reply, "afterFlush" | "settled">;
const OWES_NOTHING: Owed = { afterFlush: STAY_UP, settled: NOTHING_TO_SETTLE };

// [LAW:types-are-the-program] A connection's one state.
// - `awaiting`: no frame yet; a client is taken to wait.
// - `answering`: a request is read, and its client waits for the answer under
//   the backstop.
// - `held`: a request the backstop does not bound once read, per its kind
//   (`BACKSTOP_BOUNDS_READ`): its client waits for the answer, however long it
//   takes.
// - `unattended`: a url frame is read. The URL handler app waits for no
//   outcome, reading the verdict on its link at most, so its hanging up is its
//   design, not a peer leaving: the frame stays in flight until its click is
//   handled, however long that takes. `told`: its writer was written its
//   verdict, the socket's one answer.
// - `answered`: the socket's one answer is written: the reply (a refusal of
//   a subscribe included), or the backstop's TIMEOUT.
// - `standing`: the connection stands for something until its peer closes
//   it: a session's subscription, or a launched agent's life. `release` is
//   what its close ends.
// - `closed`: over, and nothing more is sent: the peer has gone, a url
//   frame's click is done, or a stream was refused. `from` is the phase it ended in, so whether the
//   deadline passed and whether a waiting client left stay readable.
type Open =
  | { readonly kind: "awaiting" }
  | { readonly kind: "answering" }
  | { readonly kind: "held" }
  | { readonly kind: "unattended"; readonly told: boolean }
  | { readonly kind: "answered"; readonly by: "reply" | "backstop" }
  | { readonly kind: "standing"; readonly release: () => void };
type Phase = Open | { readonly kind: "closed"; readonly from: Open };

// What happens to a connection, carrying the answer it would send.
type Event =
  | { kind: "enroll"; hello: PaneHello }
  | { readonly kind: "read"; readonly opens: Open }
  | { readonly kind: "unparsed"; readonly answer: Reply }
  | { readonly kind: "deadline"; readonly answer: Reply }
  | { readonly kind: "replied"; readonly answer: Reply }
  | { readonly kind: "verdict"; readonly answer: Reply }
  | { readonly kind: "failed"; readonly answer: Reply }
  | { readonly kind: "landed" }
  | { readonly kind: "refused"; readonly answer: Reply }
  | {
      readonly kind: "subscribe";
      readonly sessionId: SessionId;
      readonly lane: Lane;
      readonly owner: PointerOwner | null;
    }
  // `told` is what the connection says once it stands: a launch is told it is
  // held, and a subscription's frames say it themselves.
  | {
      readonly kind: "attached";
      readonly release: () => void;
      readonly told: Reply | null;
    }
  | { readonly kind: "close" };

// What a step does besides moving the state.
type Act =
  | { kind: "attach-pane"; hello: PaneHello }
  | { readonly kind: "none" }
  | { readonly kind: "write"; readonly answer: Reply }
  | {
      readonly kind: "drop";
      readonly what: string;
      readonly owed: Owed;
      readonly lost: Lost;
    }
  | {
      readonly kind: "attach";
      readonly sessionId: SessionId;
      readonly lane: Lane;
      readonly owner: PointerOwner | null;
    }
  | { readonly kind: "release"; readonly release: () => void }
  // Written without ending the connection, which stands on.
  | { readonly kind: "tell"; readonly answer: Reply };

type Step = readonly [Phase, Act];

// A connection is in flight until it is over, or until it stands, which
// daemon-stats counts as a subscriber or a launch instead.
const inFlight = (p: Phase): boolean =>
  p.kind !== "standing" && p.kind !== "closed";

// While the backstop is armed: an answer is owed under the deadline. `held`
// and `unattended` are not armed: reading either disarms the backstop.
const armed = (p: Phase): boolean =>
  p.kind === "awaiting" || p.kind === "answering";

// [LAW:one-source-of-truth] Whether the deadline passed, read off the phase.
function lapsed(p: Phase): boolean {
  switch (p.kind) {
    case "answered":
      return p.by === "backstop";
    case "closed":
      return lapsed(p.from);
    case "awaiting":
    case "answering":
    case "held":
    case "unattended":
    case "standing":
      return false;
  }
}

// [LAW:one-source-of-truth] Whether a client that waited for its answer hung
// up before it came. A url frame's writer never waited, so it never left.
const left = (p: Phase): boolean =>
  p.kind === "closed" &&
  (p.from.kind === "awaiting" ||
    p.from.kind === "answering" ||
    p.from.kind === "held");

// [LAW:dataflow-not-control-flow] What a frame puts a waiting connection in is
// a fact of what was sent.
const opened = (inbound: Inbound): Open =>
  inbound.kind === "url"
    ? { kind: "unattended", told: false }
    : backstopBoundsRead(inbound.req?.kind)
      ? { kind: "answering" }
      : { kind: "held" };

// [LAW:single-enforcer] The one judge of why a reply was lost: one the
// backstop's TIMEOUT answered first is superseded, whatever became of the
// TIMEOUT; a client that waited and left, or a closed pipe (a hang-up the loop
// has not read yet), is a hang-up; and anything else is the send's own
// failure. `error` is the send's, or null where no send was made.
const lostAt = (
  p: Phase,
  why: string,
  error: NodeJS.ErrnoException | null,
): Lost =>
  lapsed(p)
    ? supersededBecause(why)
    : left(p) || (error !== null && peerClosedPipe(error))
      ? hungUpBefore(why)
      : failedBecause(why);

const NONE: Act = { kind: "none" };
const write = (answer: Reply): Act => ({ kind: "write", answer });
const dropped = (p: Phase, owed: Owed, what = "answer"): Act => ({
  kind: "drop",
  what,
  owed,
  lost: lostAt(
    p,
    lapsed(p)
      ? "the client already received a TIMEOUT response"
      : `the connection is ${p.kind}`,
    null,
  ),
});

// [LAW:types-are-the-program] Every transition, as what each event does in
// each phase. The table is total over both, so a move it does not name
// cannot be made, and no handler reads the phase to decide for itself.
const STEP: {
  readonly [K in Event["kind"]]: (
    p: Phase,
    e: Extract<Event, { kind: K }>,
  ) => Step;
} = {
  // [LAW:dataflow-not-control-flow] Whether a client waits for the answer is
  // a fact of what it sent. A frame read in any later phase moves nothing:
  // its work runs, and its answer goes nowhere. A render read late warms the
  // next tick.
  read: (p, e) => (p.kind === "awaiting" ? [e.opens, NONE] : [p, NONE]),
  unparsed: (p, e) =>
    p.kind === "awaiting"
      ? [{ kind: "answered", by: "reply" }, write(e.answer)]
      : [p, dropped(p, e.answer)],
  deadline: (p, e) => {
    switch (p.kind) {
      case "awaiting":
      case "answering":
        return [{ kind: "answered", by: "backstop" }, write(e.answer)];
      // A deadline deferred before the frame was read still arrives in `held`
      // or `unattended`, and moves nothing: reading the frame disarmed the
      // backstop (`armed`). A held request's wait, a click's or a recording
      // command's, ends with its own outcome or its client, and a url frame's
      // click runs however late its turn comes.
      case "held":
      case "unattended":
      case "answered":
      case "standing":
      case "closed":
        return [p, NONE];
    }
  },
  // An exit is sequenced on its own reply's flush (reply.ts), so a reply that
  // will never be sent takes its exit with it: a busy daemon reads a request
  // the backstop has already answered. That client heard TIMEOUT, not an
  // exit, and a statusline client asks again on its next tick.
  replied: (p, e) => {
    switch (p.kind) {
      case "answering":
      case "held":
        return [{ kind: "answered", by: "reply" }, write(e.answer)];
      // [LAW:no-silent-failure] A client that hung up waiting is written to
      // all the same: the flush fails, and the exit the reply carries runs on
      // that failure as it would on success.
      case "closed":
        return p.from.kind === "answering" || p.from.kind === "held"
          ? [p, write(e.answer)]
          : [p, dropped(p, e.answer)];
      case "awaiting":
      case "unattended":
      case "answered":
      case "standing":
        return [p, dropped(p, e.answer)];
    }
  },
  // The app is told whether its link opened, or what its click came to, as the
  // frame asked, and the click runs on, still unattended. A url frame read
  // after the backstop answered is told nothing more: TIMEOUT was the
  // socket's one answer.
  verdict: (p, e) =>
    p.kind !== "unattended" || p.told
      ? [p, dropped(p, e.answer)]
      : [{ ...p, told: true }, write(e.answer)],
  // [LAW:no-silent-failure] Answered with the failure whoever sent the
  // frame: a request's client, or a URL handler, which reads it as its
  // verdict. A url frame whose handler failed has no click to land, so it is
  // over once told, and told only if its socket has had no answer yet.
  failed: (p, e) => {
    switch (p.kind) {
      case "answering":
      case "held":
        return [{ kind: "answered", by: "reply" }, write(e.answer)];
      case "unattended":
        return [
          { kind: "closed", from: p },
          p.told ? dropped(p, e.answer) : write(e.answer),
        ];
      case "awaiting":
      case "answered":
      case "standing":
      case "closed":
        return [p, dropped(p, e.answer)];
    }
  },
  landed: (p) =>
    p.kind === "unattended" ? [{ kind: "closed", from: p }, NONE] : [p, NONE],
  // A refused subscription is over: its refusal ends the stream, and a frame
  // still waiting for the socket to drain is dropped, as newest-wins drops
  // any frame a newer one replaces. The feed refuses inside the subscribe,
  // where the refusal is the request's answer, or while the stream stands,
  // having already let it go.
  refused: (p, e) => {
    switch (p.kind) {
      case "answering":
      case "held":
        return [{ kind: "answered", by: "reply" }, write(e.answer)];
      case "standing":
        return [{ kind: "closed", from: p }, write(e.answer)];
      case "awaiting":
      case "unattended":
      case "answered":
      case "closed":
        return [p, dropped(p, e.answer)];
    }
  },
  // Only a waiting client's subscribe attaches: one the backstop answered
  // while it was on its way, or whose subscriber hung up first, is not a
  // subscription.
  enroll: (p, e) =>
    p.kind === "answering"
      ? [p, { kind: "attach-pane", hello: e.hello }]
      : [p, NONE],
  subscribe: (p, e) =>
    p.kind === "answering"
      ? [
          p,
          {
            kind: "attach",
            sessionId: e.sessionId,
            lane: e.lane,
            owner: e.owner,
          },
        ]
      : [
          p,
          dropped(
            p,
            OWES_NOTHING,
            `subscribe sid=${JSON.stringify(e.sessionId)} lane=${e.lane}`,
          ),
        ],
  // The connection becomes the subscription only once it stands, so a
  // subscribe that throws stays answering, and is answered RENDER_FAILED.
  // A launch is `held`, since nothing bounds its read, and stands the same
  // way. One whose launcher hung up before it stood is released at once:
  // its close is its end.
  attached: (p, e) =>
    p.kind === "answering" || p.kind === "held"
      ? [
          { kind: "standing", release: e.release },
          e.told === null ? NONE : { kind: "tell", answer: e.told },
        ]
      : [p, { kind: "release", release: e.release }],
  close: (p) => {
    switch (p.kind) {
      case "standing":
        return [
          { kind: "closed", from: p },
          { kind: "release", release: p.release },
        ];
      case "awaiting":
      case "answering":
      case "held":
      case "answered":
        return [{ kind: "closed", from: p }, NONE];
      // A url frame's writer hangs up by design: it stays in flight until its
      // click has landed.
      case "unattended":
      case "closed":
        return [p, NONE];
    }
  },
};

const step = (p: Phase, e: Event): Step =>
  (STEP[e.kind] as (p: Phase, e: Event) => Step)(p, e);

export function handleConnection(daemon: ConnectionDaemon, sock: Duplex): void {
  // [LAW:single-enforcer] A client that ends its side has ended the exchange:
  // the daemon's side ends with it, before any answer. Said here, so no stream
  // a connection runs over has to be built to say it.
  sock.allowHalfOpen = false;
  // [LAW:effects-at-boundaries] Which request this is and when it was
  // accepted, on the monotonic clock: a render says how long it waited from
  // here to begin.
  const lost = new AbortController();
  const accepted = { ...daemon.stats.accept(), lost: lost.signal };
  daemon.stats.inFlight++;
  let phase: Phase = { kind: "awaiting" };
  // [LAW:one-source-of-truth] How this connection's answers are written: as
  // frames, unless its first byte opened an HTTP request (startsHttp). A
  // connection that never writes is answered as a frame client.
  let answerOf: (resp: Response) => Reply = replyOf;

  // Per-request timeout protects the daemon from a single slow request
  // (e.g. a hung git call) blocking subsequent connections. It abandons the
  // RESPONSE. The handler owns what can still land: shared session context
  // and reads, a draw already sent, and clicks as their own rules admit.
  //
  // [LAW:one-source-of-truth] That is safe for the transcript-fs path because
  // the work is bounded + shared, not orphaned: the today aggregate and
  // per-session usage compute behind a SingleFlight (src/utils/single-flight.ts),
  // so a timed-out render that abandoned its await leaves behind the ONE
  // canonical in-flight scan, which the next render coalesces onto rather than
  // duplicating. A timeout therefore adds zero new fs work — there is never
  // more than one scan per key to orphan. Cancellation would be both messier
  // and wasteful here (the in-flight scan is exactly what the next tick needs).
  //
  // [LAW:no-ambient-temporal-coupling] A busy daemon runs its expired timers
  // before it reads the sockets that filled meanwhile, so the backstop answers
  // on the turn after: a frame already waiting on the socket is read first,
  // and a request in it that is held once read (`BACKSTOP_BOUNDS_READ`) is
  // never answered TIMEOUT for the daemon's own delay.
  // The deferred deadline is not cancelled: in a phase that is not armed the
  // phase table moves nothing for it.
  const clearBackstop = daemon.clock.after(
    "request backstop",
    REQUEST_TIMEOUT_MS,
    () =>
      daemon.clock.defer("request backstop", () =>
        on({
          kind: "deadline",
          answer: answerOf(timeoutResponse(accepted.id)),
        }),
      ),
  );

  // [LAW:single-enforcer] The one move of the state. In flight, the backstop
  // and the timeout count are properties of the phase, so each changes
  // exactly once, as a move crosses its line.
  function on(e: Event): void {
    const [next, act] = step(phase, e);
    if (inFlight(phase) && !inFlight(next)) daemon.stats.inFlight--;
    if (armed(phase) && !armed(next)) clearBackstop();
    if (!lapsed(phase) && lapsed(next)) daemon.stats.requestsTimedOut++;
    const gone =
      (!lapsed(phase) && lapsed(next)) || (!left(phase) && left(next));
    phase = next;
    if (gone) lost.abort();
    perform(act);
  }

  function perform(act: Act): void {
    switch (act.kind) {
      case "none":
        return;
      case "write":
        return send(act.answer);
      // [LAW:no-silent-failure] Said, because a daemon told to exit is
      // staying up.
      case "drop":
        const [level, what] = act.owed.afterFlush.dropped(act.what);
        daemon.log(level, `${what} dropped: ${act.lost.lost}`);
        return act.owed.settled(act.lost);
      case "attach-pane":
        return attachPane(act.hello);
      case "attach":
        return attach(act.sessionId, act.lane, act.owner);
      case "release":
        return act.release();
      case "tell":
        sock.write(act.answer.frame);
        return;
      default: {
        const unperformed: never = act;
        throw new Error(`no act ${inspect(unperformed)}`);
      }
    }
  }

  // [LAW:no-ambient-temporal-coupling] The one write to the socket, which ends
  // the stream. The reply's after-flush (an exit, or nothing) is performed by
  // sock.end's completion callback, which Node invokes on 'finish' OR 'error' —
  // a total signal. A peer that vanished mid-flush still settles, so the exit
  // wish can never be stranded on a dead socket, and a live peer always has
  // the frame in the kernel buffer before process.exit (unix-socket data
  // survives writer exit). No fixed sleep stands between the write and the
  // exit; the shutdown's SIGKILL backstop (exit-backstop.ts) is the
  // unrelated last-resort safety.
  //
  // A reply comes framed (reply.ts `replyOf`): one too big to send is already
  // its RENDER_FAILED, so a client is never left on a stream nothing answers.
  function send({ frame, unsent, afterFlush, settled }: Reply): void {
    const settle = (): void => afterFlush.perform(daemon.exit);
    // [LAW:no-silent-failure] Said in the daemon's log as well as to the
    // client: a render's event records the failure, but no other reply
    // writes an event.
    if (unsent !== null)
      daemon.log("error", `response unsendable: ${inspect(unsent)}`);
    try {
      // [LAW:single-enforcer] Told once, on every exit, whether the client
      // took this response, and why not. A peer that already left fails the
      // flush (it ended its side), so a clean one is the client holding the
      // response.
      sock.end(frame, (err?: NodeJS.ErrnoException | null) => {
        settled(
          unsent !== null
            ? lostAt(phase, `it could not be sent: ${unsent.message}`, null)
            : err != null
              ? lostAt(phase, err.code ?? err.message, err)
              : TAKEN,
        );
        settle();
      });
    } catch (e) {
      // [LAW:no-silent-failure] The response is lost (socket already torn
      // down), but the exit wish must not be.
      daemon.log("warn", `response write failed: ${(e as Error).message}`);
      settled(
        lostAt(
          phase,
          `its write failed: ${(e as Error).message}`,
          e as NodeJS.ErrnoException,
        ),
      );
      settle();
    }
  }

  function receivedFrame(frame: unknown): "done" {
    const inbound = classifyInbound(frame);
    on({ kind: "read", opens: opened(inbound) });
    // [LAW:single-enforcer] A handler that throws before its promise is one
    // that rejects: both are answered by the one catch below.
    new Promise<HandledRequest>((resolve) =>
      resolve(
        daemon.handle(
          inbound,
          () => lapsed(phase),
          accepted,
          () => left(phase),
        ),
      ),
    )
      .then((r) => {
        switch (r.kind) {
          case "url":
            return clicked(r);
          case "reply":
            return on({ kind: "replied", answer: r });
          case "pane-enroll":
            return on({ kind: "enroll", hello: r.hello });
          // [LAW:single-enforcer] A launch stands on its connection as a
          // subscription does: the close is its end.
          // Told it is held, so its launcher knows the daemon took its
          // birth rather than dropping before it read it.
          case "launch":
            return on({
              kind: "attached",
              release: r.release,
              told: replyOf(LAUNCH_HELD),
            });
          case "subscribe":
            return on({
              kind: "subscribe",
              sessionId: r.sessionId,
              lane: r.lane,
              owner: r.owner,
            });
          default: {
            const unhandled: never = r;
            throw new Error(`no handling for ${inspect(unhandled)}`);
          }
        }
      })
      .catch((err: unknown) => {
        daemon.log("error", `handler threw: ${inspect(err)}`);
        on({ kind: "failed", answer: replyOf(renderFailed(err)) });
      });
    // [LAW:single-enforcer] A connection carries one frame: the reader reads
    // nothing after it.
    return "done";
  }

  function unparsed(err: Error): void {
    daemon.log("warn", `frame parse failed: ${err.message}`);
    on({
      kind: "unparsed",
      answer: answerOf({
        ok: false,
        error: err.message,
        code: "BAD_REQUEST",
        daemonV: PROTOCOL_VERSION,
      }),
    });
  }

  // A url frame's verdict, told at once or once its click has landed, as the
  // frame asked, and its click, which is in flight until it lands. A version 1
  // writer has closed and is told nothing.
  function clicked({ told }: Extract<HandledRequest, { kind: "url" }>): void {
    // [LAW:types-are-the-program] Each way of being told is handled here, and
    // a new one does not compile until it is.
    const landing = async (): Promise<void> => {
      switch (told.when) {
        case "never":
          return told.land();
        case "at-once":
          on({ kind: "verdict", answer: replyOf(told.verdict) });
          return told.land();
        case "landed":
          return on({ kind: "verdict", answer: await told.land() });
      }
    };
    // [LAW:no-silent-failure] A landing that throws reaches the clock, which
    // shows it on every bar; the connection hears it landed all the same.
    daemon.clock.detach("url click landing", async () => {
      try {
        await landing();
      } finally {
        on({ kind: "landed" });
      }
    });
  }

  // The connection becomes the session's subscription: no reply, no request
  // timeout, and frames until the subscriber closes it.
  // [LAW:no-ambient-temporal-coupling] A subscriber slower than the frames
  // gets the newest one when its socket drains, never a backlog of stale ones.
  function attachPane(hello: PaneHello): void {
    const push = newestWins(sock);
    const release = daemon.enroll(hello, {
      disconnect: () => sock.destroy(),
      update: (placement, json, done) => {
        // The same coalesced write carries placement and the latest frame for
        // that session, including the positive hello before its first frame.
        const envelope = (frame: string) =>
          JSON.stringify({ kind: "pane-state", ...placement }).slice(0, -1) +
          ',"frame":' +
          frame +
          "}";
        const packet = framed(json ?? "null", envelope, JSON.stringify);
        if (packet.unsent)
          daemon.log(
            "error",
            "pane frame unsendable: " + packet.unsent.message,
          );
        push(packet.frame, (written) => done?.(written && !packet.unsent));
      },
      refused: (error) =>
        on({
          kind: "refused",
          answer: replyOf({
            ok: false,
            error,
            code: "SWITCHED_OFF",
            daemonV: PROTOCOL_VERSION,
          }),
        }),
    });
    on({ kind: "attached", release, told: null });
  }
  function attach(
    sessionId: SessionId,
    lane: Lane,
    owner: PointerOwner | null,
  ): void {
    const push = newestWins(sock);
    const release = daemon.subscribe(sessionId, {
      lane,
      owner,
      // [LAW:no-silent-failure] A frame that cannot be pushed (past the cap)
      // is pushed as the render failure naming why. Ending the stream
      // would cause subscribers to reconnect into the same failure.
      frame: (json, settled) => {
        const { frame, unsent } = framed(
          json,
          (answer) => answer,
          JSON.stringify,
        );
        if (unsent !== null)
          daemon.log("error", `pushed frame unsendable: ${inspect(unsent)}`);
        push(frame, (written) => settled(written && unsent === null));
      },
      refused: (resp) => on({ kind: "refused", answer: replyOf(resp) }),
      drawing: () => true,
      display: { kind: "over-session" },
    });
    on({ kind: "attached", release, told: null });
  }

  // A Claude Code instance's observation, over HTTP: answered at once, or,
  // for a claim on focus, standing until the registry ends it or its
  // instance's side closes, which is the claim's release.
  function receivedHttp(request: HttpRequest): void {
    on({ kind: "read", opens: { kind: "answering" } });
    const refuse = (error: string): void => {
      daemon.log("warn", `claude observation refused: ${error}`);
      on({
        kind: "replied",
        answer: httpReplyOf({
          ok: false,
          error,
          code: "BAD_REQUEST",
          daemonV: PROTOCOL_VERSION,
        }),
      });
    };
    if (request.method !== "POST" || request.target !== OBSERVATION_PATH)
      return refuse(`nothing answers ${request.method} ${request.target}`);
    const parsed = parseObservation(request.body);
    if (!parsed.ok) return refuse(parsed.problem);
    if (parsed.unread.length > 0)
      daemon.log(
        "info",
        `claude observation pid=${parsed.observation.pid} carried fields this build lacks: ${parsed.unread.join(",")}`,
      );
    let taking: ReturnType<ConnectionDaemon["observeClaude"]>;
    try {
      taking = daemon.observeClaude(parsed.observation, accepted.id, {
        end: (observed) =>
          on({ kind: "refused", answer: httpReplyOf({ ok: true, observed }) }),
      });
    } catch (err) {
      // [LAW:no-silent-failure] Answered as a frame request's throw is.
      daemon.log("error", `claude observation threw: ${inspect(err)}`);
      return on({ kind: "failed", answer: httpReplyOf(renderFailed(err)) });
    }
    switch (taking.kind) {
      case "held":
        return on({ kind: "attached", release: taking.release, told: null });
      case "answered":
        return on({
          kind: "replied",
          answer: httpReplyOf({ ok: true, observed: taking.observed }),
        });
      case "refused":
        return on({ kind: "replied", answer: httpReplyOf(taking.refusal) });
    }
  }

  // [LAW:single-enforcer] The connection's reader, chosen once by its first
  // byte: every accepted stream passes here, counted and under the backstop
  // whichever protocol it speaks.
  let read = (chunk: Buffer): void => {
    if (chunk.length === 0) return;
    if (startsHttp(chunk[0]!)) {
      answerOf = httpReplyOf;
      read = makeHttpRequestReader(receivedHttp, unparsed);
    } else read = makeFrameReader(receivedFrame, unparsed);
    read(chunk);
  };
  sock.on("data", (chunk: Buffer) => read(chunk));
  // A closed pipe is the client hanging up, which ends a connection and is no
  // fault of the socket: a statusline reply it hung up on is recorded as its
  // request's delivery, a stream it left ends as any stream ends, and any
  // other client leaving is its own business. Any other error is the socket's
  // own, and said.
  sock.on("error", (err: NodeJS.ErrnoException) => {
    if (!peerClosedPipe(err))
      daemon.log("warn", `socket error: ${err.message}`);
  });
  sock.on("close", () => on({ kind: "close" }));
}
