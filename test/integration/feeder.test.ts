// [LAW:verifiable-goals] A feeder candybar ships is started for an agent's
// process from what the agent's definition says alone, with that process's
// own facts; while it runs it is the one feeder delivering, it delivers only
// while a process it was started for runs, and it ends itself otherwise.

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
import {
  externalFeederDefinition,
  MUSE_AGENT_DEF,
} from "../../src/agents/muse";
import { CLAUDE_CODE_AGENT } from "../../src/agents/claude-code";
import { LAUNCH_ID_VARIABLE } from "../../src/agents/launch-hint";
import { ATTACHED_PID_VARIABLE } from "../../src/attach-launcher";
import { feederPaths, hostBundlePath } from "../../src/daemon/paths";
import { PROTOCOL_VERSION } from "../../src/daemon/foundations/protocol";
import { writeLease } from "../../src/daemon/socket-lease";
import { feedAgent, runFeed, startFeeder } from "../../src/feeder/start";
import {
  makeFeederDirs,
  readStarts,
  recordStart,
} from "../../src/feeder/starts";
import { holdFeeder, type FeederEnd } from "../../src/feeder/hold";
import type {
  FeederPass,
  FeederStart,
  ShippedFeeder,
} from "../../src/feeder/types";

const AGENT_PID = 4242;

// A feeder no agent ships: a start reads nothing of whose it is.
const PEBBLE: ShippedFeeder = {
  command: "pebble-feed",
  dataDir: () => "/unused",
  pass: () => async () => {},
};

// A machine under `root` with candybar installed from `root/bundle.mjs`,
// whose daemon's socket is `root/run/socket`.
function machine(root: string, env: Record<string, string> = {}) {
  const host = {
    env: {
      CC_CANDYBAR_SOCKET: path.join(root, "run", "socket"),
      XDG_STATE_HOME: path.join(root, "state"),
      ...env,
    },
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
      CC_CANDYBAR_CONFIG: "/a/config/of/one/session.json5",
    },
    signal: new AbortController().signal,
  });
  fake.spawner.program(program(process.execPath), exits(0));
  const probe = fakeProbe();
  const world = { host, launcher: fake.launcher, probe, clock };
  return { host, bundle, clock, fake, probe, world };
}

