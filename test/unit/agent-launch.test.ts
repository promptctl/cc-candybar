import { PROCESS_MAIN } from "../helpers/process-main";
// [LAW:verifiable-goals] `cc-candybar launch` as a person sees it: the agent
// starts in the directory, in the person's own environment, under the session
// id candybar chose; the process exits with the agent's status; it says
// nothing while the agent has the terminal. A start that fails is the process
// tier's (test/integration/process/agent-launch.test.ts), since its reason is
// read from the disk.
// What the daemon is told: a birth until a daemon acknowledges one, a hold on
// every connection after, and the agent's end at once even when no
// connection stands as it exits.

import {
  BAR_LOST,
  LAUNCH_USAGE,
  runLaunch,
  TELL_END_MS,
  type LaunchWorld,
  type LifelineEvents,
} from "../../src/agent-launch";
import type { StreamEnd } from "../../src/daemon/client-frames";
import { RECONNECT_FIRST_MS } from "../../src/daemon/frame-follow";
import { environmentKey } from "../../src/daemon/foundations/session-env";
import type { StartOutcome } from "../../src/feeder/start";
import {
  PROTOCOL_VERSION,
  type LaunchRequest,
} from "../../src/daemon/foundations/protocol";
import { exits, hangs, program, runsFor } from "../../src/proc/spawner-fake";
import {
  fakeLauncher,
  turns,
} from "../../scripts/lib/draw-fixtures/fake-launcher";
import { heldClock } from "../helpers/held-clock";

const HOME = "/home/person";
// The ids the launch mints, in order: the session the agent is born as, then
// the launch's own.
const SESSION = "0f6a1c2e-6b1d-4a7e-9c3b-2d5e8f4a1b6c";
const LAUNCH = "7c1e9b2a-3d4f-4e5a-8b6c-9d0e1f2a3b4c";

// A connection the launcher opened: `reach` is the daemon taking it and
// reading the frame it opens with; `ack` is the daemon holding it; `end` is
// how it ended.
interface Connection {
  reach(): LaunchRequest;
  ack(): void;
  end(how: StreamEnd): void;
  closed: boolean;
}

function launching() {
  const clock = heldClock(new Date(0));
  const fake = fakeLauncher(clock, {
    ...PROCESS_MAIN,
    inherited: { HOME, PATH: "/bin" },
    signal: new AbortController().signal,
  });
  const connections: Connection[] = [];
  const said: string[] = [];
  const signals = new Map<NodeJS.Signals, () => void>();
  const minted = [SESSION, LAUNCH];
  // Each feeder start the launch made, and what the next one comes to.
  const feeds: { command: string; pid: number; dataDir: string }[] = [];
  let feedOutcome: StartOutcome = { kind: "started" };
  const world: LaunchWorld = {
    host: { env: { HOME, PATH: "/bin", GIT_DIR: "/work/.git" }, home: HOME },
    cwd: "/work",
    launcher: fake.launcher,
    clock,
    connect: (opens, on: LifelineEvents) => {
      const connection: Connection = {
        reach: opens,
        ack: on.held,
        end: on.ended,
        closed: false,
      };
      connections.push(connection);
      return {
        close: () => {
          connection.closed = true;
        },
      };
    },
    onSignal: (signal, handler) => {
      signals.set(signal, handler);
      return () => {
        if (signals.get(signal) === handler) signals.delete(signal);
      };
    },
    say: (line) => void said.push(line),
    mint: () => minted.shift()!,
    startFeeder: async (feeder, pid, dataDir) => {
      feeds.push({ command: feeder.command, pid, dataDir });
      return feedOutcome;
    },
  };
  const advance = async (ms = 0) => {
    clock.advance(ms);
    await turns();
  };
  const refuseFeeds = (reason: string): void => {
    feedOutcome = { kind: "refused", reason };
  };
  return {
    ...fake,
    world,
    connections,
    said,
    signals,
    advance,
    feeds,
    refuseFeeds,
  };
}

