// A request the daemon answers busy is asked again until it is answered or its
// caller's end, never by a budget of the asks' own: the daemon holds a render
// to its client's deadline, so one ask behind a slow boot spends a whole
// reply budget, and the ask after it is the one that is answered.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  renderFrame,
  sendClick,
  type RenderAsk,
} from "../../scripts/lib/daemon/requests";
import type { DaemonEndpoint } from "../../scripts/lib/daemon/wire";
import { until } from "../../scripts/lib/until";
import { testDir } from "../helpers/test-end";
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

const ASK = {
  hookData: { session_id: "ask-again" },
  env: {},
} as unknown as RenderAsk;
const NO_LOG_WAIT = async () => {};

test("a render whose first ask spent its whole budget busy is asked again and answered", async () => {
  const { endpoint, asks } = slowFirstAsk(ANSWERED);
  const frame = await renderFrame(
    endpoint,
    ASK,
    BUDGET_MS,
    (reached, what) => until(reached, what, BUDGET_MS),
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

// A daemon that answers every ask busy, logging each, and whose third ask
// ends the caller.
function alwaysBusy() {
  const ended = new AbortController();
  let asked = 0;
  const log = path.join(testDir("cc-candybar-ask-"), "daemon.log");
  fs.writeFileSync(log, "before the first ask\n");
  const endpoint: DaemonEndpoint = {
    send: async () => {
      fs.appendFileSync(log, `busy for ask ${++asked}\n`);
      if (asked === 3) ended.abort(new Error("the caller ended"));
      return TIMEOUT;
    },
    log,
    now: Date.now,
  };
  return { endpoint, end: ended.signal, asked: () => asked };
}

test("a render answered busy every time is asked until its caller's end, and fails saying what the daemon logged across its asks", async () => {
  const { endpoint, end, asked } = alwaysBusy();
  const failed = await renderFrame(
    endpoint,
    ASK,
    BUDGET_MS,
    NO_LOG_WAIT,
    end,
  ).catch((thrown: Error) => thrown);
  expect(asked()).toBe(3);
  expect(failed).toBeInstanceOf(Error);
  const { message, cause } = failed as Error;
  expect(message).toContain("busy for ask 1\nbusy for ask 2\nbusy for ask 3");
  expect(message).not.toContain("before the first ask");
  expect((cause as Error).message).toBe("the caller ended");
});

test("a click answered busy every time is asked until its caller's end, and fails with the end's reason", async () => {
  const { endpoint, end, asked } = alwaysBusy();
  await expect(
    sendClick(endpoint, "cc-candybar://x", end, BUDGET_MS),
  ).rejects.toThrow("the caller ended");
  expect(asked()).toBe(3);
});