describe("starting a feeder", () => {
  test("records the process's own facts, then starts the feeder from the installed bundle, carrying no session's variables", async () => {
    const root = testDir("ccb-feeder-start-");
    const m = machine(root, { CC_CANDYBAR_CONFIG: "bar.json5" });
    m.probe.start(AGENT_PID, "agent-born");
    const started = await startFeeder(
      { ...m.world, cwd: "/home/me/project" },
      PEBBLE,
      AGENT_PID,
      "/data/pebble",
    );
    expect(started).toEqual({ kind: "started" });
    expect(readStarts(feederPaths(m.host, "pebble-feed"))).toEqual({
      starts: [
        {
          pid: AGENT_PID,
          startTime: "agent-born",
          dataDir: "/data/pebble",
          config: "/home/me/project/bar.json5",
        },
      ],
      unreadable: [],
    });
    const [spawn] = m.fake.started();
    expect(spawn).toMatchObject({
      bin: process.execPath,
      args: [m.bundle, "pebble-feed"],
    });
    expect(spawn!.options).toMatchObject({ cwd: root, detached: true });
    for (const name of [
      LAUNCH_ID_VARIABLE,
      ATTACHED_PID_VARIABLE,
      "CC_CANDYBAR_CONFIG",
    ])
      expect(spawn!.options.env).not.toHaveProperty(name);
  });

  // A launch records the person's own facts before the hook that process
  // runs later, which sees only what an environment of the agent's choosing
  // holds; a process that reuses the pid is another process.
  test("keeps the first start's facts for a process, and replaces those of an earlier process with its pid", async () => {
    const root = testDir("ccb-feeder-start-");
    const m = machine(root);
    m.probe.start(AGENT_PID, "agent-born");
    const start = (dataDir: string) =>
      startFeeder({ ...m.world, cwd: root }, PEBBLE, AGENT_PID, dataDir);
    const recorded = () =>
      readStarts(feederPaths(m.host, "pebble-feed")).starts.map(
        (s) => s.dataDir,
      );
    await start("/launch/saw/this");
    await start("/the/hook/saw/this");
    expect(recorded()).toEqual(["/launch/saw/this"]);
    m.probe.end(AGENT_PID);
    m.probe.start(AGENT_PID, "a-later-process");
    await start("/the/later/process");
    expect(recorded()).toEqual(["/the/later/process"]);
  });

  // [LAW:one-source-of-truth] Every start names one feeder, whatever its
  // environment says of the XDG locations: the one beside the daemon's
  // socket.
  test("is beside the daemon's socket, whatever the starter's state home", () => {
    const root = testDir("ccb-feeder-start-");
    const socket = { CC_CANDYBAR_SOCKET: path.join(root, "run", "socket") };
    const launchSees = {
      env: { ...socket, XDG_STATE_HOME: "/x" },
      home: "/h",
      tmp: "/t",
    };
    const hookSees = { env: socket, home: "/h", tmp: "/t" };
    expect(feederPaths(launchSees, "pebble-feed")).toEqual(
      feederPaths(hookSees, "pebble-feed"),
    );
    expect(feederPaths(hookSees, "pebble-feed").lease).toBe(
      path.join(root, "run", "feeders", "pebble-feed", "lease"),
    );
  });

  // A launch runs with the person's own environment, so it says where the
  // agent it starts keeps its sessions.
  test("feeds a launched agent from the data directory the person's environment names", async () => {
    const root = testDir("ccb-feeder-start-");
    const m = machine(root, { XDG_DATA_HOME: path.join(root, "data") });
    m.probe.start(AGENT_PID, "agent-born");
    expect(
      await feedAgent({ ...m.world, cwd: root }, MUSE_AGENT_DEF, AGENT_PID),
    ).toEqual({ kind: "started" });
    expect(
      readStarts(feederPaths(m.host, "muse-feed")).starts.map((s) => s.dataDir),
    ).toEqual([path.join(root, "data", "muse")]);
  });

  test("starts nothing for an agent with no feeder candybar ships", async () => {
    const root = testDir("ccb-feeder-start-");
    const m = machine(root);
    const world = { ...m.world, cwd: root };
    for (const agent of [
      CLAUDE_CODE_AGENT,
      externalFeederDefinition("self-named"),
    ])
      expect(await feedAgent(world, agent, AGENT_PID)).toEqual({
        kind: "none",
      });
    expect(m.fake.started()).toEqual([]);
  });

  test("refuses with the install's reason when no bundle is installed", async () => {
    const root = testDir("ccb-feeder-start-");
    const m = machine(root);
    fs.rmSync(hostBundlePath(m.host));
    expect(
      await startFeeder({ ...m.world, cwd: root }, PEBBLE, AGENT_PID, "/d"),
    ).toEqual({
      kind: "refused",
      reason: "no host bundle is recorded: run `cc-candybar install`",
    });
    expect(m.fake.started()).toEqual([]);
  });
});