describe("the feeder candybar ships for a launched agent", () => {
  test("is started for the process the launch spawned, under the agent's data directory", async () => {
    const l = launching();
    l.spawner.program(program("muse"), runsFor(1000, exits(0)));
    const exited = runLaunch(["muse", "project"], l.world);
    await l.advance();
    const [spawn] = l.started();
    l.connections[0]!.ack();
    await l.advance(1000);
    expect(await exited).toBe(0);
    expect(l.feeds).toEqual([
      {
        command: "muse-feed",
        pid: spawn!.pid,
        dataDir: `${HOME}/.local/share/muse`,
      },
    ]);
    expect(l.said).toEqual([]);
  });

  test("that could not be started is said once the agent exits, and fails the launch", async () => {
    const l = launching();
    l.refuseFeeds("no record");
    l.spawner.program(program("muse"), runsFor(1000, exits(0)));
    const exited = runLaunch(["muse", "project"], l.world);
    await l.advance();
    l.connections[0]!.ack();
    expect(l.said).toEqual([]);
    await l.advance(1000);
    expect(await exited).toBe(BAR_LOST);
    expect(l.said).toEqual([
      "cc-candybar launch: the agent's feeder was not started: no record",
    ]);
  });

  // Its first delivery then finds the agent's environment held, so the
  // session never draws under the feeder's own.
  test("is started only once the daemon holds the launch", async () => {
    const l = launching();
    l.spawner.program(program("muse"), runsFor(1000, exits(0)));
    const exited = runLaunch(["muse", "project"], l.world);
    await l.advance(100);
    expect(l.feeds).toEqual([]);
    l.connections[0]!.ack();
    await l.advance();
    expect(l.feeds).toHaveLength(1);
    await l.advance(1000);
    expect(await exited).toBe(0);
  });

  // No daemon starts for a launch: the feeder's first delivery starts one.
  test("is started once no daemon is there to take the launch", async () => {
    const l = launching();
    l.spawner.program(program("muse"), runsFor(1000, exits(0)));
    const exited = runLaunch(["muse", "project"], l.world);
    await l.advance();
    l.connections[0]!.end({ kind: "failed", error: new Error("ENOENT") });
    await l.advance();
    expect(l.feeds).toHaveLength(1);
    await l.advance(RECONNECT_FIRST_MS);
    l.connections[1]!.ack();
    await l.advance(1000);
    expect(await exited).toBe(0);
    expect(l.feeds).toHaveLength(1);
  });

  test("is not started for an agent that exits before the daemon answers", async () => {
    const l = launching();
    l.spawner.program(program("muse"), runsFor(1000, exits(0)));
    const exited = runLaunch(["muse", "project"], l.world);
    await l.advance(1000);
    await l.advance(TELL_END_MS);
    expect(await exited).toBe(BAR_LOST);
    expect(l.feeds).toEqual([]);
  });

  test("is none for an agent whose client it spawns itself", async () => {
    const l = launching();
    l.spawner.program(program("claude"), runsFor(1000, exits(0)));
    const exited = runLaunch(["claude-code", "project"], l.world);
    await l.advance();
    l.connections[0]!.ack();
    await l.advance(1000);
    expect(await exited).toBe(0);
    expect(l.feeds).toEqual([]);
  });
});

