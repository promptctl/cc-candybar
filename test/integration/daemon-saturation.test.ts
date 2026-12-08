// [LAW:verifiable-goals] A machine too busy to answer the bar in time, as the
// person at the bar and the reader of the daemon's stats and log see it: the
// requests that reach the daemon after their client stopped waiting put a ⚠ on
// the renders that land in time, whose viewer says why, and a slow daemon
// whose clients hang up on requests read in time does not.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  PROTOCOL_VERSION,
  type ReaderRenderRequest,
} from "../../src/daemon/foundations/protocol";
import { lostBecause, TAKEN } from "../../src/daemon/foundations/delivery";
import { SATURATION_LINE } from "../../src/daemon/saturation";
import { render, renderBody } from "../helpers/daemon-e2e";
import { indicatorOf, readDiagnostics } from "../helpers/diagnostics-viewer";
import {
  startDaemon,
  statsOf,
  type InWorkerDaemon,
} from "../helpers/in-worker-daemon";
import { logLines } from "../../scripts/lib/daemon/log";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";

jest.setTimeout(30_000);

const TOO_BUSY = "Too busy to answer the bar in time";

describe("a machine too busy to answer the bar in time", () => {
  let env: NodeJS.ProcessEnv;
  let projectDir: string;
  let daemon: InWorkerDaemon | null = null;

  beforeEach(() => {
    ({ env } = prepareIsolatedDaemonEnv("ccb-saturation"));
    projectDir = mkdtempSync(path.join(os.tmpdir(), "cc-candybar-saturation-"));
    const configDir = path.join(env.XDG_CONFIG_HOME!, "cc-candybar");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(path.join(configDir, "config.json5"), "{}");
  });

  afterEach(async () => {
    await daemon?.stop();
    daemon = null;
    rmSync(projectDir, { recursive: true, force: true });
  });

  // One render request answered straight from the daemon, with the deadline
  // its client states, settled as its client fared.
  async function ask(
    running: InWorkerDaemon,
    sid: string,
    deadline: number,
    hungUp: boolean,
  ): Promise<void> {
    const { settled } = await running.daemon.reply(
      {
        ...renderBody(sid, projectDir),
        v: PROTOCOL_VERSION,
        kind: "render",
        encoding: "frame",
        deadline,
      } as ReaderRenderRequest,
      () => false,
      running.daemon.stats.accept(),
      () => hungUp,
    );
    settled(hungUp ? lostBecause("EPIPE", true) : TAKEN);
  }

  test("late requests put a ⚠ on the bar that lands in time, and the viewer says the machine is too busy", async () => {
    const sid = "saturated";
    const running = startDaemon(env);
    daemon = running;
    // A bar drawn in time before anything was late carries no warning.
    expect(indicatorOf(await render(running, sid, projectDir))).toBeNull();

    for (let i = 0; i < SATURATION_LINE; i++)
      await ask(running, sid, running.now() - 1_000, true);

    const bar = await render(running, sid, projectDir);
    expect(indicatorOf(bar)).toBe("⚠ 1");
    const pages = await readDiagnostics(running, sid, projectDir, bar);
    expect(pages.map((page) => page.text).join("\n")).toContain(TOO_BUSY);

    const { requests } = await statsOf(running.daemon);
    expect(requests.arrivedLate).toBe(SATURATION_LINE);
    expect(requests.hungUpOn).toBe(SATURATION_LINE);

    // The log says it as summaries, never a line a render: the first showing
    // with the counts that tripped it, and after it only what recurred while
    // it was held, with how often (the close shows what recurred).
    await running.stop();
    daemon = null;
    const lines = logLines(env);
    // Each late request's own event says it arrived late.
    expect(
      lines.filter(
        (line) =>
          line.includes(`render sid=${sid} `) &&
          line.includes(" arrivedLate=Y "),
      ),
    ).toHaveLength(SATURATION_LINE);
    const warned = lines.filter(
      (line) => line.includes("[warn]") && line.includes(TOO_BUSY),
    );
    expect(warned[0]).toContain(
      `${SATURATION_LINE} of the last ${SATURATION_LINE + 1} statusline requests`,
    );
    expect(warned.length).toBeLessThan(SATURATION_LINE);
    for (const line of warned.slice(1))
      expect(line).toMatch(/in time( again| \d+ more times): /);
  });

  test("clients hanging up on requests that arrived in time are counted, and raise no warning", async () => {
    const sid = "slow-daemon";
    const running = startDaemon(env);
    daemon = running;
    for (let i = 0; i < SATURATION_LINE * 2; i++)
      await ask(running, sid, running.now() + 10_000, true);

    expect(indicatorOf(await render(running, sid, projectDir))).toBeNull();
    const { requests } = await statsOf(running.daemon);
    expect(requests.arrivedLate).toBe(0);
    expect(requests.hungUpOn).toBe(SATURATION_LINE * 2);
  });
});
