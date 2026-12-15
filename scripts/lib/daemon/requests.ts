// [LAW:one-source-of-truth] A real daemon asked over its wire as its clients
// ask it: a render, retried under the documented transient contract, and a
// click as the URL handler sends it. The tests (test/helpers/daemon-e2e.ts)
// and the dev tools (`pnpm bar`) send through these, so the contract is
// spelled once.

import { REQUEST_TIMEOUT_MS } from "../../../src/daemon/foundations/request-deadline";
import { fieldsOf } from "../../../src/utils/logfmt";
import {
  interpretException,
  interpretResponse,
} from "../../../src/daemon/client-transport";
import {
  PROTOCOL_VERSION,
  type ClickRequest,
  type ReaderRenderRequest,
  type Response,
  type SessionRenderRequest,
} from "../../../src/daemon/foundations/protocol";
import {
  keyedEnvironment,
  type Environment,
} from "../../../src/daemon/foundations/session-env";
import { logLines } from "../../../src/daemon/log";
import { parseFrame, type Frame } from "../../../src/render/frame";
import type { RenderEncoding } from "../../../src/render/encodings";
import { holdsWithin, withBudget, type Condition, type What } from "../until";
import { setTimeout as sleep } from "node:timers/promises";

import { answeredRenders, drewPending, renderEventsOf } from "./log";
import {
  endpointOf,
  REPLY_BUDGET_MS,
  sendDaemonRequest,
  type DaemonTarget,
} from "./wire";

export type WaitForLog = (reached: Condition, what: What) => Promise<void>;

// [LAW:types-are-the-program] A render request as a client sends one, less
// its version. A full render states the environment its session was started
// in, as a real client's does: the daemon runs the session's sources and
// programs in it and derives its hints from it. Its key is the environment's
// digest, made as it is sent, so a case that states its own environment
// cannot send another's key. A short-lived relay's names one the host
// already heard, by its key. Its deadline is the reply budget's unless the
// case states its own. Its encoding is the sender's below: each says how it
// reads the answer.
export type RenderAsk = Omit<
  ReaderRenderRequest,
  "v" | "kind" | "env" | "envKey" | "encoding"
> & {
  readonly kind?: "render";
  readonly env: Environment;
};
export type SessionRenderAsk = Omit<SessionRenderRequest, "v" | "encoding">;

// [LAW:no-ambient-temporal-coupling] `TIMEOUT` (request-deadline.ts's REQUEST_TIMEOUT_MS
// — a real 200ms per-request guard protecting the daemon from one slow request
// blocking every other connection) is classified `busy` by the real client
// (client-transport.ts's interpretResponse): the daemon is up, just slow for
// this one request, and the documented recovery is retry, not fail. A cold
// first render for a brand-new (projectDir, cwd) — first git subprocess spawn,
// first config parse + template compile — can genuinely exceed 200ms on a
// loaded CI runner even though it's fast on a warm local machine. A real client
// shows a blank line and lets the next natural render tick retry; a test has no
// "next tick" to lean on, so it asks again inline until it is answered or its
// caller's end: a test's end, or the bound a hand-run tool sets itself. Any
// budget of the asks' own is a guess at how long the machine takes: the daemon
// holds a render to its client's deadline, so one ask behind a renderer that
// took seconds to boot on a loaded runner spent a whole budget counted from
// the first ask, and left none for the ask that would have been answered.

// [LAW:no-ambient-temporal-coupling] The same contract for an answer drawn at
// its deadline: a request is answered by its client's deadline, and a source
// still reading then draws as pending (src/daemon/foundations/request-deadline.ts) — a
// new repo's first git reads, a config's first compile. A real client shows
// those cells and the next tick shows them answered; a test asks again
// inline, bounded. The answer's frame says whether it drew a value pending,
// and one that did wrote its event. A case that means to see the pending
// answer sends a request of its own (sendDaemonRequest).
//
// The daemon answers at once, so a bound of asks would spend itself before a
// slow value (git, the PR lookup) lands. The bound is a time budget, read on
// the endpoint's clock, the one sendRender's deadline reads, and the asks are
// spaced by a short interval rather than run back to back.
const PENDING_BUDGET_MS = 10_000;
const PENDING_ASK_INTERVAL_MS = 200;