describe("cc-candybar launch", () => {
  test("starts the agent in the directory under the id it chose, tells the daemon of its birth, and exits with its status", async () => {
    const l = launching();
    l.spawner.program(program("claude"), runsFor(1000, exits(3)));
    const exited = runLaunch(["claude-code", "project"], l.world);
    await l.advance();
    const [spawn] = l.started();
    expect(spawn).toMatchObject({
      bin: "claude",
      args: ["--session-id", SESSION],
    });
    expect(spawn!.options).toMatchObject({ cwd: "/work/project" });
    // The person's own environment, repository variables included, as its
    // birth reports it, naming the launch, so every report the agent sends
    // says which launch it belongs to.
    expect(spawn!.options.env).toMatchObject({
      GIT_DIR: "/work/.git",
      CC_CANDYBAR_LAUNCH_ID: LAUNCH,
    });
    expect(l.connections[0]!.reach()).toMatchObject({
      v: PROTOCOL_VERSION,
      kind: "launch",
      agent: "claude-code",
      pid: spawn!.pid,
      launchId: LAUNCH,
      launched: {
        kind: "birth",
        sessionId: SESSION,
        cwd: "/work/project",
        addedDirs: [],
      },
    });
    // Its birth reports the environment the agent was started in, exactly.
    const born = l.connections[0]!.reach() as {
      launched: { env: Record<string, string> };
    };
    expect(born.launched.env).toEqual(spawn!.options.env);
    l.connections[0]!.ack();
    await l.advance(1000);
    expect(await exited).toBe(3);
    expect(l.connections[0]!.closed).toBe(true);
    expect(l.said).toEqual([]);
  });

  // Muse mints its session's id itself, so no birth can name it: the launch
  // stands on a hold until Muse's own first report says where it is.
  test("holds a launch whose agent names its own session, from the first frame on", async () => {
    const l = launching();
    l.spawner.program(program("muse"), runsFor(1000, exits(0)));
    const exited = runLaunch(["muse", "project"], l.world);
    await l.advance();
    const [spawn] = l.started();
    expect(spawn).toMatchObject({ bin: "muse", args: [] });
    expect(spawn!.options.env).toMatchObject({ CC_CANDYBAR_LAUNCH_ID: LAUNCH });
    expect(l.connections[0]!.reach()).toEqual({
      v: PROTOCOL_VERSION,
      kind: "launch",
      agent: "muse",
      pid: spawn!.pid,
      launchId: LAUNCH,
      // The environment the agent was spawned in, which a report its feeder
      // relays does not carry.
      launched: {
        kind: "environment",
        env: spawn!.options.env,
        envKey: environmentKey(
          spawn!.options.env as Readonly<Record<string, string>>,
        ),
      },
    });
    l.connections[0]!.ack();
    await l.advance(1000);
    expect(await exited).toBe(0);
    expect(l.said).toEqual([]);
  });

  test("ends its agent on a termination sent to it, and exits as a signal ends a shell's job", async () => {
    const l = launching();
    l.spawner.program(program("claude"), hangs());
    const exited = runLaunch(["claude-code"], l.world);
    await l.advance();
    l.connections[0]!.reach();
    l.connections[0]!.ack();
    // The terminal's own signals reach the agent, not this process's choice.
    expect([...l.signals.keys()].sort()).toEqual([
      "SIGHUP",
      "SIGINT",
      "SIGQUIT",
      "SIGTERM",
    ]);
    l.signals.get("SIGTERM")!();
    await l.advance();
    expect(await exited).toBe(128 + 15);
  });

  test("a termination that lands before the agent has started ends it as it starts", async () => {
    const l = launching();
    l.spawner.program(program("claude"), hangs());
    const exited = runLaunch(["claude-code"], l.world);
    // Handled from before the spawn: nothing lands while the agent starts
    // with this process unready for it.
    expect([...l.signals.keys()].sort()).toEqual([
      "SIGHUP",
      "SIGINT",
      "SIGQUIT",
      "SIGTERM",
    ]);
    l.signals.get("SIGTERM")!();
    await l.advance();
    l.connections[0]!.reach();
    l.connections[0]!.ack();
    await l.advance();
    expect(await exited).toBe(128 + 15);
  });

  test("once the agent is reaped, its signals are this process's own again", async () => {
    const l = launching();
    l.spawner.program(program("claude"), exits(0));
    const exited = runLaunch(["claude-code"], l.world);
    await l.advance();
    // No daemon stands, so this process waits to tell one of the end: no
    // termination sent meanwhile reaches the pid the agent no longer holds.
    expect(l.signals.size).toBe(0);
    await l.advance(TELL_END_MS);
    // No daemon ever held the launch, so it failed.
    expect(await exited).toBe(BAR_LOST);
  });

  test("an agent candybar cannot start is refused, naming those it can", async () => {
    const l = launching();
    expect(await runLaunch(["nosuch"], l.world)).toBe(2);
    expect(l.said).toEqual([
      'cc-candybar launch: "nosuch" is no agent candybar can start; one of antigravity, muse, claude-code',
    ]);
    expect(await runLaunch([], l.world)).toBe(2);
    expect(l.said.at(-1)).toBe(LAUNCH_USAGE);
  });

  test("a daemon's refusal is said only once the agent has exited", async () => {
    const l = launching();
    l.spawner.program(program("claude"), hangs());
    const exited = runLaunch(["claude-code"], l.world);
    await l.advance();
    l.connections[0]!.reach();
    l.connections[0]!.end({
      kind: "refused",
      resp: {
        ok: false,
        error: "launch refused: no",
        code: "BAD_REQUEST",
        daemonV: PROTOCOL_VERSION,
      },
    });
    await l.advance(RECONNECT_FIRST_MS * 10);
    expect(l.said).toEqual([]);
    expect(l.connections).toHaveLength(1);
    l.signals.get("SIGTERM")!();
    await l.advance();
    await exited;
    expect(l.said).toEqual([
      "cc-candybar launch: the daemon refused the stream: BAD_REQUEST: launch refused: no",
    ]);
  });

  test("a broken connection is opened again, holding the launch without a second birth", async () => {
    const l = launching();
    l.spawner.program(program("claude"), hangs());
    const exited = runLaunch(["claude-code"], l.world);
    await l.advance();
    const born = l.connections[0]!.reach();
    l.connections[0]!.ack();
    l.connections[0]!.end({ kind: "closed-there" });
    await l.advance(RECONNECT_FIRST_MS);
    expect(l.connections).toHaveLength(2);
    expect(l.connections[1]!.reach()).toEqual({
      v: PROTOCOL_VERSION,
      kind: "launch",
      agent: "claude-code",
      pid: born.pid,
      launchId: LAUNCH,
      launched: {
        kind: "environment",
        env: (born.launched as { env: Record<string, string> }).env,
        envKey: (born.launched as { envKey: string }).envKey,
      },
    });
    l.connections[1]!.ack();
    l.signals.get("SIGTERM")!();
    await l.advance();
    await exited;
    expect(l.said).toEqual([]);
  });

  test("a birth whose connection closed before the daemon held it is sent again", async () => {
    const l = launching();
    l.spawner.program(program("claude"), hangs());
    const exited = runLaunch(["claude-code"], l.world);
    await l.advance();
    expect(l.connections[0]!.reach().launched.kind).toBe("birth");
    l.connections[0]!.end({ kind: "closed-there" });
    await l.advance(RECONNECT_FIRST_MS);
    expect(l.connections[1]!.reach().launched.kind).toBe("birth");
    l.connections[1]!.ack();
    l.signals.get("SIGTERM")!();
    await l.advance();
    await exited;
    expect(l.said).toEqual([]);
  });

  test("the reconnect wait starts over after a connection the daemon held, and grows while none is", async () => {
    const l = launching();
    l.spawner.program(program("claude"), hangs());
    const exited = runLaunch(["claude-code"], l.world);
    await l.advance();
    // Two faults in a row: the second wait is longer.
    l.connections[0]!.reach();
    l.connections[0]!.end({ kind: "closed-there" });
    await l.advance(RECONNECT_FIRST_MS);
    l.connections[1]!.reach();
    l.connections[1]!.end({ kind: "closed-there" });
    await l.advance(RECONNECT_FIRST_MS);
    expect(l.connections).toHaveLength(2);
    await l.advance(RECONNECT_FIRST_MS);
    expect(l.connections).toHaveLength(3);
    // One that stood: the next wait is the first again.
    l.connections[2]!.reach();
    l.connections[2]!.ack();
    l.connections[2]!.end({ kind: "closed-there" });
    await l.advance(RECONNECT_FIRST_MS);
    expect(l.connections).toHaveLength(4);
    l.connections[3]!.reach();
    l.connections[3]!.ack();
    l.signals.get("SIGTERM")!();
    await l.advance();
    await exited;
  });

  test("an agent that exits while no connection stands is told to the daemon by one more hold, closed once held", async () => {
    const l = launching();
    l.spawner.program(program("claude"), hangs());
    const exited = runLaunch(["claude-code"], l.world);
    await l.advance();
    l.connections[0]!.reach();
    l.connections[0]!.ack();
    // The daemon restarts, and the agent exits before the reconnect.
    l.connections[0]!.end({ kind: "closed-there" });
    l.signals.get("SIGTERM")!();
    await l.advance();
    await l.advance(RECONNECT_FIRST_MS);
    const last = l.connections[1]!;
    expect(last.reach().launched).toMatchObject({ kind: "environment" });
    expect(last.closed).toBe(false);
    last.ack();
    expect(last.closed).toBe(true);
    expect(await exited).toBe(128 + 15);
    expect(l.said).toEqual([]);
  });

  test("a launch the daemon first held on the hold that told it the agent ended is not said to have been missed", async () => {
    const l = launching();
    l.spawner.program(program("claude"), hangs());
    const exited = runLaunch(["claude-code"], l.world);
    await l.advance();
    l.connections[0]!.end({ kind: "failed", error: new Error("ENOENT") });
    l.signals.get("SIGTERM")!();
    await l.advance();
    await l.advance(RECONNECT_FIRST_MS);
    expect(l.connections[1]!.reach().launched.kind).toBe("environment");
    l.connections[1]!.ack();
    expect(await exited).toBe(128 + 15);
    expect(l.said).toEqual([]);
  });

  test("an agent's end no daemon could be told is said once the agent has exited", async () => {
    const l = launching();
    l.spawner.program(program("claude"), hangs());
    const exited = runLaunch(["claude-code"], l.world);
    await l.advance();
    l.connections[0]!.reach();
    l.connections[0]!.ack();
    l.connections[0]!.end({ kind: "failed", error: new Error("ENOENT") });
    l.signals.get("SIGTERM")!();
    await l.advance();
    await l.advance(TELL_END_MS);
    expect(await exited).toBe(128 + 15);
    expect(l.said).toEqual([
      "cc-candybar launch: the daemon could not be told the agent ended, so the bar may keep its session until it goes silent",
    ]);
  });

  test("a daemon never reached is said once the agent has exited, fails the launch, and its birth waits for the first connection that reaches one", async () => {
    const l = launching();
    l.spawner.program(program("claude"), hangs());
    const exited = runLaunch(["claude-code"], l.world);
    await l.advance();
    l.connections[0]!.end({ kind: "failed", error: new Error("ENOENT") });
    await l.advance(RECONNECT_FIRST_MS);
    expect(l.connections[1]!.reach().launched.kind).toBe("birth");
    l.connections[1]!.end({ kind: "failed", error: new Error("ECONNRESET") });
    await l.advance(RECONNECT_FIRST_MS * 2);
    l.connections[2]!.reach();
    l.connections[2]!.ack();
    l.signals.get("SIGTERM")!();
    await l.advance();
    await exited;
    expect(l.said).toEqual([]);

    const never = launching();
    never.spawner.program(program("claude"), exits(0));
    const quiet = runLaunch(["claude-code"], never.world);
    await never.advance();
    await never.advance(TELL_END_MS);
    // The agent ended well and the bar never had it: the launch failed.
    expect(await quiet).toBe(BAR_LOST);
    expect(never.said).toEqual([
      "cc-candybar launch: the daemon never took the launch, so the bar knew this session only from its own reports",
      "cc-candybar launch: the daemon could not be told the agent ended, so the bar may keep its session until it goes silent",
    ]);
  });
});
