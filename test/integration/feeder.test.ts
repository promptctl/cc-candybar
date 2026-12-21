// [LAW:verifiable-goals] A feeder candybar ships is started for an agent's
// process from what the agent's definition says alone, and while it runs it
// is the one feeder delivering, it delivers only while a session is live or
// an agent it was started for runs, and it ends itself otherwise.

import fs from "node:fs";
import path from "node:path";

import { PROCESS_MAIN } from "../helpers/process-main";
import { heldClock } from "../helpers/held-clock";
import { testDir } from "../helpers/test-end";
import {
  fakeLauncher,
  turns,
} from "../../scripts/lib/draw-fixtures/fake-launcher";
import { exits, program } from "../../src/proc/spawner-fake";
import { fakeProbe } from "../../src/proc/process-probe-fake";
import { externalFeederDefinition } from "../../src/agents/muse";
import { CLAUDE_CODE_AGENT } from "../../src/agents/claude-code";
import { LAUNCH_ID_VARIABLE } from "../../src/agents/launch-hint";
import { ATTACHED_PID_VARIABLE } from "../../src/attach-launcher";
import { hostBundlePath } from "../../src/daemon/paths";
import { PROTOCOL_VERSION } from "../../src/daemon/foundations/protocol";
import { writeLease } from "../../src/daemon/socket-lease";
import { feederPlace } from "../../src/feeder/place";
import { startFeeder } from "../../src/feeder/start";
import { holdFeeder, type FeederPass } from "../../src/feeder/hold";

const AGENT_PID = 4242;

// A machine under `root` with candybar installed from `root/bundle.mjs`.
function machine(root: string, env: Record<string, string> = {}) {
  const host = {
    env: { XDG_STATE_HOME: path.join(root, "state"), ...env },
    home: root,
    tmp: root,
  };
  const bundle = path.join(root, "bundle.mjs");
  fs.writeFileSync(bundle, "");
  fs.mkdirSync(path.dirname(hostBundlePath(host)), { recursive: true });
  fs.writeFileSync(hostBundlePath(host), bundle);
  const clock = heldClock(new Date(0));
  const fake = fakeLauncher(clock, {
    ...PROCESS_MAIN,
    inherited: {
      PATH: "/bin",
      [LAUNCH_ID_VARIABLE]: "the-launch-that-started-it",
      [ATTACHED_PID_VARIABLE]: "31337",
    },
    signal: new AbortController().signal,
  });
  fake.spawner.program(program(process.execPath), exits(0));
  const probe = fakeProbe();
  return { host, bundle, clock, fake, probe };
}

describe("starting a feeder", () => {
  // [LAW:locality-or-seam] Nothing here names Muse: an agent is fed because
  // its definition names the feeder candybar ships for it.
  test("starts the feeder an agent's definition names, from the installed bundle, carrying no session's variables", () => {
    const root = testDir("ccb-feeder-start-");
    const m = machine(root, { CC_CANDYBAR_CONFIG: "bar.json5" });
    const agent = externalFeederDefinition(
      "pebble",
      "Pebble",
      null,
      "pebble-feed",
    );
    const started = startFeeder(
      { host: m.host, launcher: m.fake.launcher, cwd: "/home/me/project" },
      agent,
      AGENT_PID,
    );
    expect(started).toEqual({ kind: "started" });
    const [spawn] = m.fake.started();
    expect(spawn).toMatchObject({
      bin: process.execPath,
      args: [m.bundle, "pebble-feed"],
    });
    expect(spawn!.options).toMatchObject({ cwd: root, detached: true });
    expect(spawn!.options.env).toMatchObject({
      CC_CANDYBAR_CONFIG: "/home/me/project/bar.json5",
    });
    expect(spawn!.options.env).not.toHaveProperty(LAUNCH_ID_VARIABLE);
    expect(spawn!.options.env).not.toHaveProperty(ATTACHED_PID_VARIABLE);
    // The process it was started for is recorded before it starts.
    expect(fs.readdirSync(feederPlace(m.host, "pebble-feed").requests)).toEqual(
      [String(AGENT_PID)],
    );
  });

  test("starts nothing for an agent with no feeder candybar ships", () => {
    const root = testDir("ccb-feeder-start-");
    const m = machine(root);
    const world = { host: m.host, launcher: m.fake.launcher, cwd: root };
    expect(startFeeder(world, CLAUDE_CODE_AGENT, AGENT_PID)).toEqual({
      kind: "none",
    });
    expect(
      startFeeder(world, externalFeederDefinition("self-named"), AGENT_PID),
    ).toEqual({ kind: "none" });
    expect(m.fake.started()).toEqual([]);
  });

  test("refuses with the install's reason when no bundle is installed", () => {
    const root = testDir("ccb-feeder-start-");
    const m = machine(root);
    fs.rmSync(hostBundlePath(m.host));
    const agent = externalFeederDefinition(
      "pebble",
      "Pebble",
      null,
      "pebble-feed",
    );
    expect(
      startFeeder(
        { host: m.host, launcher: m.fake.launcher, cwd: root },
        agent,
        AGENT_PID,
      ),
    ).toEqual({
      kind: "refused",
      reason: "no host bundle is recorded: run `cc-candybar install`",
    });
    expect(m.fake.started()).toEqual([]);
  });
});

