import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { hostOf } from "../../../scripts/lib/host";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { daemonAt } from "../../../scripts/lib/daemon/process";

import { effectsUrl, VERB_SET_STATE } from "../../../src/click/wire";
import { sessionsDir } from "../../../src/daemon/paths";
import { SETTINGS_ANCHOR, SETTINGS_OPEN } from "../../../src/config/door";
import { SESSION_FILES } from "../../../src/daemon/foundations/session-files";
import { PROTOCOL_VERSION } from "../../../src/daemon/foundations/protocol";
import { click, render, drawnLink } from "../../helpers/daemon-e2e";
import { type IsolatedDaemonHandle } from "../../../scripts/lib/daemon/isolated";
import { prepareIsolatedDaemonEnv, spawnDaemonWithEnv, spawnIsolatedDaemon } from "../../helpers/spawn-isolated-daemon";
import { waitForExit } from "../../../scripts/lib/daemon/wire";
import { withBudget } from "../../../scripts/lib/until";
import { sendDaemonRequest } from "../../helpers/daemon-request";

// [LAW:verifiable-goals] Contract: a quiet daemon that receives a `shutdown`
// request MUST exit within a budget of what a quiet close takes, so the
// singleton-mutex invariant (the bound socket FD is released) is observable
// mechanically, not just "eventually". This invariant is what the 452-corpse
// incident violated — daemons logged "shutting down" but held the socket FD 42
// minutes later, so the invariant cannot be "process.exit was reached" — it has
// to be "process is gone". The daemon's own kill bound (exit-backstop.ts) is
// for a close that stalls, and the stop helper holds that case to it.
const SHUTDOWN_BUDGET_MS = 1500;

async function spawnDaemon(): Promise<IsolatedDaemonHandle> {
  return spawnIsolatedDaemon("cc-candybar-shutdown");
}

// [LAW:verifiable-goals] Per-call timeout (not relying on Jest's global) so a
// hung daemon produces a focused failure with the right message, not a 30s
// global-timeout aborting the whole suite. The budget matches the contract:
// the test's outer guarantee is "process exits within SHUTDOWN_BUDGET_MS";
// the response round-trip is part of that envelope, so REPLY_BUDGET_MS uses
// the same number rather than a separate magic number.
const REPLY_BUDGET_MS = SHUTDOWN_BUDGET_MS;

// [LAW:verifiable-goals] The budget is the shared bound (until.ts): a daemon
// still running at its end fails by name, and no wall-clock assertion is added
// on the resolved path, where Date.now()'s granularity would make it flaky.
async function expectExitWithinBudget(child: ChildProcess): Promise<void> {
  const exit = await withBudget(
    (end) =>
      Promise.race([
        waitForExit(child),
        once(end, "abort").then(() => {
          throw new Error(`the daemon did not exit ${(end.reason as Error).message}`);
        }),
      ]),
    SHUTDOWN_BUDGET_MS,
  );
  expect(exit).toEqual({ code: 0, signal: null });
}

describe("daemon shutdown contract", () => {
  // The shutdown path involves spawning Node via tsx and binding a Unix
  // socket; 30s is the project-wide jest default and is plenty even on a
  // cold machine.
  jest.setTimeout(30_000);

  test("daemon exits within budget after a shutdown request", async () => {
    const handle = await spawnDaemon();
    // Send the shutdown request. The daemon writes ok:true and sequences
    // `shutdown(0)` on the response flush completion (see respond() in
    // connection.ts). Receiving the frame at all proves flush-before-exit —
    // a premature exit kills the socket frameless. The contract under
    // test is ALSO the *process exit*, not just the response — the
    // 452-corpse incident produced responses but never produced exits.
    const resp = await sendDaemonRequest(
      handle.sockPath,
      { v: PROTOCOL_VERSION, kind: "shutdown" },
      REPLY_BUDGET_MS,
    );
    expect(resp).toEqual({ ok: true, output: "" });
    await expectExitWithinBudget(handle.child);
  });

  test("a newer client gets VERSION_MISMATCH and the host stays up", async () => {
    const handle = await spawnDaemon();
    // [LAW:one-source-of-truth] Only the install's record and the running
    // bundle's own file move the host to other code. A client ahead of the
    // installed protocol (a worktree's build) must not end the host that
    // every other bar draws from: the next request is answered by the same
    // process.
    const resp = await sendDaemonRequest(
      handle.sockPath,
      { v: PROTOCOL_VERSION + 1, kind: "render" },
      REPLY_BUDGET_MS,
    );
    expect(resp.ok).toBe(false);
    if (!resp.ok) {
      expect(resp.code).toBe("VERSION_MISMATCH");
      expect(resp.daemonV).toBe(PROTOCOL_VERSION);
    }
    const next = await sendDaemonRequest(
      handle.sockPath,
      { v: PROTOCOL_VERSION, kind: "stats" },
      REPLY_BUDGET_MS,
    );
    expect(next.ok).toBe(true);
  });

  // [LAW:verifiable-goals] A signal, the memory backstop and the watchdog all
  // end a daemon through one funnel, and a click's session write waits out the
  // file's debounce. So the close in that funnel is what keeps a click a recycled
  // daemon had not written yet, and only a real process has that funnel. The
  // fixture's flush holds the loop past a second, as a loaded machine does,
  // and the close still finishes it.
  test("SIGTERM flushes a slow pending session write before the daemon exits", async () => {
    const { env, sockPath, stateDir } = prepareIsolatedDaemonEnv(
      "cc-candybar-shutdown",
    );
    const sessionId = "shutdown-write";
    const daemon = await spawnDaemonWithEnv(env, daemonAt(path.resolve(__dirname, "../../fixtures/shutdown-pending.ts")));
    await render(sockPath, sessionId, stateDir);
    await click(
      sockPath,
      drawnLink(sockPath, effectsUrl([
        // No setting: a setting is its config layer's, written at once.
        { verb: VERB_SET_STATE, args: [sessionId, SETTINGS_ANCHOR, SETTINGS_OPEN] },
      ])),
    );
    const sessions = sessionsDir(hostOf(env));
    const file = path.join(sessions, sessionId, SESSION_FILES.state);
    const pending = path.join(path.dirname(sessions), "pending");
    expect(readFileSync(pending, "utf8")).toBe("session-state write");
    expect(existsSync(file)).toBe(false);
    expect(await daemon.stop("SIGTERM")).toEqual({ code: 0, signal: null });
    expect(existsSync(pending)).toBe(false);

    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      [SETTINGS_ANCHOR]: SETTINGS_OPEN,
    });
  });
});
