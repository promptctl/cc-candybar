// [LAW:verifiable-goals] An agent candybar started, as the daemon holds it:
// its session is known from the launch alone, before the agent reports; it
// ends the moment its launcher's connection closes on an agent that is gone,
// however a bar still watches it, and a late tick from that agent brings
// nothing back; a launcher that dies while its agent runs on leaves the
// session to end by silence like any other.

import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  renderRequestOf,
  type RenderAsk,
} from "../../scripts/lib/daemon/requests";
import { sessionOfProcess } from "../../src/agents/launch";
import { startableAgentOf } from "../../src/agents/registry";
import type { TmuxHint } from "../../src/tmux-hint";
import {
  classifyInbound,
  LAUNCH_HELD,
  PROTOCOL_VERSION,
  type LaunchRequest,
  type Response,
} from "../../src/daemon/foundations/protocol";
import { environmentKey } from "../../src/daemon/foundations/session-env";
import type { HandledRequest } from "../../src/daemon/reply";
import { inProcessRenderer } from "../../src/in-process-renderer";
import type { Notification } from "../../src/renderer-interface/interface";
import { fakeProbe, type FakeProbe } from "../../src/proc/process-probe-fake";
import { TAKEN } from "../../src/daemon/foundations/delivery";
import { renderBody } from "../helpers/daemon-e2e";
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
  let probe: FakeProbe;
  let daemon: ReturnType<typeof startDaemon>;
  let clock: ReturnType<typeof caseClock>;
  let contexts: Extract<Notification, { kind: "context" }>[];
  let detached: unknown[];
  const caseClock = () => heldClock(new Date(), reportingClock);

  beforeEach(() => {
    const isolated = prepareIsolatedDaemonEnv("cc-candybar-launch");
    projectDir = mkdtempSync(path.join(os.tmpdir(), "cc-candybar-launch-"));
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
  });

  const handled = (req: unknown): Promise<HandledRequest> =>
    daemon.daemon.handle(
      classifyInbound(req),
      () => false,
      daemon.daemon.stats.accept(),
      () => false,
    );

  const birth = (
    sessionId: string,
    pid = AGENT_PID,
    agent = "claude-code",
    env = envOf(LAUNCH),
  ): LaunchRequest => ({
    v: PROTOCOL_VERSION,
    kind: "launch",
    agent,
    pid,
    launchId: LAUNCH,
    launched: {
      kind: "birth",
      sessionId,
      cwd: projectDir,
      addedDirs: [],
      env,
      envKey: environmentKey(env),
    },
  });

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

  // The agent's own statusline tick, sent from process `pid` of the agent
  // the launch `launch` started (null: an agent no launch started).
  const report = async (
    sessionId: string,
    pid: number,
    launch: string | null = LAUNCH,
  ): Promise<Response> => {
    const answered = await handled(
      renderRequestOf(
        renderBody(sessionId, projectDir, {
          parentPid: pid,
          env: envOf(launch ?? undefined),
        }),
      ),
    );
    if (answered.kind !== "reply") throw new Error("expected a reply");
    answered.settled(TAKEN);
    return answered.resp;
  };

  const sessions = async (): Promise<number> =>
    (await statsOf(daemon.daemon)).collector.sessions;

  // [LAW:no-ambient-temporal-coupling] A launch acknowledges its hold
  // before its sighting finishes. Join the work it detached even when
  // the birth came behind the report and there's no notice to wait for.
  const sightBirth = async (session: string) => {
    const start = detached.length;
    await launch(birth(session));
    await Promise.all(detached.slice(start));
  };

  const notices = (session: string) =>
    contexts
      .filter(({ context }) => context.sighting.sessionId === session)
      .map(({ context, worldState: _world, kind: _kind, ...offer }) => ({
        conversation: context.sighting.conversation,
        ...offer,
      }));

  test("startup is offered once at birth, before the first report", async () => {
    const session = sid("birth-first");
    probe.start(AGENT_PID, "Mon Dec 14 10:00:00 2026");
    await sightBirth(session);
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
    await sightBirth(session);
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

  test("ends the session its agent came to after its birth, from a process other than the one launched", async () => {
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
      async () => (await sessions()) === 0,
      "both sessions retired",
    );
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
      birth(
        sid("unnamed"),
        AGENT_PID,
        "claude-code",
        envOf(LAUNCH, { CC_CANDYBAR_NAME: "../not a renderer" }),
      ),
    );
    expect(held.kind).toBe("launch");
    expect((await statsOf(daemon.daemon)).launches).toBe(1);
    await daemon.stop();
    expect(readFileSync(daemon.log, "utf8")).toContain("CC_CANDYBAR_NAME");
  });

  test("is refused when its frame names an agent candybar cannot start, or a session its agent would not be born as", async () => {
    probe.start(AGENT_PID, "Mon Dec 14 10:00:00 2026");
    expect(
      JSON.stringify(await refusal(birth(sid("x"), AGENT_PID, "nosuch"))),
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
        await refusal(birth("not-its-name", AGENT_PID, "antigravity")),
      ),
    ).toContain("names session");
    // Its agent's environment names another launch, so its reports would
    // never reach it.
    expect(
      JSON.stringify(
        await refusal(
          birth(sid("z"), AGENT_PID, "claude-code", envOf("another")),
        ),
      ),
    ).toContain("names launch another");
    expect(await sessions()).toBe(0);
  });

  // [LAW:verifiable-goals] Agents of different kinds launched from the bar
  // at once, each in its own pane and project: each bar sights its own
  // session from birth, each agent's reports reach only its own, and one
  // agent's exit retires only its own while another launch can still join.
  describe("beside another launched agent's", () => {
    const AGY_PID = 5353;
    const pane = (id: string): TmuxHint => ({
      socket: "/tmp/tmux-side/default",
      server: 777,
      pane: id,
      truecolor: null,
    });
    let otherDir: string;
    beforeEach(() => {
      otherDir = mkdtempSync(path.join(os.tmpdir(), "cc-candybar-beside-"));
    });
    afterEach(() => rmSync(otherDir, { recursive: true, force: true }));

    // Each agent's side: its launch, its process, the project it started
    // in and the pane its window opened.
    interface Side {
      readonly agent: string;
      readonly pid: number;
      readonly launchId: string;
      readonly session: string;
      readonly dir: string;
      readonly pane: TmuxHint;
    }
    const envIn = (side: Side) => inPane(side.pane, envOf(side.launchId));
    const bornAs = (side: Side): LaunchRequest => {
      const env = envIn(side);
      return {
        v: PROTOCOL_VERSION,
        kind: "launch",
        agent: side.agent,
        pid: side.pid,
        launchId: side.launchId,
        launched: {
          kind: "birth",
          sessionId: side.session,
          cwd: side.dir,
          addedDirs: [],
          env,
          envKey: environmentKey(env),
        },
      };
    };
    // Antigravity CLI names the session its process until a conversation
    // starts, so its tick before one carries no id of its own.
    const agyBirth = startableAgentOf("antigravity")!.launchable.launch.birth;
    if (agyBirth.by !== "process")
      throw new Error("Antigravity CLI is no longer born as its process");
    const agyHook = (dir: string) =>
      ({
        product: "antigravity",
        session_id: "",
        transcript_path: "",
        model: { id: "gemini-test", display_name: "Gemini Test" },
        cwd: dir,
        workspace: { current_dir: dir, project_dir: dir, added_dirs: [] },
      }) as unknown as RenderAsk["hookData"];
    const tick = async (side: Side): Promise<Response> => {
      const answered = await handled(
        renderRequestOf(
          side.agent === "antigravity"
            ? {
                hookData: agyHook(side.dir),
                args: [],
                cwd: side.dir,
                env: envIn(side),
                parentPid: side.pid,
              }
            : renderBody(side.session, side.dir, {
                parentPid: side.pid,
                env: envOf(side.launchId),
                tmux: side.pane,
              }),
        ),
      );
      if (answered.kind !== "reply") throw new Error("expected a reply");
      answered.settled(TAKEN);
      return answered.resp;
    };
    // What each bar was given of its session: the facts every one of its
    // sightings carried, which must be its own and no other's.
    const sighted = (side: Side) =>
      new Set(
        contexts
          .filter(({ context }) => context.sighting.sessionId === side.session)
          .map(({ context: { sighting } }) =>
            JSON.stringify({
              agent: sighting.agent,
              pid: sighting.pid,
              pane: sighting.pane?.paneId,
              dir: sighting.workspace.projectDir,
            }),
          ),
      );
    const own = (side: Side) =>
      new Set([
        JSON.stringify({
          agent: side.agent,
          pid: side.pid,
          pane: side.pane.pane,
          dir: side.dir,
        }),
      ]);

    let claude: Side;
    let agy: Side;
    beforeEach(() => {
      claude = {
        agent: "claude-code",
        pid: AGENT_PID,
        launchId: "launch-claude",
        session: sid("claude-beside"),
        dir: projectDir,
        pane: pane("%1"),
      };
      agy = {
        agent: "antigravity",
        pid: AGY_PID,
        launchId: "launch-agy",
        session: sessionOfProcess(agyBirth.prefix, AGY_PID),
        dir: otherDir,
        pane: pane("%2"),
      };
      probe.start(AGENT_PID, "Mon Dec 14 10:00:00 2026");
      probe.start(AGY_PID, "Mon Dec 14 10:00:01 2026");
    });

    const sideBySide = async () => {
      const start = detached.length;
      const closeClaude = await launch(bornAs(claude));
      await launch(bornAs(agy));
      await Promise.all(detached.slice(start));
      expect((await tick(claude)).ok).toBe(true);
      expect((await tick(agy)).ok).toBe(true);
      return closeClaude;
    };

    test("each bar sights its own agent's process, pane and project, from birth on", async () => {
      await sideBySide();
      const stats = await statsOf(daemon.daemon);
      expect(stats.launches).toBe(2);
      expect(stats.collector.sessions).toBe(2);
      expect(sighted(claude)).toEqual(own(claude));
      expect(sighted(agy)).toEqual(own(agy));
    });

    test("one agent's exit retires only its own session, and the other's bar goes on as it was", async () => {
      const closeClaude = await sideBySide();
      probe.end(AGENT_PID);
      closeClaude();
      await eventually(
        async () => (await sessions()) === 1,
        "the exited agent's session retired",
      );
      expect((await statsOf(daemon.daemon)).launches).toBe(1);
      expect(JSON.stringify(await tick(claude))).toContain(
        "whose agent has exited",
      );
      expect((await tick(agy)).ok).toBe(true);
      expect(await sessions()).toBe(1);
      expect(sighted(agy)).toEqual(own(agy));
    });

    test("another launch made while they run is sighted as its own, and disturbs neither", async () => {
      await sideBySide();
      const third: Side = {
        ...claude,
        pid: AGENT_PID + 100,
        launchId: "launch-third",
        session: sid("third-beside"),
        pane: pane("%3"),
      };
      probe.start(third.pid, "Mon Dec 14 10:00:02 2026");
      const start = detached.length;
      await launch(bornAs(third));
      await Promise.all(detached.slice(start));
      expect((await tick(third)).ok).toBe(true);
      const stats = await statsOf(daemon.daemon);
      expect(stats.launches).toBe(3);
      expect(stats.collector.sessions).toBe(3);
      expect(sighted(third)).toEqual(own(third));
      expect(sighted(claude)).toEqual(own(claude));
      expect(sighted(agy)).toEqual(own(agy));
    });
  });
});