describe("holding a feeder", () => {
  // A hold over `pass`, and why it ended once it has.
  function holding(root: string, pass: FeederPass) {
    const m = machine(root);
    const place = feederPlace(m.host, "pebble-feed");
    const logged: string[] = [];
    let ended: string | undefined;
    void holdFeeder({
      world: {
        host: m.host,
        launcher: m.fake.launcher,
        probe: m.probe,
        clock: m.clock,
      },
      place,
      bundle: m.bundle,
      startTime: "mine",
      pass,
      log: (level, message) => void logged.push(`${level} ${message}`),
    }).then((why) => (ended = why));
    const request = (pid: number) => {
      fs.mkdirSync(place.requests, { recursive: true });
      fs.writeFileSync(path.join(place.requests, String(pid)), "");
    };
    return { ...m, place, logged, request, ended: () => ended };
  }

  test("ends once no session is live and no agent it was started for runs", async () => {
    const h = holding(testDir("ccb-feeder-hold-"), async () => 0);
    await turns();
    expect(h.ended()).toBe(
      "no session is live and no agent it was started for runs",
    );
  });

  // An agent waiting before its session has a log (Muse at its trust
  // prompt) is what it was started for, so it waits for that agent.
  test("runs while an agent it was started for runs, and forgets that agent once it ends", async () => {
    const root = testDir("ccb-feeder-hold-");
    let passes = 0;
    const h = holding(root, async () => {
      passes += 1;
      return 0;
    });
    h.probe.start(AGENT_PID, null);
    h.request(AGENT_PID);
    await h.clock.settle(3_000);
    expect(h.ended()).toBeUndefined();
    expect(passes).toBeGreaterThan(1);
    h.probe.end(AGENT_PID);
    await h.clock.settle(1_000);
    await turns();
    expect(h.ended()).toBe(
      "no session is live and no agent it was started for runs",
    );
    expect(fs.readdirSync(h.place.requests)).toEqual([]);
  });

  // [LAW:single-enforcer] The newest feeder holds the lease, and the one it
  // replaced makes no pass after it sees that.
  test("ends without another pass once its lease names a newer feeder", async () => {
    const root = testDir("ccb-feeder-hold-");
    let passes = 0;
    const h = holding(root, async () => {
      passes += 1;
      return 1;
    });
    await turns();
    expect(passes).toBe(1);
    writeLease(h.place.lease, {
      pid: 777,
      startTime: "newer",
      version: PROTOCOL_VERSION,
      binPath: h.bundle,
    });
    await h.clock.settle(1_000);
    await turns();
    expect(h.ended()).toBe("its lease names the feeder 777");
    expect(passes).toBe(1);
  });

  // [LAW:no-silent-failure] A detached feeder's stderr reaches no one.
  test("ends with what a pass threw", async () => {
    const h = holding(testDir("ccb-feeder-hold-"), async () => {
      throw new Error("the log walk broke");
    });
    await turns();
    expect(h.ended()).toMatch(/^a pass threw: Error: the log walk broke/);
  });
});
