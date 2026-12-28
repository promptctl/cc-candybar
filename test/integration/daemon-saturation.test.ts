// [LAW:verifiable-goals] Statusline requests read too late to answer the bar,
// as the person at the bar and the reader of the daemon's stats and log see
// it: requests that reach the daemon after their client stopped waiting put a
// ⚠ on the renders that land in time, whose viewer says why, and a slow render
// whose clients hang up on requests read in time does not.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  ENVIRONMENT_NEEDED,
  PROTOCOL_VERSION,
  SESSION_RENDER_KIND,
  type ReaderRenderRequest,
  type SessionRenderRequest,
} from "../../src/daemon/foundations/protocol";
import { hungUpBefore, TAKEN } from "../../src/daemon/foundations/delivery";
import {
  SATURATION_THRESHOLD,
  SATURATION_WINDOW,
} from "../../src/daemon/saturation";
import { render, renderBody } from "../helpers/daemon-e2e";
import { renderRequestOf } from "../../scripts/lib/daemon/requests";
import { indicatorOf, readDiagnostics } from "../helpers/diagnostics-viewer";
import {
  startDaemon,
  statsOf,
  type InWorkerDaemon,
} from "../helpers/in-worker-daemon";
import { logLines } from "../../scripts/lib/daemon/log";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";

jest.setTimeout(30_000);

const READ_TOO_LATE = "Statusline requests read too late";

describe("statusline requests read too late to answer the bar", () => {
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
        ...renderRequestOf(renderBody(sid, projectDir)),
        encoding: "frame",
        deadline,
      },
      () => false,
      running.daemon.stats.accept(),
      () => hungUp,
    );
    settled(hungUp ? hungUpBefore("EPIPE") : TAKEN);
  }

  test("late requests put a ⚠ on the bar that lands in time, and the viewer says they were read too late", async () => {
    const sid = "saturated";
    const running = startDaemon(env);
    daemon = running;
    // A bar drawn in time before anything was late carries no warning.
    expect(indicatorOf(await render(running, sid, projectDir))).toBeNull();

    // Fill the judged window with known requests. The first draw can retry,
    // so its attempts must have left the window when the warning trips.
    for (let i = 0; i < SATURATION_WINDOW - SATURATION_THRESHOLD; i++)
      await ask(running, sid, running.now() + 10_000, false);
    for (let i = 0; i < SATURATION_THRESHOLD; i++)
      await ask(running, sid, running.now() - 1_000, true);

    const bar = await render(running, sid, projectDir);
    expect(indicatorOf(bar)).toBe("⚠ 1");
    const pages = await readDiagnostics(running, sid, projectDir, bar);
    expect(pages.map((page) => page.text).join("\n")).toContain(READ_TOO_LATE);

    const { requests } = await statsOf(running.daemon);
    expect(requests.arrivedLate).toBe(SATURATION_THRESHOLD);
    expect(requests.hungUpOn).toBe(SATURATION_THRESHOLD);

    // The log says it as summaries, never a line a render: the first showing
    // with the counts that tripped it, and after it only what recurred while
    // it was held, with how often (the close shows what recurred).
    await running.stop();
    daemon = null;
    const lines = logLines(env);
    // Each late request's own event says it was read late.
    expect(
      lines.filter(
        (line) =>
          line.includes(`render sid=${sid} `) && line.includes(" late=late "),
      ),
    ).toHaveLength(SATURATION_THRESHOLD);
    const warned = lines.filter(
      (line) => line.includes("[warn]") && line.includes(READ_TOO_LATE),
    );
    expect(warned[0]).toContain(
      `${SATURATION_THRESHOLD} of the last ${SATURATION_WINDOW} reached the daemon`,
    );
    expect(warned.length).toBeLessThan(SATURATION_THRESHOLD);
    for (const line of warned.slice(1))
      expect(line).toMatch(/read too late( again| \d+ more times): /);
  });

  test("clients hanging up on requests that arrived in time are counted, and raise no warning", async () => {
    const sid = "slow-daemon";
    const running = startDaemon(env);
    daemon = running;
    for (let i = 0; i < SATURATION_THRESHOLD * 2; i++)
      await ask(running, sid, running.now() + 10_000, true);

    expect(indicatorOf(await render(running, sid, projectDir))).toBeNull();
    const { requests } = await statsOf(running.daemon);
    expect(requests.arrivedLate).toBe(0);
    expect(requests.hungUpOn).toBe(SATURATION_THRESHOLD * 2);
  });

  // After a restart every session's first tick asks for its environment, and
  // on a busy machine those requests come late too.
  test("a request answered by asking for its environment is judged against its client's wait", async () => {
    const running = startDaemon(env);
    daemon = running;
    const { cwd, hookData, args } = renderBody("unknown-env", projectDir);
    const { resp, settled } = await running.daemon.reply(
      {
        v: PROTOCOL_VERSION,
        kind: SESSION_RENDER_KIND,
        hookData,
        args,
        cwd,
        encoding: "frame",
        deadline: running.now() - 1_000,
        envKey: "a".repeat(64),
      } as SessionRenderRequest,
      () => false,
      running.daemon.stats.accept(),
      () => false,
    );
    expect(resp).toEqual({ ok: true, need: ENVIRONMENT_NEEDED });
    settled(hungUpBefore("EPIPE"));
    const { requests } = await statsOf(running.daemon);
    expect(requests.arrivedLate).toBe(1);
    expect(requests.hungUpOn).toBe(1);
  });

  test("a refused request is judged by the deadline it stated", async () => {
    const running = startDaemon(env);
    daemon = running;
    const { resp, settled } = await running.daemon.reply(
      {
        ...renderRequestOf(renderBody("refused", projectDir)),
        encoding: "frame",
        args: [42],
        deadline: running.now() - 1_000,
      } as unknown as ReaderRenderRequest,
      () => false,
      running.daemon.stats.accept(),
      () => false,
    );
    expect(resp).toMatchObject({ ok: false });
    settled(TAKEN);
    const { requests } = await statsOf(running.daemon);
    expect(requests.arrivedLate).toBe(1);
  });
});