// `cc-candybar feed`, the words an agent's hook runs.
describe("feed", () => {
  function feeding(root: string) {
    const m = machine(root);
    m.probe.start(AGENT_PID, "agent-born");
    const said: string[] = [];
    const feed = (args: readonly string[]) =>
      runFeed(args, { ...m.world, cwd: root }, (line) => void said.push(line));
    return { ...m, said, feed };
  }

  test("starts the agent's feeder for the process and data directory it names", async () => {
    const f = feeding(testDir("ccb-feed-"));
    expect(
      await f.feed([
        "muse",
        "--for",
        String(AGENT_PID),
        "--data-dir",
        "/d/muse",
      ]),
    ).toBe(0);
    expect(f.fake.started()[0]).toMatchObject({
      args: [f.bundle, "muse-feed"],
    });
    expect(
      readStarts(feederPaths(f.host, "muse-feed")).starts.map((s) => s.dataDir),
    ).toEqual(["/d/muse"]);
  });

  test.each([
    [["pebble", "--for", "1", "--data-dir", "/d"], "no agent is named pebble"],
    [["muse", "--for", "x", "--data-dir", "/d"], "--for takes"],
    [["muse", "--for", "1"], "--data-dir takes"],
    [["muse", "--for", "1", "--data-dir", "rel"], "--data-dir takes"],
    [
      ["muse", "claude-code", "--for", "1", "--data-dir", "/d"],
      "name one agent",
    ],
  ])("refuses words it cannot read: %j", async (args, why) => {
    const f = feeding(testDir("ccb-feed-"));
    expect(await f.feed(args)).toBe(2);
    expect(f.said.join("\n")).toContain(why);
    expect(f.fake.started()).toEqual([]);
  });

  test("says an agent with no feeder candybar starts has none", async () => {
    const f = feeding(testDir("ccb-feed-"));
    expect(
      await f.feed([CLAUDE_CODE_AGENT.id, "--for", "1", "--data-dir", "/d"]),
    ).toBe(1);
    expect(f.said).toEqual([
      "cc-candybar feed: Claude Code has no feeder candybar starts",
    ]);
  });

  // [LAW:no-silent-failure] A hook's output reaches no one, so a refusal is
  // in the feeder's log too.
  test("writes a refusal to the feeder's log as well as saying it", async () => {
    const f = feeding(testDir("ccb-feed-"));
    fs.rmSync(hostBundlePath(f.host));
    expect(
      await f.feed(["muse", "--for", String(AGENT_PID), "--data-dir", "/d"]),
    ).toBe(1);
    const why = `Muse's feeder did not start for process ${AGENT_PID}: no host bundle is recorded`;
    expect(f.said.join("\n")).toContain(why);
    expect(
      fs.readFileSync(feederPaths(f.host, "muse-feed").log, "utf8"),
    ).toContain(why);
  });
});