// [LAW:single-enforcer] The one rule for when an answer is asked again: one the
// real client calls busy (interpretResponse). The caller's end bounds the asks.
const askAgain = (kind: "render" | "click", resp: Response): boolean =>
  interpretResponse(kind, resp, () => resp).kind === "busy";

// [LAW:types-are-the-program] A render's ask either got the daemon's answer
// or reached the client's own deadline first, which the real client calls busy
// (interpretException): a listener holds the socket and has not answered yet.
// A starved runner reaches that deadline with the daemon still working. A
// render is safe to ask again, so a lapse is a TIMEOUT the client told itself;
// a click is not, since the daemon answers a click it has read with its own
// outcome however long its turn takes, so a click's lapse is thrown.
type RenderAsked =
  | { readonly kind: "answered"; readonly resp: Response }
  | { readonly kind: "lapsed" };

async function askRender(
  send: () => Promise<Response>,
  end: AbortSignal,
): Promise<RenderAsked> {
  try {
    return { kind: "answered", resp: await send() };
  } catch (thrown) {
    if (end.aborted || interpretException(thrown).kind !== "busy") throw thrown;
    return { kind: "lapsed" };
  }
}

// A session's render events whose reply its client read, in log order
// (scripts/lib/daemon/log.ts).
export function answeredEvents(log: string, sessionId: string): string[] {
  return answeredRenders(logLines(log), sessionId);
}

// [LAW:one-source-of-truth] The one spelling of a render request as a case
// sends it, asked once in `encoding`. The deadline it states is the one it
// waits to: like a real client, it says when it will hang up, so the
// daemon's wait for its refreshes ends by that or by its own backstop
// (src/daemon/foundations/request-deadline.ts). A case's own deadline wins.
export const sendRender = (
  target: DaemonTarget,
  request: RenderAsk | SessionRenderAsk,
  encoding: RenderEncoding,
  replyBudgetMs = REPLY_BUDGET_MS,
  end?: AbortSignal,
): Promise<Response> =>
  sendDaemonRequest(
    target,
    {
      deadline: endpointOf(target).now() + replyBudgetMs,
      ...(request.kind === "render-session"
        ? { v: PROTOCOL_VERSION, ...request }
        : renderRequestOf(request)),
      encoding,
    },
    replyBudgetMs,
    end,
  );

// [LAW:one-source-of-truth] A full render as the wire carries it: the ask,
// the version, and the key its environment is named by.
export const renderRequestOf = (request: RenderAsk): ReaderRenderRequest => ({
  v: PROTOCOL_VERSION,
  ...request,
  kind: "render",
  ...keyedEnvironment(request.env),
});

// The Frame of a render, as a reader of one render's answer asks for it:
// retried on TIMEOUT until its caller's end, and on an answer that drew a
// source pending within the budget above.
// [LAW:nothing-unseen] Every way it fails says what the daemon logged across
// its asks, the caller's end included: a render stopped while the daemon was
// still busy is the one whose log says where the time went.
export async function renderFrame(
  target: DaemonTarget,
  request: RenderAsk | SessionRenderAsk,
  replyBudgetMs: number,
  waitForLog: WaitForLog,
  end: AbortSignal,
): Promise<Frame> {
  const { log } = endpointOf(target);
  const asked = logLines(log).length;
  try {
    return await askForFrame(
      target,
      request,
      replyBudgetMs,
      waitForLog,
      end,
      asked,
    );
  } catch (thrown) {
    if (!end.aborted) throw thrown;
    throw new Error(
      `stopped by its caller's end; what the daemon logged across its asks:\n${logLines(log).slice(asked).join("\n")}`,
      { cause: thrown },
    );
  }
}

