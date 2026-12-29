// [LAW:verifiable-goals] An agent candybar started, as the daemon holds it:
// its session is known from the launch alone, before the agent reports; it
// ends the moment its launcher's connection closes on an agent that is gone,
// however a bar still watches it, and a late tick from that agent brings
// nothing back; a launcher that dies while its agent runs on leaves the
// session to end by silence like any other.

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  renderRequestOf,
  type RenderAsk,
} from "../../scripts/lib/daemon/requests";
import { birthOf } from "../../src/agents/launch";
import {
  startableAgentOf,
  type StartableAgent,
} from "../../src/agents/registry";
import type { TmuxHint } from "../../src/tmux-hint";
import {
  classifyInbound,
  LAUNCH_HELD,
  PROTOCOL_VERSION,
  type LaunchRequest,
  type Response,
} from "../../src/daemon/foundations/protocol";
import {
  environmentKey,
  type Environment,
} from "../../src/daemon/foundations/session-env";
import type { HandledRequest } from "../../src/daemon/reply";
import { inProcessRenderer } from "../../src/in-process-renderer";
import type { Notification } from "../../src/renderer-interface/interface";
import { fakeProbe, type FakeProbe } from "../../src/proc/process-probe-fake";
import { TAKEN } from "../../src/daemon/foundations/delivery";
import { hookData, renderBody } from "../helpers/daemon-e2e";
import { startDaemon, statsOf } from "../helpers/in-worker-daemon";
import { hearingEvents } from "../helpers/renderers";
import { TEST_ENV, inPane } from "../helpers/session-environment";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import { eventually } from "../helpers/test-end";
import { heldClock } from "../helpers/held-clock";
import { reportingClock } from "../../src/daemon/task-throws";
import { SESSION_SWEEP_MS } from "../../src/daemon/collector";
import { openedOn } from "../helpers/opened-connection";
import { LAUNCH_ID_VARIABLE } from "../../src/agents/launch-hint";

jest.setTimeout(30_000);

const AGENT_PID = 4242;
const LAUNCH = "launch-1";

// The environment of an agent the launch `id` started, which its every
// report carries; with no id, an agent no launch started.
const envOf = (id: string | undefined, extra: Record<string, string> = {}) =>
  id === undefined
    ? { ...TEST_ENV, ...extra }
    : { ...TEST_ENV, [LAUNCH_ID_VARIABLE]: id, ...extra };

// A session id Claude Code can be started under (a UUID), named for the case.
const sid = (name: string): string => {
  const h = createHash("sha256").update(name).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};

