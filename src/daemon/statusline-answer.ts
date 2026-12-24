// A render request answered by its renderer: the host delivers the session's
// context, then the request's one draw, performs the effects that draw's turn
// returned, and answers the client with the one frame presented for it, in the
// encoding the client asked for.

import {
  markStatusline,
  printSite,
  prints,
  type PrintSite,
} from "../render/printed-statusline.js";
import type { Took } from "./statusline-takes.js";
import type { SiteHold } from "./print-sites.js";
import { nothing } from "../utils/nothing.js";
import type {
  Notification,
  RequestId,
  TurnOutcome,
} from "../renderer-interface/interface.js";
import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import { elapsedMs, type Timekeeper } from "../time.js";
import type { CheckoutLocation } from "../utils/git-root.js";
import type { Outcome } from "../utils/outcome.js";
import { failedWith, RENDER_ANSWERS } from "./foundations/render-answers.js";
import {
  DaemonClosing,
  renderFailure,
  type Failure,
} from "./foundations/verb-error.js";
import { failureOf } from "./foundations/host-failure.js";
import type { Response } from "./foundations/protocol";
import type { PublishFrame } from "./foundations/frame-publication.js";
import type { Delivery } from "./foundations/delivery.js";
import { timeoutResponse } from "./foundations/request-deadline.js";
import type { FrameSeen } from "./foundations/sightings";
import type { Collector } from "./collector.js";
import type { SessionEnvironment } from "./foundations/session-env.js";
import type { SessionId } from "./foundations/session-id.js";
import type { PollFrame } from "./poll-frames.js";
import type { PollTrace } from "./poll-misses.js";
import { firstPresent, type HeardPresent } from "./heard-frames.js";
import type { HostTurn, Made, RendererHost } from "./renderer-host.js";
import { noteFacts, type RequestFacts } from "./foundations/request-event.js";
import type { Arrival } from "./session-continuity.js";
import type { Rendered, Stated } from "./stated-troubles.js";

interface Answering {
  readonly resp: Response;
  // What the client's sighting records the frame drew as.
  readonly seen: FrameSeen;
  // [LAW:effects-at-boundaries] Told by the connection, once, what became of
  // the answer.
  readonly settled: (delivery: Delivery) => void;
}

// [LAW:types-are-the-program] An answer, as its event is judged
// (src/daemon/stated-troubles.ts): one is ok once its frame is presented and
// encoded, and a frame refused after its draw, for the close or its encoding,
// is a failure that still states what the frame met.
export type StatuslineAnswer = Answering & Rendered;

// What the sender of a reply that owes no one anything tells it.
export const NOTHING_TO_SETTLE: (delivery: Delivery) => void = nothing;

// [LAW:types-are-the-program] No draw was sent, so there is no presentation
// to settle. Its request still records an abandoned outcome.
const DRAW_ABANDONED: Failure = {
  kind: "abandoned",
  message: "the statusline reply has no recipient",
  detail: "the statusline reply has no recipient",
};

// [LAW:types-are-the-program] How the request's draw ended, with what it
// answers from: the turn drawn, and the frame it presented where one answers.
type Ending =
  | {
      readonly kind: "answered";
      readonly turn: HostTurn;
      readonly answer: HeardPresent;
    }
  // No frame answers: the draw threw, presented nothing, or was refused for
  // the daemon's close or the recipient's leaving.
  | {
      readonly kind: "threw";
      readonly turn: HostTurn;
      readonly failure: Failure;
    }
  | { readonly kind: "unpresented"; readonly turn: HostTurn }
  | { readonly kind: "closed"; readonly turn: HostTurn }
  | { readonly kind: "abandoned"; readonly turn: HostTurn };

// [LAW:no-silent-failure] A request whose turn did not answer it is answered
// with a failure naming the renderer, never with an empty bar. `error` is what
// the request's event records: the failure's detail, an Error's stack
// included; the client reads its message after the renderer and `doing`.
function failed(
  host: RendererHost,
  failure: Failure,
  stated: Stated,
  doing = "",
): StatuslineAnswer {
  return {
    outcome: renderFailure(failure),
    clean: false,
    stated,
    resp: failedWith(`renderer ${host.name}: ${doing}${failure.message}`),
    seen: "failed",
    settled: NOTHING_TO_SETTLE,
  };
}

const NO_REPOSITORY: CheckoutLocation = {
  main: "",
  worktree: "",
  subpath: "",
  noRepo: true,
};

