// A render request answered by its renderer: the host delivers the session's
// context, waits on its world state, then delivers the request, performs the
// effects the request's turn returned, and answers the client with the one
// frame presented for it, in the encoding the client asked for.

import type {
  Notification,
  Present,
  RequestId,
  TurnOutcome,
} from "../renderer-interface/interface.js";
import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import { elapsedMs, type Timekeeper } from "../time.js";
import { waitWithin } from "../utils/reading.js";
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
import type { HostTurn, Made, RendererHost } from "./renderer-host.js";
import { noteFacts, type RequestFacts } from "./foundations/request-event.js";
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
export const NOTHING_TO_SETTLE = (_delivery: Delivery): void => {};

// [LAW:types-are-the-program] No draw was sent, so there is no presentation
// to settle. Its request still records an abandoned outcome.
const DRAW_ABANDONED: Failure = {
  kind: "abandoned",
  message: "the statusline reply has no recipient",
  detail: "the statusline reply has no recipient",
};

// [LAW:types-are-the-program] How the request's draws ended, with what each
// ending answers from: the last turn drawn, and the frame it presented where
// one answers.
type Ending =
  // A frame answers: it owes nothing, or what it owes will not come in time
  // (`deadline`; `gone`, the session no longer read) or at all (`stalled`, a
  // failed stamp; `stale`, a redraw that read no world state newer than the
  // draw before it, so what was stamped never reached the renderer), `cause`
  // saying why for the last two.
  | {
      readonly kind: "settled" | "deadline" | "gone";
      readonly turn: HostTurn;
      readonly answer: Present;
    }
  | {
      readonly kind: "stalled" | "stale";
      readonly turn: HostTurn;
      readonly answer: Present;
      readonly cause: string;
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

interface Drawing {
  readonly ending: Ending;
  readonly draws: number;
  readonly waited: number;
  // What the first draw owed, the names this request waited for.
  readonly waitedFor: readonly string[];
}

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

// Where a directory sits in its repository: the disk's answer for a session
// on this machine, a fixture's for a faked one.
export type Locate = (dir: string) => Outcome<CheckoutLocation>;

const NO_REPOSITORY: CheckoutLocation = {
  main: "",
  worktree: "",
  subpath: "",
  noRepo: true,
};

// [LAW:effects-at-boundaries] The request's context as both its turns take
// it: the checkout its directory is in, read by the host, so the renderer
// reads no file for it and the two turns read one location.
function located(
  req: CheckedRenderRequest,
  locate: Locate,
): { readonly req: CheckedRenderRequest; readonly error: string | null } {
  const found = locate(req.hookData.workspace.current_dir);
  const location =
    found.kind === "ok"
      ? found.value
      : found.kind === "absent"
        ? NO_REPOSITORY
        : undefined;
  return {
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

export type SelectedAfterContext = (
  session: CheckedRenderRequest["hookData"]["session_id"],
  initial: RendererHost,
  result: HostTurn,
  context: () => Made,
) => Promise<RendererHost>;

export async function answerStatusline(
  host: RendererHost,
  publish: PublishFrame,
  collector: Pick<
    Collector<CheckedRenderRequest>,
    "requested" | "referenceSession" | "moved"
  > &
    Partial<Pick<Collector<CheckedRenderRequest>, "currentDocument">>,
  clock: Pick<Timekeeper, "monotonic" | "now" | "after" | "failed">,
  // The daemon's close, which ends the request's wait.
  closing: AbortSignal,
  locate: Locate,
  arrived: CheckedRenderRequest,
  environment: SessionEnvironment,
  id: RequestId,
  recipient: {
    readonly waitEndsAt: number;
    readonly gone: () => boolean;
  },
  facts: RequestFacts,
  selectedAfterContext?: SelectedAfterContext,
): Promise<StatuslineAnswer> {
  const { req, error: checkoutError } = located(arrived, locate);
  const session = req.hookData.session_id;
  // [LAW:single-enforcer] Each present a turn returned is settled once,
  // whichever path ends the request: a renderer is owed one `effect-done`
  // for each.
  const settledPresents = new WeakSet<Present>();
  const settle = (
    turn: HostTurn,
    present: Present,
    reason: string | null,
  ): void => {
    if (settledPresents.has(present)) return;
    settledPresents.add(present);
    turn.settlePresentation(present, reason);
  };
  // The last frame the request's draws made, whatever became of it, and the
  // turn that made it. A turn refused for the close or the recipient's
  // leaving draws nothing, and one that threw before presenting leaves the
  // frame before it the request's latest word.
  // Typed by its initializer: the draws assign it inside `answered`, which
  // the compiler does not follow into the catch.
  let made = null as {
    readonly present: Present;
    readonly turn: HostTurn;
  } | null;
  // [LAW:no-silent-failure] A failed lookup leaves the location unknown. The
  // request's event says why, and the bar does not offer to initialize Git.
  // [LAW:one-source-of-truth] What the event states of what went wrong is
  // what the request reached: its checkout's lookup, and the last frame its
  // draws made.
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
    // [LAW:single-enforcer] Each of the request's turns is made as its slot
    // comes, and none once the daemon's close has begun: the teardown is
    // closing the views it would open or draw into.
    const unlessClosing = (event: Notification) => (): Made =>
      closing.aborted
        ? failureOf(new DaemonClosing("render"))
        : { kind: "event", event };
    const abandoned = (): boolean => !closing.aborted && recipient.gone();
    const worldState = collector.requested(req, environment);
    // [LAW:no-ambient-temporal-coupling] The request references its session from its
    // context to its answer, wait included, so no sweep retires it between.
    const release = collector.referenceSession(session);
    let configured: HostTurn;
    let drawing: Drawing | null = null;
    // [LAW:types-are-the-program] Every present a turn returned, in its order,
    // is performed or refused: the first statusline frame for this request is
    // the one the turn drew for it, and nothing else may answer it. A turn that
    // threw answers nothing, so its frame is refused too, though it still says
    // what the draw met. A change was the host's to perform as the turn
    // answered.
    const drawnBy = (turn: HostTurn): Present | null => {
      const done = (effect: Present, reason: string): void =>
        settle(turn, effect, reason);
      let drawn: Present | null = null;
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
            else if (drawn !== null)
              done(effect, `a second statusline frame for request ${id}`);
            else {
              drawn = effect;
              if (turn.kind === "threw") done(effect, "its turn threw");
            }
            break;
          case "change":
            break;
        }
      }
      return drawn;
    };
    // [LAW:single-enforcer] The draw is the definition of what a request waits
    // for: each draw says what it still owes (`Present.awaiting`), and the
    // request waits only for that, within its deadline, then draws again. A
    // draw that owes nothing, or whose owing cannot be paid, ends it, with the
    // cause said.
    const drawnUntilEnded = async (): Promise<Drawing> => {
      const draw = unlessClosing({ kind: "request", id, context: req });
      let draws = 0;
      let waited = 0;
      let waitedFor: readonly string[] = [];
      // The world state the draw before read: a redraw that reads no later one
      // after a wait that ended on a stamp was not handed what was stamped.
      let drewSeq = -1;
      for (;;) {
        // [LAW:no-ambient-temporal-coupling] Admit a draw only while the reply
        // has a recipient. A closure or deadline can land while the mailbox is
        // serving something else.
        const turn = await host.answer(() =>
          abandoned() ? DRAW_ABANDONED : draw(),
        );
        draws++;
        const drawn = drawnBy(turn);
        if (drawn !== null) made = { present: drawn, turn };
        const ended = (ending: Ending): Drawing => ({
          ending,
          draws,
          waited,
          waitedFor,
        });
        if (turn.kind === "threw") {
          // A draw refused for the recipient's leaving, or for the close, is
          // those endings: neither is a throw of the renderer's, and a throw
          // while the close is under way is still the renderer's.
          if (turn.failure === DRAW_ABANDONED)
            return ended({ kind: "abandoned", turn });
          return ended(
            turn.failure.kind === "closing"
              ? { kind: "closed", turn }
              : { kind: "threw", turn, failure: turn.failure },
          );
        }
        if (drawn === null) return ended({ kind: "unpresented", turn });
        const answer = drawn;
        // [LAW:single-enforcer] A draw is admitted only while the reply has a
        // recipient (above), and a frame it drew stands as its answer. One the
        // wait ended on is a later moment: a recipient that left during it
        // refuses the frame, so nothing is published for no one.
        const answersAfterWait = (
          ending: Extract<Ending, { readonly answer: Present }>,
        ): Drawing => {
          if (!abandoned()) return ended(ending);
          settle(turn, answer, DRAW_ABANDONED.message);
          return ended({ kind: "abandoned", turn });
        };
        const { awaiting } = answer;
        if (awaiting.kind === "settled")
          return ended({ kind: "settled", turn, answer });
        if (draws === 1) waitedFor = awaiting.names;
        if (awaiting.seq <= drewSeq)
          return ended({
            kind: "stale",
            turn,
            answer,
            cause: `the renderer drew world state ${awaiting.seq} again after a wait for one later than ${drewSeq}`,
          });
        drewSeq = awaiting.seq;
        if (awaiting.kind === "stalled")
          return ended({
            kind: "stalled",
            turn,
            answer,
            cause: awaiting.reason,
          });
        const left = recipient.waitEndsAt - clock.monotonic();
        if (left <= 0) return ended({ kind: "deadline", turn, answer });
        const waitFrom = clock.monotonic();
        const wait = await waitWithin(
          `render wait ${session}`,
          (signal) => collector.moved(session, awaiting.seq, signal),
          left,
          clock,
          closing,
        );
        waited += elapsedMs(clock, waitFrom);
        // [LAW:no-ambient-temporal-coupling] The close has begun, so no draw
        // may follow into the views its teardown is closing: the frame drawn
        // is refused, and the request answers closing. A wait whose own signal
        // ended it as its answer was taken ended the same way.
        const closed = (): Drawing => {
          settle(turn, answer, "the daemon closed");
          return ended({ kind: "closed", turn });
        };
        if (wait.end === "closed") return closed();
        if (wait.end === "deadline")
          return answersAfterWait({ kind: "deadline", turn, answer });
        switch (wait.value.kind) {
          case "aborted":
            if (closing.aborted) return closed();
            return answersAfterWait({ kind: "deadline", turn, answer });
          case "gone":
            return answersAfterWait({ kind: "gone", turn, answer });
          case "moved":
            // A frame replaced is never shown: refused, so the renderer commits
            // nothing of it.
            settle(
              turn,
              answer,
              abandoned()
                ? DRAW_ABANDONED.message
                : "a later draw of this request replaces it",
            );
            if (abandoned()) return ended({ kind: "abandoned", turn });
        }
      }
    };
    try {
      // [LAW:no-ambient-temporal-coupling] The host owns the order: the
      // session's context goes first, with the world state read at the
      // request's keys, and its output's subscriptions reach the collector as
      // the turn answers, so the wait covers every run the view names. The
      // wait is the host's, between the two turns, and holds no place in the
      // mailbox: another input's turn that lands meanwhile, one that evicts
      // the session's view included, moves what the wait covers.
      const context = unlessClosing({
        kind: "context",
        context: req,
        worldState,
      });
      configured = await host.answer(context);
      if (selectedAfterContext && !closing.aborted) {
        const selected = await selectedAfterContext(
          session,
          host,
          configured,
          context,
        );
        if (selected !== host) {
          host = selected;
          // The new owner may already have received its start or newer world
          // events during admission. Pair the request with the current stamp.
          const latest = collector.currentDocument?.(session) ?? worldState;
          configured = await host.answer(
            unlessClosing({
              kind: "context",
              context: req,
              worldState: latest,
            }),
          );
        }
      }
      // [LAW:nothing-unseen] The context turn's record leads: it opens with the
      // session, which the event's readers key on (`render sid=`), and says
      // what the context was, whether or not a request turn runs after it.
      recorded(facts, configured);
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
      // readiness. Its failure ends this request before the collector wait.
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
      // session, including panes. Only the draws and their wait belong to the
      // connection that asked for the reply.
      if (!abandoned()) {
        noteFacts(facts, {
          deadline: `${req.deadline.kind}:${Math.round(recipient.waitEndsAt - clock.monotonic())}ms`,
        });
        drawing = await drawnUntilEnded();
        noteFacts(facts, {
          draws: String(drawing.draws),
          waited: `${drawing.waited}ms`,
          waitedFor: drawing.waitedFor.join(",") || "-",
          ended: drawing.ending.kind,
          cause: "cause" in drawing.ending ? drawing.ending.cause : "-",
        });
      }
    } finally {
      release();
    }
    const delivered = drawing === null ? null : drawing.ending.turn;
    // [LAW:one-source-of-truth] The event's draw facts are the frame's whose
    // trouble it states: the last frame a draw made, else the turn that ended
    // the draws, such as a first draw that threw, with what it reached.
    const framed = made?.turn ?? delivered;
    if (framed !== null) recorded(facts, framed);
    // [LAW:nothing-unseen] Both turns' times in the renderer, their waits in
    // the mailbox and their hops, beside `took`: what the renderer and reaching
    // it cost this request. `drew=` is what the draw's reserve is held to
    // (DRAW_RESERVE_MS), with `encoded=` for its bytes.
    const drawHop = delivered === null ? 0 : delivered.hopMs;
    noteFacts(facts, {
      configured: msOf(configured.turnMs),
      drew: msOf(delivered?.turnMs ?? null),
      mailbox: `${configured.queuedMs + (delivered?.queuedMs ?? 0)}ms`,
      hop:
        configured.hopMs === null || drawHop === null
          ? "-"
          : `${configured.hopMs + drawHop}ms`,
      renderer: host.name,
    });
    const stated = statedSoFar();
    if (drawing === null || drawing.ending.kind === "abandoned")
      return {
        outcome: DRAW_ABANDONED,
        clean: false,
        stated,
        resp: timeoutResponse(id, DRAW_ABANDONED.message),
        seen: "failed",
        settled: NOTHING_TO_SETTLE,
      };
    const { ending } = drawing;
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
    const done = (present: Present, reason: string | null): void =>
      settle(ending.turn, present, reason);
    const presented = ending.answer;
    const encodeFrom = clock.monotonic();
    let resp: Response;
    try {
      // [LAW:one-source-of-truth] The mailbox that presented this frame is
      // the authority on its publisher, independent of later session moves.
      resp = RENDER_ANSWERS[req.encoding](
        publish(presented.frame, { renderer: host.name, session }),
      );
    } catch (e) {
      const failure = failureOf(e);
      done(presented, `encoding its frame threw: ${failure.message}`);
      return failed(host, failure, stated, "its frame could not be encoded: ");
    }
    // [LAW:nothing-unseen] The bytes' share of the draw's reserve, beside
    // `drew=`.
    noteFacts(facts, { encoded: `${elapsedMs(clock, encodeFrom)}ms` });
    return {
      outcome: { kind: "ok" },
      resp,
      seen: presented.frame.motion,
      // [LAW:single-enforcer] Clean is the one ending that owes nothing, with
      // nothing drawn pending: a frame drawn at its deadline, stalled, stale or
      // for a session gone is no plain render.
      clean: ending.kind === "settled" && presented.frame.pending.length === 0,
      stated: { session, checkoutError, trouble: presented.trouble },
      settled: (delivery) =>
        done(
          presented,
          delivery.kind === "taken"
            ? null
            : `the client did not take the answer: ${delivery.lost}`,
        ),
    };
  }
}
