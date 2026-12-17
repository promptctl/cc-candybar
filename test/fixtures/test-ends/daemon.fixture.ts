import fs from "node:fs";
import path from "node:path";

import { GIT_BOUND } from "../../../src/daemon/cache/git-service";
import { reportingClock } from "../../../src/daemon/task-throws";
import { exits, hangs } from "../../../src/proc/spawner-fake";
import { textOf } from "../../../src/render/frame";
import { renderRequestOf } from "../../../scripts/lib/daemon/requests";
import { scriptedPrograms } from "../../../scripts/lib/draw-fixtures/fake-launcher";
import { startBar, type Bar } from "../../../scripts/lib/drive-bar";
import { configFlag, renderBody } from "../../helpers/daemon-e2e";
import { heldClock } from "../../helpers/held-clock";
import {
  frameOf,
  startDaemon,
  startScriptedBarDaemon,
} from "../../helpers/in-worker-daemon";
import {
  answersWithNoRemote,
  scriptedCheckout,
  type Answers,
} from "../../helpers/scripted-checkout";
import { WORKER_SHELL } from "../../helpers/session-environment";
import { prepareIsolatedDaemonEnv } from "../../helpers/spawn-isolated-daemon";
import { testDir } from "../../helpers/test-end";

// Run by test/integration/test-ends.test.ts, which reads each verdict. No case
// here reads its daemon's log: what a failure says of it is the harness's and
// the test environment's to add.

// [LAW:effects-at-boundaries] A daemon whose time and programs are its cases':
// one held clock under the daemon and under the real launcher, whose spawner
// starts only what a case scripted.
function heldDaemon() {
  const prepared = prepareIsolatedDaemonEnv("ccb-ends");
  const dir = testDir("ccb-ends-");
  const config = path.join(dir, "bar.json5");
  fs.writeFileSync(
    config,
    `{ segments: { branch: { template: 'b:{{ .git.branch }}' } }, root: { h: ['branch'] } }`,
  );
  const clock = heldClock(new Date(), reportingClock);
  const programs = scriptedPrograms(clock);
  const { daemon, stop } = startDaemon(prepared.env, {
    clock,
    launcher: programs.launcher,
  });
  return {
    stop,
    // The frame a session draws from a checkout of its own once the clock has
    // moved `ms` past its first request, which is the one that starts the read.
    async frameAfter(session: string, answers: Answers, ms: number) {
      const repo = scriptedCheckout(
        programs.spawner,
        path.join(dir, session),
        answers,
      );
      const ask = {
        ...renderRequestOf(renderBody(session, repo, {}, configFlag(config))),
        encoding: "frame" as const,
      };
      await frameOf(daemon, ask);
      await clock.settle(ms);
      return frameOf(daemon, ask);
    },
  };
}

describe("a daemon its cases share", () => {
  let held: ReturnType<typeof heldDaemon>;
  beforeAll(() => {
    held = heldDaemon();
  });
  // The worker's env is this daemon's until it stops, and the cases below
  // start daemons in places of their own.
  afterAll(() => held.stop());

  // The status read never answers, so the launcher ends it at the read's
  // bound: the daemon logs the failed read at warn, stores it, and the frame
  // settles with no branch.
  const afterAFailedRead = (session: string) =>
    held.frameAfter(
      session,
      { ...answersWithNoRemote("main"), status: hangs() },
      GIT_BOUND,
    );

  test("a case that fails after its daemon's read failed", async () => {
    const frame = await afterAFailedRead("failed-read");
    expect(frame.pending).toEqual([]);
    expect(textOf(frame)).toContain("b:main");
  });

  test("a case that passes after its daemon's read failed", async () => {
    const frame = await afterAFailedRead("failed-read-passing");
    expect(frame.pending).toEqual([]);
    expect(textOf(frame)).not.toContain("b:main");
  });

  test("a case that fails after an earlier case's read failed, its own daemon work logging nothing at warn", async () => {
    const frame = await held.frameAfter("read", answersWithNoRemote("main"), 0);
    expect(frame.pending).toEqual([]);
    expect(textOf(frame)).toContain("b:elsewhere");
  });
});

// Two daemons of one case over the same state, the second started once the
// first has stopped, as a bar's restart starts one: both write one log. Each
// line is logged as the daemon's own code logs one.
test("a case that fails with two daemons of its own writing one log", async () => {
  const { env } = prepareIsolatedDaemonEnv("ccb-ends");
  const first = startDaemon(env);
  first.daemon.log("info", "the first daemon's note");
  first.daemon.log(
    "error",
    "the first daemon's error\n    at the frame that threw",
  );
  await first.stop();
  const second = startDaemon(env);
  second.daemon.log("info", "the second daemon's note\n    and a line under it");
  second.daemon.log("warn", "the second daemon's warning");
  throw new Error("the case's own failure");
});

// The directory a daemon writes in holds its log. A case that removes it has
// left its own end nothing to read, which is not a daemon that logged nothing.
test("a case that removes its daemon's directory and then fails", async () => {
  const { env } = prepareIsolatedDaemonEnv("ccb-ends");
  const { daemon, log, stop } = startDaemon(env);
  daemon.log("warn", "a warning that goes with the directory");
  await stop();
  fs.rmSync(path.dirname(log), { recursive: true, force: true });
  throw new Error("the case's own failure");
});

// A bar its case starts and stops in its own body, as most cases that draw on
// a bar do. The status read fails at once, so the render settles on a frame
// with no branch, and the daemon has logged that read at warn by the time the
// case stops the bar.
describe("a bar its case stops", () => {
  // Where that bar and its daemon wrote: the directory above the bar's own,
  // which holds its config.
  let root: string | undefined;

  test("a case that stops its bar and then fails", async () => {
    const programs = scriptedPrograms(heldClock(new Date(), reportingClock));
    const cwd = scriptedCheckout(
      programs.spawner,
      testDir("ccb-ends-stopped-"),
      {
        ...answersWithNoRemote("the-branch"),
        status: exits(128, "", "fatal: the status read this case fails\n"),
      },
    );
    const bar = await startBar(
      { width: 120, rows: 40, config: null, cwd, ssh: false, shell: WORKER_SHELL },
      startScriptedBarDaemon(programs),
    );
    root = path.dirname(path.dirname(bar.configPath));
    const frame = await bar.render();
    await bar.stop();
    expect(textOf(frame)).toContain("the-branch");
  });

  test("a later case finds that bar's directories gone", () => {
    expect({ root, there: root !== undefined && fs.existsSync(root) }).toEqual({
      root: expect.stringContaining("ccb-bar-"),
      there: false,
    });
  });
});

// The status read never answers and nothing moves the clock to its bound, so
// every frame the bar is given draws its git values pending, and its render
// asks again for as long as it is let.
describe("a held bar whose value stays pending", () => {
  let bar: Bar;
  // Started here, so a slow start spends the hook's time and none of the
  // case's own timeout, which is all its render has.
  beforeAll(async () => {
    const programs = scriptedPrograms(heldClock(new Date(), reportingClock));
    const cwd = scriptedCheckout(programs.spawner, testDir("ccb-ends-bar-"), {
      ...answersWithNoRemote("main"),
      status: hangs(),
    });
    bar = await startBar(
      { width: 120, rows: 40, config: null, cwd, ssh: false, shell: WORKER_SHELL },
      startScriptedBarDaemon(programs),
    );
  });
  afterAll(() => bar.stop());

  test("a render that never settles fails at its test's end", async () => {
    await bar.render();
  }, 1_000);
});