// [LAW:effects-at-boundaries] The request's context as both its turns take
// it: the checkout its directory is in, read by the host, so the renderer
// reads no file for it and the two turns read one location.
export function located(
  req: CheckedRenderRequest,
  found: Outcome<CheckoutLocation>,
  gitDirectory?: Outcome<string>,
) {
  const location =
    found.kind === "ok"
      ? found.value
      : found.kind === "absent"
        ? NO_REPOSITORY
        : undefined;
  return {
    gitDirectory,
    error: found.kind === "failed" ? found.reason : null,
    req: location === undefined ? req : { ...req, location },
  };
}

// A turn's time, or `-` for a turn no renderer answered.
const msOf = (ms: number | null): string => (ms === null ? "-" : `${ms}ms`);

// [LAW:nothing-unseen] What a turn the request's answer took learned, on the
// request's own event.
function recorded(facts: RequestFacts, delivered: TurnOutcome): void {
  facts.push(...delivered.record);
}

type ContextNotice = Extract<Notification, { kind: "context" }>;
// [LAW:single-enforcer] One startup decision for the first renderer, its
// handoff and the request event. On the wire, no offer means no field.
const ADMISSION: Record<Arrival["kind"], Pick<ContextNotice, "startup">> = {
  known: {},
  continues: {},
  fresh: { startup: true },
};

type ContextNoticeOf = (
  facts: Pick<ContextNotice, "context" | "worldState">,
) => ContextNotice;

export type SelectedAfterContext = (
  session: SessionId,
  initial: RendererHost,
  result: HostTurn,
  contextNotice: ContextNoticeOf,
  poll?: PollTrace,
) => Promise<{ host: RendererHost; configured: HostTurn }>;

// [LAW:no-ambient-temporal-coupling] How a new request reaches the collector,
// for a statusline and a launch's birth alike: it is heard, so the session's
// record is live, and then referenced until the returned release, so no sweep
// retires the session while the request's turns run.
export function requestedTurn(
  collector: Pick<
    Collector<CheckedRenderRequest>,
    "requested" | "referenceSession"
  >,
  req: CheckedRenderRequest,
  environment: SessionEnvironment,
  gitDirectory?: Outcome<string>,
): () => void {
  collector.requested(req, environment, gitDirectory);
  return collector.referenceSession(req.sighting.sessionId);
}

// [LAW:single-enforcer] Check for close in the mailbox slot. Teardown
// could have begun closing the views while the context or draw waited.
const unlessClosing =
  <N extends Notification>(closing: AbortSignal, event: () => N) =>
  (): Made<N> =>
    closing.aborted
      ? failureOf(new DaemonClosing("render"))
      : { kind: "event", event: event() };

// [LAW:single-enforcer] A launch stops at the same context turn that
// selects the renderer for a statusline's draw.
export async function contextTurn(
  host: RendererHost,
  collector: Pick<Collector<CheckedRenderRequest>, "documentOf">,
  closing: AbortSignal,
  req: CheckedRenderRequest,
  arrival: Arrival,
  selectedAfterContext: SelectedAfterContext,
  poll?: PollTrace,
): Promise<{ host: RendererHost; configured: HostTurn }> {
  // [LAW:one-source-of-truth] A handoff reads live facts in the new
  // renderer's slot, but the arrival belongs to the original request.
  const contextNotice: ContextNoticeOf = (live) => ({
    kind: "context",
    ...live,
    ...ADMISSION[arrival.kind],
  });
  const configured = await host.answer(
    "context",
    unlessClosing(closing, () =>
      contextNotice({
        context: req,
        worldState: collector.documentOf(req.sighting.sessionId),
      }),
    ),
    poll,
  );
  return !closing.aborted
    ? selectedAfterContext(
        req.sighting.sessionId,
        host,
        configured,
        contextNotice,
        poll,
      )
    : { host, configured };
}