describe("holding a feeder", () => {
  // A hold over `pass`, and how it ended once it has.
  function holding(root: string, pass: FeederPass) {
    const m = machine(root);
    const paths = feederPaths(m.host, "pebble-feed");
    makeFeederDirs(paths);
    const logged: string[] = [];
    let handedOver = 0;
    let ended: FeederEnd | undefined;
    const begin = () =>
      void holdFeeder({
        world: m.world,
        paths,
        self: { pid: 4000, startTime: "mine" },
        bundle: m.bundle,
        pass,
        handOver: () => {
          handedOver += 1;
          return { kind: "started" };
        },
        log: (level, message) => void logged.push(`${level} ${message}`),
      }).then((how) => (ended = how));
    // A start for `pid`, running since `startTime`.
    const started = (pid: number, startTime: string): FeederStart => {
      m.probe.start(pid, startTime);
      const start = { pid, startTime, dataDir: "/d", config: null };
      recordStart(paths, start);
      return start;
    };
    return {
      ...m,
      paths,
      logged,
      begin,
      started,
      ended: () => ended,
      handedOver: () => handedOver,
    };
  }

  test("ends once no process it was started for runs", async () => {
    let passes = 0;
    const h = holding(testDir("ccb-feeder-hold-"), async () => {
      passes += 1;
    });
    h.begin();
    await turns();
    expect(h.ended()).toEqual({
      failed: false,
      why: "no process it was started for runs",
    });
    expect(passes).toBe(0);
  });

  // An agent waiting before its session has a log (Muse at its trust
  // prompt) is what it was started for, so it waits for that agent.
  test("hands each pass the starts whose processes run, and forgets a start once its process ends", async () => {
    const seen: (readonly FeederStart[])[] = [];
    const h = holding(testDir("ccb-feeder-hold-"), async (starts) => {
      seen.push(starts);
    });
    const start = h.started(AGENT_PID, "agent-born");
    h.begin();
    await h.clock.settle(3_000);
    expect(h.ended()).toBeUndefined();
    expect(seen.length).toBeGreaterThan(1);
    expect(
      seen.every(
        (starts) => starts.length === 1 && starts[0]!.pid === start.pid,
      ),
    ).toBe(true);
    h.probe.end(AGENT_PID);
    await h.clock.settle(1_000);
    await turns();
    expect(h.ended()).toEqual({
      failed: false,
      why: "no process it was started for runs",
    });
    expect(fs.readdirSync(h.paths.starts)).toEqual([]);
  });

  test("forgets a start whose pid another process holds now", async () => {
    const h = holding(testDir("ccb-feeder-hold-"), async () => {});
    h.started(AGENT_PID, "agent-born");
    h.probe.end(AGENT_PID);
    h.probe.start(AGENT_PID, "a-later-process");
    h.begin();
    await turns();
    expect(h.ended()?.why).toBe("no process it was started for runs");
    expect(fs.readdirSync(h.paths.starts)).toEqual([]);
  });

  // [LAW:parse-dont-validate] What is no start record stops no feeder: a
  // record it cannot read is said once, and a name no pid is is none.
  test("follows no record it cannot read, and says so once", async () => {
    const h = holding(testDir("ccb-feeder-hold-"), async () => {});
    h.started(AGENT_PID, "agent-born");
    fs.writeFileSync(path.join(h.paths.starts, "77"), "not json");
    fs.writeFileSync(path.join(h.paths.starts, ".DS_Store"), "");
    h.begin();
    await h.clock.settle(3_000);
    expect(h.ended()).toBeUndefined();
    expect(h.logged.filter((line) => line.startsWith("warn"))).toEqual([
      expect.stringMatching(
        /^warn a start record is unreadable, so it is not followed: 77: /,
      ),
    ]);
  });

  // [LAW:single-enforcer] The feeder that started last holds the lease, and
  // the one it replaced makes no pass after it sees that.
  test("ends without another pass once its lease names a newer feeder", async () => {
    let passes = 0;
    const h = holding(testDir("ccb-feeder-hold-"), async () => {
      passes += 1;
    });
    h.started(AGENT_PID, "agent-born");
    h.begin();
    await turns();
    expect(passes).toBe(1);
    writeLease(h.paths.lease, {
      pid: 777,
      startTime: "newer",
      version: PROTOCOL_VERSION,
      binPath: h.bundle,
    });
    await h.clock.settle(1_000);
    await turns();
    expect(h.ended()).toEqual({
      failed: false,
      why: "its lease names the feeder 777",
    });
    expect(passes).toBe(1);
  });

  test("begins no pass while the one before is still running", async () => {
    let passes = 0;
    let release = () => {};
    const h = holding(testDir("ccb-feeder-hold-"), () => {
      passes += 1;
      return new Promise<void>((resolve) => (release = resolve));
    });
    h.started(AGENT_PID, "agent-born");
    h.begin();
    await h.clock.settle(3_000);
    expect(passes).toBe(1);
    release();
    await h.clock.settle(1_000);
    expect(passes).toBe(2);
  });

  // An install replaces the bundle under the processes it sees running; the
  // feeder running the old code starts the installed one, which takes its
  // lease and every process it was started for.
  test("starts the installed feeder and ends once the bundle it runs from changes", async () => {
    const h = holding(testDir("ccb-feeder-hold-"), async () => {});
    h.started(AGENT_PID, "agent-born");
    h.begin();
    await turns();
    fs.utimesSync(h.bundle, new Date(5_000), new Date(5_000));
    await h.clock.settle(60_000);
    await turns();
    expect(h.handedOver()).toBe(1);
    expect(h.ended()).toEqual({
      failed: false,
      why: "the bundle it runs from changed, so it started the installed one",
    });
  });

  // [LAW:no-silent-failure] A detached feeder's stderr reaches no one.
  test("ends, failed, with what a pass threw", async () => {
    const h = holding(testDir("ccb-feeder-hold-"), async () => {
      throw new Error("the log walk broke");
    });
    h.started(AGENT_PID, "agent-born");
    h.begin();
    await turns();
    expect(h.ended()).toEqual({
      failed: true,
      why: expect.stringMatching(/^a pass threw: Error: the log walk broke/),
    });
  });
});