describe("a launched agent's session", () => {
  let projectDir: string;
  // Where agents launched beside the first started: made, as the project is,
  // before the daemon that reads them, and removed after it.
  let elsewhere: string;
  let probe: FakeProbe;
  let daemon: ReturnType<typeof startDaemon>;
  let clock: ReturnType<typeof caseClock>;
  let contexts: Extract<Notification, { kind: "context" }>[];
  let detached: unknown[];
  const caseClock = () => heldClock(new Date(), reportingClock);

  beforeEach(() => {
    const isolated = prepareIsolatedDaemonEnv("cc-candybar-launch");
    projectDir = mkdtempSync(path.join(os.tmpdir(), "cc-candybar-launch-"));
    elsewhere = mkdtempSync(path.join(os.tmpdir(), "cc-candybar-beside-"));
    mkdirSync(path.join(elsewhere, "agy"));
    mkdirSync(path.join(elsewhere, "third"));
    probe = fakeProbe();
    clock = caseClock();
    contexts = [];
    detached = [];
    daemon = startDaemon(isolated.env, {
      probe,
      clock: {
        ...clock,
        detach: (task, fire) =>
          clock.detach(task, () => {
            const work = fire();
            detached.push(work);
            return work;
          }),
      },
      // [LAW:behavior-not-structure] A second offer is visible here even
      // though the renderer admits startup just once per session.
      renderer: inProcessRenderer((real) =>
        hearingEvents(real, ({ event }) => {
          if (event.kind === "context") contexts.push(event);
        }),
      ),
    });
  });

  afterEach(async () => {
    await daemon.stop();
    rmSync(projectDir, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  });

  const handled = (req: unknown): Promise<HandledRequest> =>
    daemon.daemon.handle(
      classifyInbound(req),
      () => false,
      daemon.daemon.stats.accept(),
      () => false,
    );

  // A launch as its frame states it: the agent it starts, the process that
  // agent started as, its id, the directory it started in, and the
  // environment its agent's every report carries. Unstated, Claude Code
  // launched as LAUNCH in the project.
  interface Launched {
    readonly agent: string;
    readonly pid: number;
    readonly launchId: string;
    readonly cwd: string;
    readonly env: Environment;
  }
  const birth = (
    sessionId: string,
    stated: Partial<Launched> = {},
  ): LaunchRequest => {
    const { agent, pid, launchId, cwd, env }: Launched = {
      agent: "claude-code",
      pid: AGENT_PID,
      launchId: LAUNCH,
      cwd: projectDir,
      env: envOf(LAUNCH),
      ...stated,
    };
    return {
      v: PROTOCOL_VERSION,
      kind: "launch",
      agent,
      pid,
      launchId,
      launched: {
        kind: "birth",
        sessionId,
        cwd,
        addedDirs: [],
        env,
        envKey: environmentKey(env),
      },
    };
  };

  // A launch the daemon holds, and the close of its launcher's connection.
  const launch = async (req: LaunchRequest): Promise<() => void> => {
    const held = await handled(req);
    if (held.kind !== "launch")
      throw new Error(`the launch was not held: ${JSON.stringify(held)}`);
    return held.release;
  };

  // A reply the daemon gave instead of holding the launch.
  const refusal = async (req: unknown): Promise<Response> => {
    const answered = await handled(req);
    if (answered.kind !== "reply")
      throw new Error(`expected a refusal, got ${answered.kind}`);
    answered.settled(TAKEN);
    return answered.resp;
  };

  // The daemon's answer to an agent's statusline tick.
  const answer = async (ask: RenderAsk): Promise<Response> => {
    const answered = await handled(renderRequestOf(ask));
    if (answered.kind !== "reply") throw new Error("expected a reply");
    answered.settled(TAKEN);
    return answered.resp;
  };

  // Claude Code's own tick, sent from process `pid` of the agent the launch
  // `launch` started (null: an agent no launch started).
  const report = (
    sessionId: string,
    pid: number,
    launch: string | null = LAUNCH,
  ): Promise<Response> =>
    answer(
      renderBody(sessionId, projectDir, {
        parentPid: pid,
        env: envOf(launch ?? undefined),
      }),
    );

  const sessions = async (): Promise<number> =>
    (await statsOf(daemon.daemon)).collector.sessions;

  // [LAW:no-ambient-temporal-coupling] A launch acknowledges its hold
  // before its sighting finishes. Join the work it detached even when
  // the birth came behind the report and there's no notice to wait for.
  const sightBirth = async (req: LaunchRequest): Promise<() => void> => {
    const start = detached.length;
    const release = await launch(req);
    await Promise.all(detached.slice(start));
    return release;
  };

  // Each sighting of `session` the bar was given, in order, with what was
  // offered beside it.
  const sightings = (session: string) =>
    contexts
      .filter(({ context }) => context.sighting.sessionId === session)
      .map(({ context, worldState: _world, kind: _kind, ...offer }) => ({
        sighting: context.sighting,
        ...offer,
      }));

  const notices = (session: string) =>
    sightings(session).map(({ sighting, ...offer }) => ({
      conversation: sighting.conversation,
      ...offer,
    }));

  test("startup is offered once at birth, before the first report", async () => {
    const session = sid("birth-first");
    probe.start(AGENT_PID, "Mon Dec 14 10:00:00 2026");
    await sightBirth(birth(session));
    expect((await report(session, AGENT_PID)).ok).toBe(true);
    expect(notices(session)).toStrictEqual([
      { conversation: "pending", startup: true },
      { conversation: "started" },
    ]);
  });

  test("startup is offered once on a report that beats the birth", async () => {
    const session = sid("report-first");
    probe.start(AGENT_PID, "Mon Dec 14 10:00:00 2026");
    expect((await report(session, AGENT_PID)).ok).toBe(true);
    await sightBirth(birth(session));
    expect(notices(session)).toStrictEqual([
      { conversation: "started", startup: true },
    ]);
  });

  test("is known from its launch alone, before the agent says anything", async () => {
    probe.start(AGENT_PID, "Mon Dec 14 10:00:00 2026");
    await launch(birth(sid("born")));
    const stats = await statsOf(daemon.daemon);
    expect(stats.collector.sessions).toBe(1);
    expect(stats.launches).toBe(1);
  });

  test("stands on its launcher's connection, told once that it is held, and ends when it closes", async () => {
    probe.start(AGENT_PID, "Mon Dec 14 10:00:00 2026");
    const opened = openedOn(daemon.connect());
    opened.send(birth(sid("connected")));
    await eventually(
      async () => (await statsOf(daemon.daemon)).launches === 1,
      "the launch held",
    );
    await opened.waitFor(() => opened.received.length > 0, "the held answer");
    expect(opened.received).toEqual([LAUNCH_HELD]);
    expect(opened.ended()).toBe(false);
    probe.end(AGENT_PID);
    opened.client.destroy();
    await eventually(
      async () => (await sessions()) === 0,
      "the session retired",
    );
  });

  test("ends at once when its agent has exited, and its agent's late tick brings nothing back", async () => {
    probe.start(AGENT_PID, "Mon Dec 14 10:00:00 2026");
    const close = await launch(birth(sid("brief")));
    expect((await report(sid("brief"), AGENT_PID)).ok).toBe(true);
    probe.end(AGENT_PID);
    close();
    await eventually(
      async () => (await sessions()) === 0,
      "the session retired",
    );
    expect((await statsOf(daemon.daemon)).launches).toBe(0);
    const late = await report(sid("brief"), AGENT_PID);
    expect(late).toMatchObject({ ok: false });
    expect(JSON.stringify(late)).toContain("whose agent has exited");
    expect(await sessions()).toBe(0);
    // The same session resumed by hand, by an agent no launch started, is
    // taken.
    expect((await report(sid("brief"), AGENT_PID + 1, null)).ok).toBe(true);
  });

  test("an exiting launch leaves the same conversation open in a manual Claude process", async () => {
    probe.start(AGENT_PID, "started");
    probe.start(AGENT_PID + 1, "resumed");
    const shared = sid("shared");
    const close = await launch(birth(shared));
    expect((await report(shared, AGENT_PID + 1, null)).ok).toBe(true);
    expect((await report(shared, AGENT_PID)).ok).toBe(true);
    probe.end(AGENT_PID);
    close();
    await eventually(
      async () => (await statsOf(daemon.daemon)).launches === 0,
      "the first agent exited",
    );
    expect(await sessions()).toBe(1);
    expect((await report(shared, AGENT_PID + 1, null)).ok).toBe(true);
  });

  test("ends the session its agent came to after its birth, from a process other than the one launched, and leaves the one it left to its silence", async () => {
    probe.start(AGENT_PID, "Mon Dec 14 10:00:00 2026");
    const close = await launch(birth(sid("first")));
    // A wrapper's child reports the born session, then a cleared one.
    probe.start(AGENT_PID + 7, "Mon Dec 14 10:00:01 2026", AGENT_PID);
    expect((await report(sid("first"), AGENT_PID + 7)).ok).toBe(true);
    expect((await report(sid("cleared"), AGENT_PID + 7)).ok).toBe(true);
    expect(await sessions()).toBe(2);
    probe.end(AGENT_PID);
    close();
    await eventually(
      async () => (await statsOf(daemon.daemon)).launches === 0,
      "the launch ended",
    );
    await eventually(
      async () => (await sessions()) === 1,
      "the session its agent was in retired",
    );
    await clock.settle(3 * SESSION_SWEEP_MS);
    await eventually(
      async () => (await sessions()) === 0,
      "the session it left retired by silence",
    );
  });

  // [LAW:verifiable-goals] Muse names its own session and its reports come
  // through its feeder, from a process of the feeder's own that names no
  // launch: the launch stands on a hold, holds the session the first relayed
  // report names, and ends it the moment Muse exits.
  test("of an agent whose feeder relays its reports is held from its first report and ends when the agent exits", async () => {
    const FEEDER_PID = 7070;
    probe.start(AGENT_PID, "Mon Dec 14 10:00:00 2026");
    const close = await launch({
      v: PROTOCOL_VERSION,
      kind: "launch",
      agent: "muse",
      pid: AGENT_PID,
      launchId: LAUNCH,
      launched: { kind: "hold" },
    });
    expect(await sessions()).toBe(0);
    const minted = "01a29583-c087-7732-8e71-433199afc8b0";
    // The hook as the feeder delivers it: Claude Code's shape, with the
    // feeder's marker naming Muse and its process.
    const museHook = {
      ...hookData(minted, projectDir),
      feeder: { name: "muse", pid: AGENT_PID },
    };
    const relayed = (): Promise<Response> =>
      answer({
        hookData: museHook,
        args: [],
        cwd: projectDir,
        env: envOf(undefined),
        parentPid: FEEDER_PID,
      });
    expect((await relayed()).ok).toBe(true);
    await Promise.all(detached);
    expect(await sessions()).toBe(1);
    probe.end(AGENT_PID);
    close();
    await eventually(
      async () => (await sessions()) === 0,
      "the session ended with its agent, before any sweep",
    );
    const late = await relayed();
    expect(JSON.stringify(late)).toContain("whose agent has exited");
    expect(await sessions()).toBe(0);
  });

  test("leaves a session whose agent only inherited the launch's id to live on after the launch ends", async () => {
    probe.start(AGENT_PID, "Mon Dec 14 10:00:00 2026");
    // A Claude Code in a pane of a tmux server started from inside the
    // launched agent: its environment names the launch, its parents don't
    // reach the launched process.
    probe.start(AGENT_PID + 11, "Mon Dec 14 10:00:02 2026", 1);
    const close = await launch(birth(sid("outer")));
    expect((await report(sid("nested"), AGENT_PID + 11)).ok).toBe(true);
    probe.end(AGENT_PID);
    close();
    await eventually(
      async () => (await statsOf(daemon.daemon)).launches === 0,
      "the launch ended",
    );
    expect(await sessions()).toBe(1);
    expect((await report(sid("nested"), AGENT_PID + 11)).ok).toBe(true);
  });

  test("outlasts the silence that retires a session nobody launched, while its agent runs", async () => {
    probe.start(AGENT_PID, "Mon Dec 14 10:00:00 2026");
    await launch(birth(sid("quiet")));
    expect((await report(sid("unlaunched"), AGENT_PID + 9, null)).ok).toBe(
      true,
    );
    expect(await sessions()).toBe(2);
    await clock.settle(3 * SESSION_SWEEP_MS);
    await eventually(
      async () => (await sessions()) === 1,
      "the silent unlaunched session retired",
    );
    expect((await statsOf(daemon.daemon)).launches).toBe(1);
  });

  test("leaves a session its agent already reported as the agent reported it", async () => {
    probe.start(AGENT_PID, "Mon Dec 14 10:00:00 2026");
    expect((await report(sid("early"), AGENT_PID)).ok).toBe(true);
    await launch(birth(sid("early")));
    await daemon.stop();
    // The birth came behind the agent's own report, and the log says so.
    expect(readFileSync(daemon.log, "utf8")).toContain(
      `session launched sid=${sid("early")} agent=claude-code pid=4242 birth="behind report"`,
    );
  });

  test("is said in the log when its birth is sighted", async () => {
    probe.start(AGENT_PID, "Mon Dec 14 10:00:00 2026");
    await launch(birth(sid("logged")));
    await daemon.stop();
    expect(readFileSync(daemon.log, "utf8")).toContain(
      `session launched sid=${sid("logged")} agent=claude-code pid=4242\n`,
    );
  });

  test("is let go, not ended, when its launcher dies while the agent runs on", async () => {
    probe.start(AGENT_PID, "Mon Dec 14 10:00:00 2026");
    const close = await launch(birth(sid("lasting")));
    close();
    await eventually(
      async () => (await statsOf(daemon.daemon)).launches === 0,
      "the launch let go",
    );
    expect(await sessions()).toBe(1);
    expect((await report(sid("lasting"), AGENT_PID)).ok).toBe(true);
  });

  test("whose agent exited before its launch stood ends as soon as it stands", async () => {
    const close = await launch(birth(sid("stillborn")));
    close();
    await eventually(
      async () => (await sessions()) === 0,
      "the session retired",
    );
  });

  test("held again by its reconnecting launcher is not ended by its first connection's close", async () => {
    probe.start(AGENT_PID, "Mon Dec 14 10:00:00 2026");
    const first = await launch(birth(sid("resumed")));
    // A launcher of an earlier build still names sessions in its hold.
    const again = await handled({
      v: PROTOCOL_VERSION,
      kind: "launch",
      agent: "claude-code",
      pid: AGENT_PID,
      launchId: LAUNCH,
      launched: { kind: "hold", sessions: [sid("resumed")] },
    });
    expect(again.kind).toBe("launch");
    first();
    await clock.settle(0);
    expect((await statsOf(daemon.daemon)).launches).toBe(1);
    expect(await sessions()).toBe(1);
  });

  test("stands, though its birth cannot be drawn, and the log says why", async () => {
    probe.start(AGENT_PID, "Mon Dec 14 10:00:00 2026");
    const held = await handled(
      birth(sid("unnamed"), {
        env: envOf(LAUNCH, { CC_CANDYBAR_NAME: "../not a renderer" }),
      }),
    );
    expect(held.kind).toBe("launch");
    expect((await statsOf(daemon.daemon)).launches).toBe(1);
    await daemon.stop();
    expect(readFileSync(daemon.log, "utf8")).toContain("CC_CANDYBAR_NAME");
  });

  test("is refused when its frame names an agent candybar cannot start, or a session its agent would not be born as", async () => {
    probe.start(AGENT_PID, "Mon Dec 14 10:00:00 2026");
    expect(
      JSON.stringify(await refusal(birth(sid("x"), { agent: "nosuch" }))),
    ).toContain("no agent candybar can start");
    // Claude Code starts only under a UUID.
    expect(JSON.stringify(await refusal(birth("not-a-uuid")))).toContain(
      "cannot start under",
    );
    expect(
      JSON.stringify(
        await refusal({ ...birth(sid("y")), agent: ["claude-code"] }),
      ),
    ).toContain("no agent candybar can start");
    expect(
      JSON.stringify(
        await refusal(birth("not-its-name", { agent: "antigravity" })),
      ),
    ).toContain("names session");
    // Muse names its own session, so no birth can name one for it.
    expect(
      JSON.stringify(await refusal(birth(sid("m"), { agent: "muse" }))),
    ).toContain("names its own session");
    // Its agent's environment names another launch, so its reports would
    // never reach it.
    expect(
      JSON.stringify(await refusal(birth(sid("z"), { env: envOf("another") }))),
    ).toContain("names launch another");
    expect(await sessions()).toBe(0);
  });

  // [LAW:verifiable-goals] Agents of different kinds launched from the bar
  // at once, each in its own pane and project: each bar sights its own
  // session from birth, each agent's reports reach only its own, and however
  // one launch ends the other's bar goes on as it was, while another launch
  // can still join.
  describe("beside another launched agent's", () => {
    const AGY_PID = 5353;

    // Each agent's side: its launch, the session it was born as, the pane
    // its window opened, and the tick it sends.
    interface Side extends Launched {
      readonly session: string;
      readonly pane: TmuxHint;
      readonly hook: RenderAsk["hookData"];
    }
    // Antigravity CLI's tick, naming the conversation `conversation`, or ""
    // before one starts.
    // [LAW:types-are-the-program] exception: the wire's hook type models only
    // Claude Code's hook, though every agent's hook travels in it.
    const agyHook = (conversation: string, cwd: string) =>
      ({
        product: "antigravity",
        session_id: conversation,
        transcript_path: "",
        model: { id: "gemini-test", display_name: "Gemini Test" },
        cwd,
        workspace: { current_dir: cwd, project_dir: cwd, added_dirs: [] },
      }) as unknown as RenderAsk["hookData"];
    const sideOf = (stated: {
      agent: StartableAgent;
      pid: number;
      launchId: string;
      cwd: string;
      pane: string;
      // What the agent's tick says while its session is the one it was
      // born as.
      hookOf: (session: string, cwd: string) => RenderAsk["hookData"];
    }): Side => {
      const { agent, pid, launchId, cwd, hookOf } = stated;
      // [LAW:one-source-of-truth] The session the agent is born as, by the
      // projection the launch's command and the host's birth check both read.
      const born = birthOf(agent.launchable.launch.birth, sid(launchId))!;
      if (born.session.kind !== "known")
        throw new Error("a side's agent is born as a session it names");
      const session = born.session.of(pid);
      const pane: TmuxHint = {
        socket: "/tmp/tmux-side/default",
        server: 777,
        pane: stated.pane,
        truecolor: null,
      };
      return {
        agent: agent.id,
        pid,
        launchId,
        cwd,
        env: inPane(pane, envOf(launchId)),
        session,
        pane,
        hook: hookOf(session, cwd),
      };
    };
    const tick = (side: Side): Promise<Response> =>
      answer({
        hookData: side.hook,
        args: [],
        cwd: side.cwd,
        env: side.env,
        parentPid: side.pid,
      });
    const born = (side: Side) => sightBirth(birth(side.session, side));

    // What each bar was given of its session, sighting by sighting.
    const sighted = (side: Side) =>
      sightings(side.session).map(({ sighting, ...offer }) => ({
        agent: sighting.agent,
        pid: sighting.pid,
        pane: sighting.pane,
        dir: sighting.workspace.projectDir,
        ...offer,
      }));
    // The side's own facts, as each of the sightings `offers` would carry
    // them.
    const own = (side: Side, ...offers: object[]) =>
      offers.map((offer) => ({
        agent: side.agent,
        pid: side.pid,
        pane: {
          socket: side.pane.socket,
          server: side.pane.server,
          paneId: side.pane.pane,
        },
        dir: side.cwd,
        ...offer,
      }));

    let claude: Side;
    let agy: Side;
    beforeEach(() => {
      claude = sideOf({
        agent: startableAgentOf("claude-code")!,
        pid: AGENT_PID,
        launchId: "launch-claude",
        cwd: projectDir,
        pane: "%1",
        hookOf: hookData,
      });
      agy = sideOf({
        agent: startableAgentOf("antigravity")!,
        pid: AGY_PID,
        launchId: "launch-agy",
        cwd: path.join(elsewhere, "agy"),
        pane: "%2",
        hookOf: (_session, cwd) => agyHook("", cwd),
      });
      probe.start(claude.pid, "Mon Dec 14 10:00:00 2026");
      probe.start(agy.pid, "Mon Dec 14 10:00:01 2026");
    });

    // Both born, and each agent ticked once: the launches' releases.
    const sideBySide = async () => {
      const releases = { claude: await born(claude), agy: await born(agy) };
      expect((await tick(claude)).ok).toBe(true);
      expect((await tick(agy)).ok).toBe(true);
      return releases;
    };

    test("each bar sights its own agent's process, pane and project, from birth on", async () => {
      await born(claude);
      await born(agy);
      const stats = await statsOf(daemon.daemon);
      expect(stats.launches).toBe(2);
      expect(stats.collector.sessions).toBe(2);
      expect(sighted(claude)).toStrictEqual(own(claude, { startup: true }));
      expect(sighted(agy)).toStrictEqual(own(agy, { startup: true }));
      expect((await tick(claude)).ok).toBe(true);
      expect((await tick(agy)).ok).toBe(true);
      expect(sighted(claude)).toStrictEqual(own(claude, { startup: true }, {}));
      expect(sighted(agy)).toStrictEqual(own(agy, { startup: true }, {}));
    });

    test.each([
      ["Claude Code", "claude", "agy"],
      ["Antigravity CLI", "agy", "claude"],
    ] as const)(
      "%s exiting retires only its own session, and the other's bar goes on as it was",
      async (_name, exits, other) => {
        const releases = await sideBySide();
        const gone = { claude, agy }[exits];
        const stays = { claude, agy }[other];
        const before = sighted(stays);
        probe.end(gone.pid);
        releases[exits]();
        await eventually(
          async () => (await sessions()) === 1,
          "the exited agent's session retired",
        );
        expect((await statsOf(daemon.daemon)).launches).toBe(1);
        expect(sighted(stays)).toStrictEqual(before);
        expect(JSON.stringify(await tick(gone))).toContain(
          "whose agent has exited",
        );
        expect((await tick(stays)).ok).toBe(true);
        expect(await sessions()).toBe(1);
        expect(sighted(stays)).toStrictEqual([...before, ...own(stays, {})]);
      },
    );

    test("one's launcher dying while its agent runs lets go of only its own, and both bars go on", async () => {
      const releases = await sideBySide();
      const before = [sighted(claude), sighted(agy)];
      releases.claude();
      await eventually(
        async () => (await statsOf(daemon.daemon)).launches === 1,
        "Claude Code's launch let go",
      );
      expect(await sessions()).toBe(2);
      expect([sighted(claude), sighted(agy)]).toStrictEqual(before);
      expect((await tick(claude)).ok).toBe(true);
      expect((await tick(agy)).ok).toBe(true);
      expect(await sessions()).toBe(2);
    });

    test("a conversation one starts becomes its launch's session, and the one it left retires by silence while both launches stand", async () => {
      await sideBySide();
      const before = sighted(claude);
      const conversation = sid("agy-conversation");
      const started: Side = { ...agy, hook: agyHook(conversation, agy.cwd) };
      expect((await tick(started)).ok).toBe(true);
      expect(await sessions()).toBe(3);
      await clock.settle(3 * SESSION_SWEEP_MS);
      await eventually(
        async () => (await sessions()) === 2,
        "the session Antigravity CLI left retired",
      );
      expect((await statsOf(daemon.daemon)).launches).toBe(2);
      expect((await tick(started)).ok).toBe(true);
      expect((await tick(claude)).ok).toBe(true);
      expect(await sessions()).toBe(2);
      expect(sighted({ ...started, session: conversation })).toStrictEqual(
        own(agy, { startup: true }, {}),
      );
      expect(sighted(claude)).toStrictEqual([...before, ...own(claude, {})]);
    });

    test("another launch made while they run is sighted as its own, and disturbs neither", async () => {
      await sideBySide();
      const before = [sighted(claude), sighted(agy)];
      const third = sideOf({
        agent: startableAgentOf("claude-code")!,
        pid: AGENT_PID + 100,
        launchId: "launch-third",
        cwd: path.join(elsewhere, "third"),
        pane: "%3",
        hookOf: hookData,
      });
      probe.start(third.pid, "Mon Dec 14 10:00:02 2026");
      await born(third);
      expect(sighted(third)).toStrictEqual(own(third, { startup: true }));
      expect((await tick(third)).ok).toBe(true);
      const stats = await statsOf(daemon.daemon);
      expect(stats.launches).toBe(3);
      expect(stats.collector.sessions).toBe(3);
      expect(sighted(third)).toStrictEqual(own(third, { startup: true }, {}));
      expect([sighted(claude), sighted(agy)]).toStrictEqual(before);
    });

    // [LAW:verifiable-goals] A session an agent has left belongs to no
    // launch: the agent that resumes it, launched or not, is the one in it,
    // and the exit of the agent that left it does not retire it.
    test.each([
      ["a launched Claude Code", true],
      ["a Claude Code nobody launched", false],
    ])(
      "a session Claude Code left, resumed by %s, outlives Claude Code's exit",
      async (_resumer, launched) => {
        const releases = await sideBySide();
        const resumer = sideOf({
          agent: startableAgentOf("claude-code")!,
          pid: AGENT_PID + 100,
          launchId: "launch-third",
          cwd: path.join(elsewhere, "third"),
          pane: "%3",
          hookOf: hookData,
        });
        probe.start(resumer.pid, "Mon Dec 14 10:00:02 2026");
        if (launched) await born(resumer);
        const cleared = sid("claude-cleared");
        expect(
          (
            await tick({
              ...claude,
              session: cleared,
              hook: hookData(cleared, claude.cwd),
            })
          ).ok,
        ).toBe(true);
        const resumed: Side = {
          ...resumer,
          session: claude.session,
          hook: hookData(claude.session, resumer.cwd),
          env: launched ? resumer.env : inPane(resumer.pane, envOf(undefined)),
        };
        expect((await tick(resumed)).ok).toBe(true);
        const before = sighted(resumed);
        const standing = await sessions();
        probe.end(claude.pid);
        releases.claude();
        await eventually(
          async () =>
            (await statsOf(daemon.daemon)).launches === (launched ? 2 : 1),
          "Claude Code's launch ended",
        );
        await eventually(
          async () => (await sessions()) === standing - 1,
          "the session Claude Code was in retired",
        );
        expect((await tick(resumed)).ok).toBe(true);
        expect(await sessions()).toBe(standing - 1);
        expect(sighted(resumed)).toStrictEqual([
          ...before,
          ...own(resumed, {}),
        ]);
      },
    );
  });
});
