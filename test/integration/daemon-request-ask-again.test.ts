// A request the daemon answers busy is asked again until it is answered or its
// caller's end, never by a budget of the asks' own: the daemon holds a render
// to its client's deadline, so one ask behind a slow boot spends a whole
// reply budget, and the ask after it is the one that is answered.
import os from "node:os";
import path from "node:path";
import {
  renderFrame,
  sendClick,
  type RenderAsk,
} from "../../scripts/lib/daemon/requests";
import type { DaemonEndpoint } from "../../scripts/lib/daemon/wire";
import {
  PROTOCOL_VERSION,
  type Response,
} from "../../src/daemon/foundations/protocol";

const BUDGET_MS = 20;

const TIMEOUT = {
  ok: false,
  error: "request exceeded 200ms",
  code: "TIMEOUT",
  daemonV: PROTOCOL_VERSION,
} as Response;

const ANSWERED = {
  ok: true,
  frame: { depth: "truecolor", rows: [], nextChange: null, motion: "still", pending: [] },
} as unknown as Response;

// A daemon whose first ask spends its whole reply budget and is answered
// TIMEOUT, as one behind a renderer still booting is, and whose next ask is
// answered `then`.
function slowFirstAsk(then: Response) {
  const asks: number[] = [];
  const endpoint: DaemonEndpoint = {
    send: async (_req, budgetMs) => {
      asks.push(budgetMs);
      if (asks.length > 1) return then;
      await new Promise((resolve) => setTimeout(resolve, budgetMs + 10));
      return TIMEOUT;
    },
    log: path.join(os.tmpdir(), `cc-candybar-no-log-${process.pid}`),
    now: Date.now,
  };
  return { endpoint, asks };
}

const ASK = { hookData: { session_id: "ask-again" } } as unknown as RenderAsk;
const NO_LOG_WAIT = async () => {};

test("a render whose first ask spent its whole budget busy is asked again and answered", async () => {
  const { endpoint, asks } = slowFirstAsk(ANSWERED);
  const frame = await renderFrame(
    endpoint,
    ASK,
    BUDGET_MS,
    NO_LOG_WAIT,
    new AbortController().signal,
  );
  expect(frame.pending).toEqual([]);
  expect(asks).toEqual([BUDGET_MS, BUDGET_MS]);
});

test("a click whose first ask spent its whole budget busy is asked again and answered", async () => {
  const { endpoint, asks } = slowFirstAsk({ ok: true } as Response);
  const answer = await sendClick(
    endpoint,
    "cc-candybar://x",
    new AbortController().signal,
    BUDGET_MS,
  );
  expect(answer.ok).toBe(true);
  expect(asks).toHaveLength(2);
});

// A daemon that answers every ask busy, and whose third ask ends the caller.
function alwaysBusy() {
  const ended = new AbortController();
  let asked = 0;
  const endpoint: DaemonEndpoint = {
    send: async () => {
      if (++asked === 3) ended.abort(new Error("the caller ended"));
      return TIMEOUT;
    },
    log: path.join(os.tmpdir(), `cc-candybar-no-log-${process.pid}`),
    now: Date.now,
  };
  return { endpoint, end: ended.signal, asked: () => asked };
}

test("a render answered busy every time is asked until its caller's end, and fails with the end's reason", async () => {
  const { endpoint, end, asked } = alwaysBusy();
  await expect(
    renderFrame(endpoint, ASK, BUDGET_MS, NO_LOG_WAIT, end),
  ).rejects.toThrow("the caller ended");
  expect(asked()).toBe(3);
});

test("a click answered busy every time is asked until its caller's end, and fails with the end's reason", async () => {
  const { endpoint, end, asked } = alwaysBusy();
  await expect(
    sendClick(endpoint, "cc-candybar://x", end, BUDGET_MS),
  ).rejects.toThrow("the caller ended");
  expect(asked()).toBe(3);
});