// [LAW:no-ambient-temporal-coupling] Its asks of a session are one at a time,
// so the session's first event past an ask's count that drew pending is that
// ask's: an earlier ask that drew pending was asked again, and an earlier one
// that did not drew nothing pending.
async function askForFrame(
  target: DaemonTarget,
  request: RenderAsk | SessionRenderAsk,
  replyBudgetMs: number,
  waitForLog: WaitForLog,
  end: AbortSignal,
  asked: number,
): Promise<Frame> {
  const { log, now } = endpointOf(target);
  const sessionId = request.hookData.session_id;
  const startedAt = now();
  for (let attempt = 1; ; attempt++) {
    end.throwIfAborted();
    const before = answeredEvents(log, sessionId).length;
    const linesBefore = logLines(log).length;
    const answer = await askRender(
      () => sendRender(target, request, "frame", replyBudgetMs, end),
      end,
    );
    end.throwIfAborted();
    // A timeout, the daemon's or the client's own, ends the client's wait
    // while its render can still be in the mailbox. Wait for this attempt's
    // settlement before asking again: the daemon's event for the request it
    // answered, or after a lapse, any render event of the session since the
    // ask. A backstop can also fire before a complete request was read. If
    // there is no render event, ask again after a bounded backoff.
    const settle = (req: string | null) =>
      withBudget(
        (tick) =>
          holdsWithin(
            () =>
              renderEventsOf(logLines(log).slice(linesBefore), sessionId).some(
                (line) => req === null || fieldsOf(line).get("req") === req,
              ),
            AbortSignal.any([end, tick]),
          ),
        Math.min(replyBudgetMs, REQUEST_TIMEOUT_MS * 2 ** (attempt - 1)),
      );
    if (answer.kind === "lapsed") {
      await settle(null);
      continue;
    }
    const { resp } = answer;
    if (!resp.ok) {
      if (askAgain("render", resp)) {
        if (resp.code === "TIMEOUT") await settle(String(resp.request));
        continue;
      }
      // [LAW:nothing-unseen] What the daemon logged across every attempt,
      // so a runner that failed says where its turns' time went.
      throw new Error(
        `render failed: ${resp.error} (${resp.code})\n${logLines(log).slice(asked).join("\n")}`,
      );
    }
    if (!("frame" in resp))
      throw new Error(
        `render response carried no frame: ${JSON.stringify(resp)}`,
      );
    const frame = parseFrame(resp.frame);
    // [LAW:one-source-of-truth] The frame says what it drew pending, and one
    // that drew nothing pending is the answer; whether it wrote an event is
    // the daemon's to judge (src/daemon/stated-troubles.ts).
    if (frame.pending.length === 0) return frame;
    // A frame that drew a value pending was no plain render, so its event is
    // written, once its reply's fate is known.
    await waitForLog(
      () => answeredEvents(log, sessionId).slice(before).some(drewPending),
      `the render event of ${sessionId}'s answer, which drew ${frame.pending.join(",")} pending`,
    );
    // [LAW:no-silent-failure] A value still pending at the budget's end fails
    // the ask, naming what it drew and the event that drew it; no caller gets a
    // pending frame as an answer.
    if (now() - startedAt >= PENDING_BUDGET_MS) {
      const drew = answeredEvents(log, sessionId)
        .slice(before)
        .filter(drewPending)
        .at(-1);
      throw new Error(
        `${sessionId} still drew ${frame.pending.join(",")} pending after asking for ${now() - startedAt}ms; the render event that drew them: ${drew}`,
      );
    }
    // [LAW:no-ambient-temporal-coupling] exception: no log line lands every source (an owner logs a refresh only for its unit-of-work triggers), so a fresh ask is the only observation that a pending value landed. The asks are spaced and bounded, and a value still pending at the bound fails loudly.
    await sleep(PENDING_ASK_INTERVAL_MS, undefined, { signal: end });
  }
}

// A click as `cc-candybar url-handle` sends it: the link as it was clicked.
export function clickBody(url: string) {
  return {
    v: PROTOCOL_VERSION,
    kind: "click",
    url,
  } as const satisfies ClickRequest;
}

// A click sent as the URL handler app sends it, and sent again while the
// daemon answers TIMEOUT, until it answers otherwise or the caller's end. Each
// ask gets the whole reply budget. The daemon's answer is returned as it came,
// refusal included.
//
// [LAW:one-source-of-truth] A TIMEOUT to a click is safe to send again
// (request-deadline.ts), so a click is asked again as a render is, and what
// became of it is the daemon's answer, never a second reading off its log.
export async function sendClick(
  target: DaemonTarget,
  url: string,
  end: AbortSignal,
  replyBudgetMs = REPLY_BUDGET_MS,
): Promise<Response> {
  for (;;) {
    end.throwIfAborted();
    const resp = await sendDaemonRequest(
      target,
      clickBody(url),
      replyBudgetMs,
      end,
    );
    if (!askAgain("click", resp)) return resp;
  }
}

// What the daemon said of the click, in full.
export const saidOf = (resp: Response): string =>
  resp.ok ? "ok" : `${resp.error} (${resp.code})`;
