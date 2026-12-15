import { reportingClock } from "../../src/daemon/task-throws";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { decodeAnsi } from "@promptctl/rich-js";

import { parseResponse } from "../../src/daemon/foundations/protocol";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { exits, shell } from "../../src/proc/spawner-fake";
import { textOf } from "../../src/render/frame";
import { FEED_PERIODS } from "../../src/renderer/feeds";
import { frameRequest, renderBody } from "../helpers/daemon-e2e";
import {
  fakeLauncher,
  type FakeLauncher,
} from "../../scripts/lib/draw-fixtures/fake-launcher";
import { HOST } from "../../scripts/lib/host";
import { heldClock } from "../helpers/held-clock";
import {
  startDaemon,
  statsOf,
  type InWorkerDaemon,
} from "../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import { eventually, testAnswer, testChanges } from "../helpers/test-end";

const TTL_MS = 5_000;
const COMMAND = "printf sample";
const FIRST = "source-before-ttl";
const SECOND = "source-after-ttl";

// [LAW:behavior-not-structure] A moving pane can deliver many frames while
// missing a source update. Both phases must visibly carry the source's value.
test("a moving pane reads the same source until its host period refreshes it", async () => {
  const isolated = prepareIsolatedDaemonEnv("ccb-reads-only");
  const projectDir = mkdtempSync(path.join(os.tmpdir(), "ccb-reads-only-"));
  // The account's home is the case's, and its Claude directory cannot be
  // listed, so a today scan of the account's own directory (what a request
  // naming no config dir asks for) fails here instead of walking every
  // transcript the machine wrote today. The scan reads the session's.
  const home = path.join(projectDir, "home");
  mkdirSync(home);
  writeFileSync(path.join(home, ".claude"), "");
  const clock = heldClock(new Date(), reportingClock);
  let daemon: InWorkerDaemon | undefined;
  let leave: (() => void) | undefined;
  try {
    const config = path.join(projectDir, "bar.json5");
    writeFileSync(
      config,
      `{
      globals: { renderer: "tmux" },
      variables: {
        sample: { kind: "shell", command: ${JSON.stringify(COMMAND)}, cache: { ttl: "${TTL_MS / 1000}s" } },
      },
      segments: {
        sample: { template: '{{ .sample }} {{ frames 0.05 "phase-a" 0.05 "phase-b" }}' },
        lanes: { template: '{{ .metrics.messageCount }} {{ .session.cost }}' },
      },
      root: { h: ['sample', 'lanes'] },
    }`,
    );

    let launcher: FakeLauncher | undefined;
    const matches = shell(COMMAND);
    const firstLaunch = Promise.withResolvers<void>();
    daemon = startDaemon(isolated.env, {
      clock,
      host: { ...HOST, home },
      launcher: (owner) => {
        launcher = fakeLauncher(clock, owner);
        launcher.spawner.program(
          (bin, args) => {
            const matched = matches(bin, args);
            if (matched) firstLaunch.resolve();
            return matched;
          },
          exits(0, `${FIRST}\n`),
        );
        return launcher.launcher;
      },
    });
    if (launcher === undefined) throw new Error("the daemon built no launcher");
    const { started, spawner } = launcher;
    const reads = () =>
      started().filter(({ bin, args }) => matches(bin, args)).length;

    const session = sessionIdOf("reads-only");
    const request = renderBody(session, projectDir, {}, [
      "cc-candybar",
      "--config-only",
      config,
    ]);
    const firstRead = async () => {
      await testAnswer(firstLaunch.promise, "the first shell read");
      await clock.settle(0);
    };
    const [first] = await Promise.all([
      frameRequest(daemon, request),
      firstRead(),
    ]);
    expect(textOf(first)).toContain(FIRST);

    const updates = testChanges();
    const received: string[] = [];
    let refused: string | undefined;
    leave = daemon.daemon.subscribe(session, {
      lane: "pane",
      owner: null,
      drawing: () => true,
      display: { kind: "over-session" },
      frame: (json, done) => {
        const response = parseResponse(JSON.parse(json));
        if (response.ok && "output" in response) {
          received.push(decodeAnsi(response.output).plain);
        } else {
          refused = json;
        }
        done(refused === undefined);
        updates.notify();
      },
      refused: (response) => {
        refused = JSON.stringify(response);
        updates.notify();
      },
    });
    const live = (condition: () => boolean) => {
      if (refused !== undefined) throw new Error(`pane refused: ${refused}`);
      return condition();
    };
    await clock.settle(0);
    await updates.waitFor(
      () => live(() => received.length > 0),
      "the pane's first frame",
    );

    // Every request declares the today scan for its Claude config dir, which no
    // frame here draws. Its first read is a deferred run on the held clock, so
    // the wait settles the clock with no time moved until that scan has read
    // once. Any other source whose first read lands inside the window fails the
    // comparison below, which names it.
    const served = daemon.daemon;
    await eventually(async () => {
      await clock.settle(0);
      const records = (await statsOf(served)).sources.records;
      const today = records.find(
        ({ scope, name }) => scope === "configDir" && name === "today",
      );
      if (today === undefined)
        throw new Error(
          `no configDir/today record among ${records.map(({ scope, name }) => `${scope}/${name}`).join(", ")}`,
        );
      if ((today.refreshes.first ?? 0) < 1) return false;
      expect(today.failures).toBe(0);
      return true;
    }, "the configDir/today scan's first read (its refreshes: first, period, change)");
    const before = (await statsOf(daemon.daemon)).sources.records;
    spawner.program(matches, exits(0, `${SECOND}\n`));
    await clock.settle(TTL_MS - 1);
    const shows = (text: string) =>
      received.some((frame) => frame.includes(text));
    await updates.waitFor(
      () => live(() => shows("phase-a") && shows("phase-b")),
      "both visible animation phases before the TTL",
    );
    expect(reads()).toBe(1);
    for (const frame of received) expect(frame).toContain(FIRST);

    await clock.settle(1);
    expect(reads()).toBe(2);
    await clock.settle(FEED_PERIODS.still);
    await updates.waitFor(
      () => live(() => shows(SECOND)),
      () =>
        `the refreshed shell value in the pane (last frame: ${received.at(-1)})`,
    );

    const after = (await statsOf(daemon.daemon)).sources.records;
    // `period` is excluded because the clock advances past the TTL inside this
    // window, and a source's period refresh fires on it by design.
    for (const { name, scope, refreshes } of after) {
      const previous = before.find(
        (record) => record.name === name && record.scope === scope,
      );
      const { period: _period, ...other } = refreshes;
      const { period: _previousPeriod, ...prior } = previous?.refreshes ?? {};
      expect({ source: `${scope}/${name}`, other }).toEqual({
        source: `${scope}/${name}`,
        other: prior,
      });
    }
    expect(
      after.find(({ name }) => name === "source.shell")?.refreshes,
    ).toMatchObject({ first: 1, period: 1 });
  } finally {
    leave?.();
    await daemon?.stop();
    rmSync(projectDir, { recursive: true, force: true });
  }
});