export async function answerStatusline(
  host: RendererHost,
  publish: PublishFrame,
  collector: Pick<
    Collector<CheckedRenderRequest>,
    "requested" | "referenceSession" | "documentOf"
  >,
  clock: Pick<Timekeeper, "monotonic">,
  // The daemon's close, which refuses the request's turns.
  closing: AbortSignal,
  prepared: ReturnType<typeof located>,
  environment: SessionEnvironment,
  id: RequestId,
  arrival: Arrival,
  recipient: {
    // The client may still be waiting when a newer poll takes the session.
    readonly original?: CheckedRenderRequest;
    // When the client hangs up, on the monotonic clock; nothing for a client
    // that states no deadline.
    readonly clientEndsAt: number | null;
    readonly gone: () => boolean;
    // Where the waiting client's rows print, as the host holds the site.
    readonly site: SiteHold;
    // Hears the answer Claude Code's client took, and the site it prints at.
    readonly took: (took: Took) => void;
  },
  facts: RequestFacts,
  selectedAfterContext: SelectedAfterContext,
  poll?: PollTrace,
): Promise<StatuslineAnswer> {
  // [LAW:one-source-of-truth] Use the same session request as the book and
  // feeds for both the collector and renderer subscriptions. The waiting
  // client's own deadline, output encoding and printing pane stay its own.
  const { req, error: checkoutError } = prepared;
  const request = recipient.original ?? req;
  const presentation =
    request.hints === req.hints ? req : { ...req, hints: request.hints };
  const session = req.sighting.sessionId;
  // [LAW:single-enforcer] Each present a turn returned is settled once,
  // whichever path ends the request: a renderer is owed one `effect-done`
  // for each.
  const settledPresents = new WeakSet<HeardPresent>();
  const settle = (
    turn: HostTurn,
    present: HeardPresent,
    reason: string | null,
  ): void => {
    if (settledPresents.has(present)) return;
    settledPresents.add(present);
    turn.settlePresentation(present, reason);
  };
  // The last frame the request's draw made, whatever became of it, and the
  // turn that made it. A turn refused for the close or the recipient's
  // leaving draws nothing, and one that threw before presenting leaves the
  // frame before it the request's latest word.
  // Typed by its initializer: the draw assigns it inside `answered`, which
  // the compiler does not follow into the catch.
  let made = null as {
    readonly present: HeardPresent;
    readonly turn: HostTurn;
  } | null;
  // [LAW:no-silent-failure] A failed lookup leaves the location unknown. The
  // request's event says why, and the bar does not offer to initialize Git.
  // [LAW:one-source-of-truth] What the event states of what went wrong is
  // what the request reached: its checkout's lookup, and the last frame its
  // draw made.
  const statedSoFar = (): Stated => ({
    session,
    checkoutError,
    trouble: made?.present.trouble ?? null,
  });
  // [LAW:single-enforcer] A throw past the lookup is answered here, by the
  // one unit that knows what the request reached, so its event states its
  // checkout and the frame it left outstanding is settled.
  try {
    return await answered();
  } catch (e) {
    const failure = failureOf(e);
    if (made !== null) settle(made.turn, made.present, failure.message);
    return failed(host, failure, statedSoFar());
  }

  async function answered(): Promise<StatuslineAnswer> {
    const abandoned = (): boolean => !closing.aborted && recipient.gone();
    // The request references its session from its context to its answer,
    // draw included.
    const release = requestedTurn(
      collector,
      req,
      environment,
      prepared.gitDirectory,
    );
    poll?.prepared("collector");
    let configured: HostTurn;
    // [LAW:types-are-the-program] Every present a turn returned, in its order,
    // is performed or refused: the first statusline frame for this request is
    // the one the turn drew for it, and nothing else may answer it. A turn that
    // threw answers nothing, so its frame is refused too, though it still says
    // what the draw met. A change was the host's to perform as the turn
    // answered.
    const drawnBy = (turn: HostTurn): HeardPresent | null => {
      const done = (effect: HeardPresent, reason: string): void =>
        settle(turn, effect, reason);
      const drawn = firstPresent(turn.effects, session, id) ?? null;
      for (const effect of turn.effects) {
        switch (effect.kind) {
          case "present":
            if (effect.request !== id)
              done(
                effect,
                `presents request ${effect.request}, not this turn's ${id}`,
              );
            else if (effect.session !== session)
              done(
                effect,
                `presents session ${JSON.stringify(effect.session)}, not this request's ${JSON.stringify(session)}`,
              );
            else if (drawn !== effect)
              done(effect, `a second statusline frame for request ${id}`);
            else if (turn.kind === "threw") done(effect, "its turn threw");
            break;
          case "change":
            break;
        }
      }
      return drawn;
    };
    // [LAW:single-enforcer] The request's one draw: admitted only while the
    // reply has a recipient, and the frame it presents is the request's answer.
    // A draw that presents nothing, or threw, ends the request with its cause.
    const drawOnce = async (): Promise<Ending> => {
      const draw = unlessClosing(closing, () => ({
        kind: "request",
        id,
        context: presentation,
      }));
      // [LAW:no-ambient-temporal-coupling] Admit the draw only while the reply
      // has a recipient. A closure or deadline can land while the mailbox is
      // serving something else.
      const turn = await host.answer(
        "request",
        () => (abandoned() ? DRAW_ABANDONED : draw()),
        poll,
      );
      const drawn = drawnBy(turn);
      if (drawn !== null) made = { present: drawn, turn };
      if (turn.kind === "threw") {
        // A draw refused for the recipient's leaving, or for the close, is
        // those endings: neither is a throw of the renderer's, and a throw
        // while the close is under way is still the renderer's.
        if (turn.failure === DRAW_ABANDONED) return { kind: "abandoned", turn };
        return turn.failure.kind === "closing"
          ? { kind: "closed", turn }
          : { kind: "threw", turn, failure: turn.failure };
      }
      if (drawn === null) return { kind: "unpresented", turn };
      return { kind: "answered", turn, answer: drawn };
    };
    let ending: Ending;
    try {
      // [LAW:effects-at-boundaries] The collector has seen even a hit. A
      // confirmed frame owes no second renderer receipt. Its events are
      // still acknowledged only if this client takes the answer.
      if (arrival.kind === "known" && !closing.aborted) {
        const cached = host.reuse(
          presentation,
          collector.documentOf(session),
          poll,
        );
        poll?.prepared("reuse");
        if (cached && !abandoned()) {
          noteFacts(facts, { sid: session, renderer: host.name, cached: "Y" });
          return encode(cached, (reason) => {
            if (reason === null) cached.taken();
          });
        }
      }
      // [LAW:no-ambient-temporal-coupling] The host owns the order: the
      // session's context goes first, and its output's subscriptions reach the
      // collector as the turn answers, so the draw covers every run the view
      // names. The draw is the host's, after the context, and holds no place in
      // the mailbox: another input's turn that lands meanwhile, one that evicts
      // the session's view included, moves what the draw reads. The world state
      // is read when the context's slot comes up, not when the request arrives,
      // so an input that lands between the two cannot leave an older document.
      ({ host, configured } = await contextTurn(
        host,
        collector,
        closing,
        req,
        arrival,
        selectedAfterContext,
        poll,
      ));
      // [LAW:nothing-unseen] The context turn's record leads: it opens with the
      // session, which the event's readers key on (`render sid=`), and says
      // what the context was, whether or not a request turn runs after it.
      recorded(facts, configured);
      if (ADMISSION[arrival.kind].startup)
        noteFacts(facts, { terminalStartup: "eligible" });
      if (configured.kind === "threw") {
        noteFacts(facts, { renderer: host.name });
        return failed(
          host,
          configured.failure,
          statedSoFar(),
          "its context turn: ",
        );
      }
      // [LAW:single-enforcer] The context's matching config turn is part of
      // readiness. Its failure ends this request before the draw.
      if (configured.configFailure !== undefined) {
        noteFacts(facts, { renderer: host.name });
        return failed(
          host,
          configured.configFailure,
          statedSoFar(),
          "its config turn: ",
        );
      }
      // [LAW:effects-at-boundaries] The context still serves the shared
      // session, including panes. Only the draw belongs to the connection that
      // asked for the reply.
      const leftUntilClient =
        recipient.clientEndsAt === null
          ? "-"
          : `${Math.round(recipient.clientEndsAt - clock.monotonic())}ms`;
      noteFacts(facts, {
        deadline: `${request.deadline.kind}:${leftUntilClient}`,
      });
      ending = await drawOnce();
      noteFacts(facts, { ended: ending.kind });
    } finally {
      release();
    }
    const delivered = ending.turn;
    // [LAW:one-source-of-truth] The event's draw facts are the frame's whose
    // trouble it states: the last frame the draw made, else the turn that ended
    // the draw, such as a draw that threw, with what it reached.
    const framed = made?.turn ?? delivered;
    recorded(facts, framed);
    // [LAW:nothing-unseen] Both turns' times in the renderer, their waits in
    // the mailbox and their hops, beside `took`: what the renderer and reaching
    // it cost this request. `drew=` is the draw's own turn, with `encoded=` for
    // its bytes.
    noteFacts(facts, {
      configured: msOf(configured.turnMs),
      drew: msOf(delivered.turnMs),
      mailbox: `${configured.queuedMs + delivered.queuedMs}ms`,
      hop:
        configured.hopMs === null || delivered.hopMs === null
          ? "-"
          : `${configured.hopMs + delivered.hopMs}ms`,
      renderer: host.name,
    });
    const stated = statedSoFar();
    if (ending.kind === "abandoned")
      return {
        outcome: DRAW_ABANDONED,
        clean: false,
        stated,
        resp: timeoutResponse(id, DRAW_ABANDONED.message),
        seen: "failed",
        settled: NOTHING_TO_SETTLE,
      };
    noteFacts(facts, {
      effects:
        ending.turn.effects
          .map((e) => (e.kind === "present" ? `present:${e.surface}` : e.kind))
          .join(",") || "-",
    });
    if (ending.kind === "closed")
      return failed(host, failureOf(new DaemonClosing("render")), stated);
    if (ending.kind === "threw") return failed(host, ending.failure, stated);
    if (ending.kind === "unpresented")
      return failed(
        host,
        failureOf(new Error(`presented no statusline frame for request ${id}`)),
        stated,
      );
    return encode(ending.answer, (reason) =>
      settle(ending.turn, ending.answer, reason),
    );
  }

  function encode(
    presented: PollFrame,
    done: (reason: string | null) => void,
  ): StatuslineAnswer {
    const stated = { session, checkoutError, trouble: presented.trouble };
    const encodeFrom = clock.monotonic();
    // Where Claude prints this answer's marked rows: its tmux pane, or its own
    // terminal. A client that draws the frame itself prints at no site.
    // [LAW:single-enforcer] printSite decides the site. An answer prints there
    // only as ANSI, so the encoding is the one condition added here, and the
    // marks and the early read both take the site from this line.
    const site: PrintSite =
      request.encoding === "ansi"
        ? printSite(request)
        : { kind: "refused", reason: "the client draws the frame itself" };
    // The rows are taken at a site only where they print marked.
    const held: SiteHold = site.kind === "refused" ? site : recipient.site;
    let resp: Response;
    let rows: number;
    try {
      // [LAW:one-source-of-truth] The mailbox that presented this frame is
      // the authority on its publisher, independent of later session moves.
      const frame = publish(presented.frame, { renderer: host.name, session });
      // [LAW:dataflow-not-control-flow] exception: marks say where Claude's
      // rows are at the site they print at. A frame with no such site (a
      // client that draws it, or one that is not Claude's statusline) has no
      // rows to mark and goes out as drawn.
      const printed = prints(site) ? markStatusline(frame, "poll") : frame;
      rows = printed.rows.length;
      resp = RENDER_ANSWERS[request.encoding](printed);
    } catch (e) {
      const failure = failureOf(e);
      done(`encoding its frame threw: ${failure.message}`);
      return failed(host, failure, stated, "its frame could not be encoded: ");
    }
    // [LAW:nothing-unseen] The bytes' share of the draw's time, beside
    // `drew=`.
    // [LAW:nothing-unseen] The rows the answer printed, beside `took`: what a
    // report of a window trailing the footer needs first.
    noteFacts(facts, {
      encoded: `${elapsedMs(clock, encodeFrom)}ms`,
      rows: String(rows),
    });
    return {
      outcome: { kind: "ok" },
      resp,
      seen: presented.frame.motion,
      // [LAW:single-enforcer] Clean is a frame drawn with nothing pending: one
      // that still draws a value pending is no plain render.
      clean: presented.frame.pending.length === 0,
      stated,
      settled: (delivery) => {
        done(
          delivery.kind === "taken"
            ? null
            : `the client did not take the answer: ${delivery.lost}`,
        );
        // An answer Claude takes from its client sets its site's rows. The
        // host hears of those rows alone, and of the process that took them,
        // or that the client named none.
        // [LAW:types-are-the-program] A take is recorded at the site the host
        // holds for this request, the one its window lane places from. A site
        // it cannot hold is refused there, with the reason, and binds no rows.
        // [LAW:dataflow-not-control-flow] exception: a delivery that was not taken
        // records no height. One that timed out still prints a one-row notice
        // (RENDER_TIMED_OUT, src/outcome-plan.ts), which the host does not hear of,
        // so the height it last recorded goes stale until the subscription reports
        // the site, about a second later.
        if (held.kind !== "refused" && delivery.kind === "taken")
          recipient.took({
            pid: request.sighting.pid ?? null,
            session: request.sighting.sessionId,
            site: held,
            rows,
          });
      },
    };
  }
}
