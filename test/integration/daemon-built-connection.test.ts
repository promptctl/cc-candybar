import { daemonPaths } from "../../src/daemon/paths";
import { logLines, MAX_BYTES } from "../../src/daemon/log";
import { HOST } from "../../scripts/lib/host";
import {
  reportingClock,
  type ReportingClock,
} from "../../src/daemon/task-throws";
import { decodeAnsi } from "@promptctl/rich-js";
// [LAW:verifiable-goals] A connection to a daemon built in this jest worker, over
// a stream with no socket: its own handling answers a render, feeds a subscriber
// and reaches the exit it was built with. A connection to a stand-in daemon is the
// other half (test/integration/daemon-connection.test.ts).

import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { type Monotonic, type Timekeeper } from "../../src/time";
import { daemonClock } from "../../src/host";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import {
  PROTOCOL_VERSION,
  parseResponse,
  type ReaderRenderRequest,
  type Request,
  type Response,
} from "../../src/daemon/foundations/protocol";
import { handleConnection } from "../../src/daemon/connection";
import type { HandledRequest } from "../../src/daemon/reply";
import { REQUEST_TIMEOUT_MS } from "../../src/daemon/foundations/request-deadline";
import { inProcessRenderer } from "../../src/in-process-renderer";
import type { LinkOwner } from "../../src/daemon/renderer-process";
import { textOf } from "../../src/render/frame";
import { asyncCheckoutFiles } from "../../src/utils/git-root";
import { instantAt } from "../../src/utils/instant";
import {
  DAEMON_EVENT_HOLD_S,
  type HeldEvent,
} from "../../src/utils/event-hold";
import {
  hookData,
  landedLog,
  render,
  renderBody,
} from "../helpers/daemon-e2e";
import { loggedLines } from "../helpers/logged-lines";
import { renderEventsOf } from "../../scripts/lib/daemon/log";
import { heldClock, type HeldClock } from "../helpers/held-clock";
import {
  startDaemon,
  statsOf,
  type InWorkerDaemon,
} from "../helpers/in-worker-daemon";
import { memoryConnection } from "../helpers/memory-connection";
import { openedOn, type Opened } from "../helpers/opened-connection";
import {
  eventOf,
  field,
  landedEvents,
  only,
} from "../helpers/request-event";
import { hearingEvents, holdable } from "../helpers/renderers";
import { fakeLauncher } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { eventually, testChanges } from "../helpers/test-end";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import { rendererPanelOf } from "../../src/daemon/foundations/stats-snapshot";
import { hungUpBefore, failedBecause, TAKEN } from "../../src/daemon/foundations/delivery";
import { mainChain } from "../helpers/transcript-records";
import { renderRequestOf } from "../../scripts/lib/daemon/requests";

jest.setTimeout(30_000);

// [LAW:no-ambient-temporal-coupling] A request draws once from the world state
// the daemon holds. A session's loaded values (its cost, its transcript's
// counts) land only as the held clock runs the timers their loads wait on, so a
// case whose frame shows them lets those loads land before it asks.
const LOADS_MS = 5_000;

const SUBSCRIBE: Request = {
  v: PROTOCOL_VERSION,
  kind: "subscribe",
  sessionId: "a-session",
  lane: "statusline",
};

describe("a connection to a daemon built in this worker", () => {
  let root: string;
  let projectDir: string;
  let config: string;
  let paneConfig: string;
  // A session has one renderer: the sessions these tests follow in a tmux
  // pane render by a config choosing it, the rest by one choosing the juiced
  // statusline.
  const PANE_SESSIONS = new Set([
    "pane-warning",
    "connection-pane-hangup",
    "draw-b",
  ]);
  const configOf = (sessionId: string): string =>
    PANE_SESSIONS.has(sessionId) ? paneConfig : config;
  let started: InWorkerDaemon | null = null;
  const exit = jest.fn();

  const start = (clock: ReportingClock = daemonClock()): InWorkerDaemon => {
    started = startDaemon(process.env, { clock, exit });
    return started;
  };

  const renderRequest = (
    sessionId: string,
    deadline: number | undefined,
    cost = 0,
  ): ReaderRenderRequest => {
    const body = renderBody(
      sessionId,
      projectDir,
      { termCols: 200, termRows: 40 },
      ["cc-candybar", "--config", configOf(sessionId)],
    );
    return {
      ...renderRequestOf({
        ...body,
        hookData: {
          ...hookData(sessionId, projectDir),
          // Claude Code sends the cost section whole; the case varies its total.
          cost: {
            total_cost_usd: cost,
            total_duration_ms: 0,
            total_api_duration_ms: 0,
            total_lines_added: 0,
            total_lines_removed: 0,
          },
        },
      }),
      deadline,
    };
  };

  const answered = async (opened: Opened): Promise<Response> => {
    await opened.waitFor(() => opened.received.length > 0, "the connection's answer");
    return opened.received[0]!;
  };

  const drawn = (response: Response): string => {
    if (!response.ok || !("output" in response))
      throw new Error(`expected a drawn frame: ${JSON.stringify(response)}`);
    return decodeAnsi(response.output).plain;
  };

  // [LAW:no-ambient-temporal-coupling] A feed draws without waiting for a
  // value still loading (the mark's cost, from the session's usage), and draws
  // again when it lands, so what a case reads is the frame that shows `text`,
  // not whichever frame came first.
  const showing = async (opened: Opened, text: string): Promise<string> => {
    const frames = () => opened.received.map(drawn);
    let shown: string | undefined;
    await opened.waitFor(
      () =>
        (shown = frames().find((frame) => frame.includes(text))) !== undefined,
      () => `a frame showing "${text}"; received:\n${frames().join("\n")}`,
    );
    return shown!;
  };

  // [LAW:no-ambient-temporal-coupling] The backstop here is the real one, and a
  // cold first render on a loaded runner outlasts it, so a render goes through
  // the helper that asks again on TIMEOUT.
  const rendered = async (
    daemon: InWorkerDaemon,
    sessionId: string,
  ): Promise<string> =>
    textOf(
      await render(
        daemon,
        sessionId,
        projectDir,
        { termCols: 200, termRows: 40 },
        ["cc-candybar", "--config", configOf(sessionId)],
      ),
    );

  beforeAll(() => {
    root = mkdtempSync(path.join(os.tmpdir(), "cc-candybar-connection-"));
    projectDir = root;
    const barOf = (renderer: string) =>
      `{ globals: { renderer: "${renderer}", tmuxTransitions: false }, segments: { mark: { template: 'a drawn mark {{ .session.cost }}' } }, root: { h: ['mark'] } }`;
    config = path.join(root, "bar.json5");
    writeFileSync(config, barOf("juiced"));
    paneConfig = path.join(root, "pane.json5");
    writeFileSync(paneConfig, barOf("tmux"));
  });

  afterEach(async () => {
    await started?.stop();
    started = null;
    exit.mockClear();
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("a render is answered by the daemon's own handling", async () => {
    const session = "connection-render";
    expect(await rendered(start(), session)).toContain("a drawn mark");
    const events = await landedEvents(process.env, session, 1);
    const published = events[events.length - 1]!;
    expect(field(published, "prompts")).toBe("-");
    expect(field(published, "nonPrompts")).toBe("-");
  });

  test("a render draws the prompt counts folded from its transcript", async () => {
    const clock = heldClock(new Date(), reportingClock);
    const session = "connection-counted";
    const transcript = path.join(root, "counted.jsonl");
    const countedConfig = path.join(root, "counted.json5");
    writeFileSync(
      countedConfig,
      `{ globals: { renderer: "juiced" }, segments: { msgs: { template: 'prompts {{ .metrics.messageCount }}' } }, root: { h: ['msgs'] } }`,
    );
    writeFileSync(
      transcript,
      [
        { origin: { kind: "human" }, content: "go" },
        { isMeta: true as const, content: "Please continue" },
        {
          origin: { kind: "task-notification" },
          content: "<task-notification>done</task-notification>",
        },
      ]
        .map((record, i) =>
          mainChain.user({
            at: new Date(clock.now() - 3000 + i * 1000),
            ...record,
          }),
        )
        .join(""),
    );
    const running = start(clock);
    // Each ask states its deadline from the clock as it is sent, since a settle
    // may carry the clock past the one a fixed ask would have stated.
    const ask = () => {
      const req = renderRequest(session, clock.now() + 2_000);
      return {
        ...req,
        args: ["cc-candybar", "--config", countedConfig],
        hookData: { ...req.hookData, transcript_path: transcript },
      };
    };
    // The transcript's fold lands on real I/O, and a draw reads the state as it
    // stands, so the case asks until the state holds the counts.
    await eventually(async () => {
      await clock.settle(LOADS_MS);
      const probe = openedOn(running.connect());
      probe.send(ask());
      return drawn(await answered(probe)).includes("prompts 1");
    }, "the transcript's prompt counts in the world state");
    const counted = openedOn(running.connect());
    counted.send(ask());
    expect(drawn(await answered(counted))).toContain("prompts 1");
  });

  test("a subscribe receives the frames the daemon draws", async () => {
    const running = start();
    await rendered(running, "connection-feed");

    const feed = openedOn(running.connect());
    feed.send({
      ...SUBSCRIBE,
      sessionId: "connection-feed",
      lane: "statusline",
    } as Request);
    await showing(feed, "a drawn mark");
    expect(running.daemon.stats.inFlight).toBe(0);
    feed.client.destroy();
  });

  function daemonWithWarning() {
    let owner: LinkOwner | undefined;
    let observed: HeldEvent | null = null;
    let standingReads = 0;
    const inProcess = inProcessRenderer((real) =>
      hearingEvents(real, ({ event }) => {
        if (event.kind === "context" && event.worldState.session === "observe")
          observed =
            event.worldState.daemon.held.find(
              ({ kind }) => kind === "renderer-ended",
            )?.event ?? null;
      }),
    );
    const running = startDaemon(process.env, {
      launcher: (own) => {
        const { launcher } = fakeLauncher(systemTimekeeper, own);
        return {
          ...launcher,
          standing: () => {
            standingReads++;
            return launcher.standing();
          },
        };
      },
      renderer: (prepared) => ({
        start: (link) => {
          owner = link;
          return inProcess(prepared).start(link);
        },
      }),
    });
    started = running;
    const link = owner;
    if (link === undefined)
      throw new Error("the daemon did not attach a renderer");
    const warning = {
      text: "the renderer stopped",
      at: instantAt(running.daemon.clock),
      answered: false,
    };
    const reply = async (session = "warning-draw") => {
      const result = await running.daemon.reply(
        renderRequest(session, undefined),
        () => false,
        running.daemon.stats.accept(),
        () => false,
      );
      expect(drawn(result.resp)).not.toBe("");
      return result;
    };
    const held = async () => {
      const check = await reply("observe");
      check.settled(hungUpBefore("the client left"));
      return observed;
    };
    return {
      running,
      reply,
      held,
      report: () => link.ended(warning),
      replace: () => link.start(),
      standingReads: () => standingReads,
    };
  }

  test("a confirmed ordinary reply answers its daemon event across replacement and only for that occurrence", async () => {
    const { running, reply, held, report, replace } = daemonWithWarning();
    report();
    const first = await reply();
    expect(drawn(first.resp)).toMatch(/⚠\s+1/);
    await replace();
    expect(await held()).toMatchObject({ revision: 1, answered: false });
    first.settled(TAKEN);
    expect(await held()).toMatchObject({ revision: 1, answered: true });

    report();
    const dropped = await reply();
    dropped.settled(hungUpBefore("the client left"));
    expect(await held()).toMatchObject({ revision: 2, answered: false });
    const older = await reply();
    report();
    older.settled(TAKEN);
    expect(await held()).toMatchObject({ revision: 3, answered: false });

    // [LAW:no-ambient-temporal-coupling] The connection confirms its reply
    // once the answer has flushed, which may be after its client read it, so
    // the case waits for the confirmation itself.
    await rendered(running, "warning-draw");
    await eventually(
      async () => (await held())?.answered === true,
      "the delivered reply's answer of the third report",
    );
    expect(await held()).toMatchObject({ revision: 3, answered: true });
  });

  test.each(["before subscription", "after a clean offer"] as const)(
    "only the warning frame's completed pane write answers a warning reported %s",
    async (order) => {
      const { running, reply, held, report } = daemonWithWarning();
      const sid = "pane-warning";
      if (order === "before subscription") report();
      const initial = await reply(sid);
      initial.settled(failedBecause("setup did not display the reply"));
      const { daemonEnd, client } = memoryConnection();
      const feed = openedOn(client);
      const changes = testChanges();
      type PaneFrame = "clean" | "warning";
      const offered = new Set<PaneFrame>();
      const flushed = new Set<PaneFrame>();
      let refusal: string | undefined;
      const waitFor = (condition: () => boolean, what: string) =>
        changes.waitFor(() => {
          if (refusal !== undefined) throw new Error(refusal);
          return condition();
        }, what);
      const warningIn = (text: string) => /⚠\s+1/.test(text);
      // [LAW:no-ambient-temporal-coupling] Hold the actual socket callback.
      // newestWins flushes its pending write after completing the active one,
      // so corking again inside the clean receipt releases just that frame.
      daemonEnd.cork();
      handleConnection(
        {
          ...running.daemon,
          // A stalled test runner cannot expire the socket before it reads the subscription.
          clock: heldClock(new Date(), reportingClock),
          subscribe: (session, subscriber) => running.daemon.subscribe(session, {
            ...subscriber,
            frame(json, done) {
              const frame = warningIn(drawn(parseResponse(JSON.parse(json)))) ? "warning" : "clean";
              subscriber.frame(json, (delivered) => {
                if (delivered && frame === "clean" && !flushed.has(frame) &&
                    order === "after a clean offer") {
                  daemonEnd.cork();
                }
                done(delivered);
                if (delivered) flushed.add(frame);
                changes.notify();
              });
              offered.add(frame);
              changes.notify();
            },
            refused(response) {
              refusal = response.error;
              subscriber.refused(response);
              changes.notify();
            },
          }),
        },
        daemonEnd,
      );

      const occurrence = { text: "the renderer stopped", revision: 1 };
      try {
        feed.send({ ...SUBSCRIBE, sessionId: sid, lane: "pane" } as Request);
        if (order === "after a clean offer") {
          await waitFor(() => offered.has("clean"), "a clean pane frame queued for the socket");
          report();
        }
        await waitFor(() => offered.has("warning"), "the warning frame queued for the pane");
        expect(await held()).toMatchObject({ ...occurrence, answered: false });
        if (order === "after a clean offer") {
          daemonEnd.uncork();
          await waitFor(() => flushed.has("clean"), "the earlier pane write completing");
          expect(flushed.has("warning")).toBe(false);
          expect(await held()).toMatchObject({ ...occurrence, answered: false });
        }
        daemonEnd.uncork();
        await waitFor(() => flushed.has("warning"), "the warning pane write completing");
        await feed.waitFor(
          () => feed.received.some((answer) => warningIn(drawn(answer))),
          "the warning reaching the pane client",
        );
        expect(await held()).toMatchObject({ ...occurrence, answered: true });
      } finally {
        client.destroy();
      }
    },
  );

  test("an already answered event stays visible without rereading daemon warnings", async () => {
    const { reply, report, standingReads } = daemonWithWarning();
    report();
    const first = await reply();
    const concurrent = await reply();
    expect(drawn(first.resp)).toMatch(/⚠\s+1/);
    const before = standingReads();
    first.settled(TAKEN);
    expect(standingReads()).toBe(before + 1);
    concurrent.settled(TAKEN);
    expect(standingReads()).toBe(before + 1);

    const insideHold = await reply();
    expect(drawn(insideHold.resp)).toMatch(/⚠\s+1/);
    insideHold.settled(TAKEN);
    expect(standingReads()).toBe(before + 1);
  });

  test("a task's throw draws on every bar, once per task; what follows while it is held is counted, and its hold's end shows the latest with the count", async () => {
    const clock = heldClock(new Date(), reportingClock);
    // Thrown before the daemon exists: the inbox holds it for the daemon.
    clock.throws.report("daemon boot", new Error("too early"), clock.now());
    const running = startDaemon(process.env, { clock });
    started = running;
    const reply = async (session: string) => {
      const result = await running.daemon.reply(
        renderRequest(session, undefined),
        () => false,
        running.daemon.stats.accept(),
        () => false,
      );
      result.settled(TAKEN);
      return drawn(result.resp);
    };
    const sweepLines = (count: number) =>
      loggedLines(
        process.env,
        (lines) =>
          lines.filter((line) => line.includes("[error] session sweep threw")),
        (picked) => picked.length >= count,
        "the sweep's throws logged",
      );
    expect(await reply("task-throw-a")).toMatch(/⚠\s+1/);

    clock.throws.report("session sweep", new Error("it broke"), clock.now());
    expect(await reply("task-throw-a")).toMatch(/⚠\s+2/);
    // While it is held, a throw is counted, whatever it says.
    clock.throws.report("session sweep", new Error("it broke"), clock.now());
    clock.throws.report(
      "session sweep",
      new Error("it broke again"),
      clock.now(),
    );
    expect(await reply("task-throw-b")).toMatch(/⚠\s+2/);
    expect(running.daemon.stats.tasksThrew).toBe(4);

    // Its hold ends with throws counted: the latest is held, and logged once
    // with their count. The boot's, answered with nothing since, leaves.
    clock.advance(DAEMON_EVENT_HOLD_S * 1000);
    expect(await sweepLines(2)).toEqual([
      expect.stringMatching(/session sweep threw: Error: it broke$/),
      expect.stringMatching(
        /session sweep threw 2 more times: Error: it broke again$/,
      ),
    ]);
    expect(await reply("task-throw-a")).toMatch(/⚠\s+1/);

    // With nothing counted since, the next hold's end lets it go.
    clock.advance(DAEMON_EVENT_HOLD_S * 1000);
    expect(await reply("task-throw-a")).not.toMatch(/⚠/);
  });

  test("a valid pane subscribe leaves no follower when its peer departs", async () => {
    const clock = heldClock(new Date(), reportingClock);
    const running = start(clock);
    const daemon = running.daemon;
    const sessionId = "connection-pane-hangup";
    const request: Request = { ...SUBSCRIBE, sessionId, lane: "pane" };
    await rendered(running, sessionId);
    const { daemonEnd, client } = memoryConnection();
    const read = Promise.withResolvers<HandledRequest>();
    const release = Promise.withResolvers<void>();
    // Hold the real parser's reply where the connection will act on it, so
    // the daemon has read the frame but the peer can close before admission.
    handleConnection(
      {
        ...daemon,
        handle: async (...args) => {
          const reply = daemon.handle(...args);
          reply.then(read.resolve, read.reject);
          await release.promise;
          return reply;
        },
      },
      daemonEnd,
    );
    const leaving = openedOn(client);
    let live: Opened | undefined;
    try {
      leaving.send(request);
      expect(await read.promise).toEqual({
        kind: "subscribe",
        sessionId,
        lane: "pane",
        owner: null,
      });
      const peerClosed = once(daemonEnd, "close");
      leaving.client.destroy();
      await peerClosed;
      release.resolve();
      await clock.settle(0);
      expect((await statsOf(daemon)).frameFeeds).toMatchObject({
        feeds: 0,
        subscribers: 0,
      });

      live = openedOn(running.connect());
      live.send(request);
      await clock.settle(0);
      await showing(live, "a drawn mark");
      expect((await statsOf(daemon)).frameFeeds).toMatchObject({
        feeds: 1,
        subscribers: 1,
      });
      live.client.destroy();
      await clock.settle(0);
      expect((await statsOf(daemon)).frameFeeds).toMatchObject({
        feeds: 0,
        subscribers: 0,
      });
    } finally {
      release.resolve();
      leaving.client.destroy();
      live?.client.destroy();
    }
  });

  test("a Claude Code instance's observation over HTTP reaches the daemon's registry", async () => {
    const daemon = start();
    // One HTTP request per connection, as the plugin's fetch sends it.
    const observe = async (body: object): Promise<string> => {
      const client = daemon.connect();
      let text = "";
      client.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
      const json = JSON.stringify(body);
      client.write(
        `POST /claude/observation HTTP/1.1\r\nContent-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`,
      );
      await once(client, "end");
      return text.split("\r\n\r\n")[1]!;
    };
    const said = { kind: "present", focus: "blurred", conversation: "c" };
    expect(await observe({ pid: 77, copy: "c1", seq: 2, said })).toBe(
      JSON.stringify({ ok: true, observed: "taken" }),
    );
    expect(await observe({ pid: 77, copy: "c1", seq: 1, said })).toBe(
      JSON.stringify({ ok: true, observed: "late" }),
    );
  });

  test("a shutdown request reaches the exit the daemon was built with", async () => {
    const opened = openedOn(start().connect());
    opened.send({ v: PROTOCOL_VERSION, kind: "shutdown" });
    await eventually(() => exit.mock.calls.length > 0, "the daemon's exit");
    expect(exit).toHaveBeenCalledWith(0);
    expect(opened.received).toEqual([{ ok: true, output: "" }]);
  });

  test("how long a render queued reads from its accept on the daemon's clock", async () => {
    let monotonic = 1_000_000;
    const at = new Date();
    const opened = openedOn(
      start({
        ...daemonClock(),
        now: () => at.getTime(),
        monotonic: () => monotonic as Monotonic,
      }).connect(),
    );
    monotonic += 500;
    opened.send(renderRequest("connection-clock", at.getTime() + 2_000));

    // The attempt still records its queue time after its reply budget ends.
    const [event] = await loggedLines(
      process.env,
      (lines) => renderEventsOf(lines, "connection-clock"),
      (events) => events.length > 0,
      "the render event of connection-clock",
    );
    expect(event).toContain(" queued=500ms ");
  });

  // A render's reply from the daemon's own handling on a held clock, so no
  // backstop runs; `clientLeft` says whether its client hung up meanwhile.
  const answeredBy = async (
    running: InWorkerDaemon,
    clock: HeldClock,
    sessionId: string,
    clientLeft = false,
  ): Promise<Response> => {
    const { resp, settled } = await running.daemon.reply(
      renderRequest(sessionId, clock.now() + 2_000),
      () => false,
      running.daemon.stats.accept(),
      () => clientLeft,
    );
    settled(clientLeft ? hungUpBefore("the client left") : TAKEN);
    return resp;
  };

  // [LAW:verifiable-goals] With nothing wrong, a session's renders after its
  // first write nothing to the log, and the stats still count every one of
  // them with its time.
  test("renders that went plainly write no event, and each is counted with its time", async () => {
    const clock = heldClock(new Date(), reportingClock);
    const running = start(clock);
    const session = "plain-renders";
    // The first render writes the session's one event, and loads its sources.
    await answeredBy(running, clock, session);
    await clock.settle(LOADS_MS);
    const before = (await statsOf(running.daemon)).requests;
    for (let i = 0; i < 4; i++)
      expect(drawn(await answeredBy(running, clock, session))).toContain(
        "a drawn mark",
      );
    const after = (await statsOf(running.daemon)).requests;
    expect(after.total - before.total).toBe(4);
    expect(after.took.count - before.took.count).toBe(4);
    expect(after.plain - before.plain).toBe(4);
    const written = renderEventsOf(
      await landedLog(running, projectDir),
      session,
    );
    expect(written).toHaveLength(1);
  });

  test("a render whose client hung up writes its event, however plainly it drew", async () => {
    const clock = heldClock(new Date(), reportingClock);
    const running = start(clock);
    const session = "left-render";
    await answeredBy(running, clock, session);
    await clock.settle(LOADS_MS);
    expect(await answeredBy(running, clock, session, true)).toMatchObject({
      ok: false,
      error: "the statusline reply has no recipient",
    });
    await answeredBy(running, clock, session);
    const written = renderEventsOf(
      await landedLog(running, projectDir),
      session,
    ).map(eventOf);
    // The first render's, the one whose client left, and none for the plain
    // render after it.
    expect(written.map((event) => field(event, "clientLeft"))).toEqual([
      "N",
      "Y",
    ]);
  });

  test("a confirmed session answers past another session's blocked renderer turn", async () => {
    const clock = heldClock(new Date(), reportingClock);
    const calls: string[] = [];
    const blocked = Promise.withResolvers<() => void>();
    const renderer = inProcessRenderer((real) => {
      const gate = holdable(real);
      return hearingEvents(gate.renderer, ({ event }) => {
        calls.push(event.kind);
        if (
          event.kind === "request" &&
          event.context.sighting.sessionId === "busy"
        ) {
          blocked.resolve(gate.hold());
        }
      });
    });
    const running = startDaemon(process.env, { clock, renderer });
    started = running;
    await answeredBy(running, clock, "idle");
    await clock.settle(LOADS_MS);
    const visible = drawn(await answeredBy(running, clock, "idle"));
    await clock.settle(0);
    const busy = answeredBy(running, clock, "busy");
    const release = await blocked.promise;
    calls.length = 0;
    let answer: string | undefined;
    const poll = answeredBy(running, clock, "idle").then((reply) => {
      answer = drawn(reply);
    });
    try {
      // [LAW:verifiable-goals] Drain runnable work with the gate still shut.
      await clock.settle(1);
      expect(answer).toEqual(visible);
      expect(calls).toEqual([]);
    } finally {
      release();
      await Promise.all([busy, poll]);
    }
    const changed = await running.daemon.reply(
      renderRequest("idle", clock.now() + 2_000, 42),
      () => false,
      running.daemon.stats.accept(),
      () => false,
    );
    changed.settled(TAKEN);
    expect(drawn(changed.resp)).toContain("42");
    expect(calls).toContain("request");
  });

  // [LAW:verifiable-goals] Hold a real render at the renderer boundary so the
  // connection's backstop can win without blocking the process or waiting.
  // The held render is the session's second, which would have gone plainly
  // had its client taken it.
  test("a render that outlives its request timeout writes timedOut=Y, under the id its TIMEOUT carried", async () => {
    const clock = heldClock(new Date(), reportingClock);
    let holding = false;
    let entered = (): void => {};
    const drawing = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release = (): void => {};
    const renderer = inProcessRenderer((real) => {
      const held = holdable(real);
      return hearingEvents(held.renderer, ({ event }) => {
        if (event.kind === "request" && holding) {
          release = held.hold();
          entered();
        }
      });
    });
    const file = path.join(root, "rotation.log");
    const running = startDaemon(process.env, { clock, renderer, paths: { ...daemonPaths(HOST), pollMisses: file } });
    started = running;
    const opened = openedOn(running.connect());
    try {
      await answeredBy(running, clock, "ev-backstop");
      holding = true;
      expect(existsSync(file)).toBe(false);
      const seed = "x".repeat(MAX_BYTES - 1);
      writeFileSync(file, seed);
      for (const generation of [1, 2, 3]) writeFileSync(file + "." + generation, "older " + generation);
      opened.send(renderRequest("ev-backstop", clock.now() + 2_000, 2));
      await drawing;
      await clock.settle(REQUEST_TIMEOUT_MS + 1);
      const timeout = await answered(opened);
      if (timeout.ok || timeout.code !== "TIMEOUT")
        throw new Error(`expected a TIMEOUT: ${JSON.stringify(timeout)}`);
      release();

      const late = (await landedEvents(process.env, "ev-backstop", 2)).at(-1)!;
      expect(field(late, "outcome")).toBe("ok");
      expect(field(late, "timedOut")).toBe("Y");
      expect(field(late, "took")).toBe(`${REQUEST_TIMEOUT_MS + 1}ms`);
      expect(field(late, "req")).toBe(String(timeout.request));
      expect(opened.received).toHaveLength(1);
      const stats = openedOn(running.connect());
      stats.send({ v: PROTOCOL_VERSION, kind: "stats" });
      expect(await answered(stats)).toMatchObject({
        ok: true,
        stats: {
          renderers: [
            {
              name: DEFAULT_RENDERER_NAME,
              stats: { kind: "ok", value: { renderCache: { referenced: 0 } } },
            },
          ],
        },
      });
      await running.stop();
      const rolled = readFileSync(file + ".1", "utf8");
      const record = rolled.slice(seed.length).trim().split("\n");
      expect(record).toHaveLength(1);
      expect(JSON.parse(record[0]!.slice(record[0]!.indexOf("{")))).toMatchObject({
        id: timeout.request, session: "ev-backstop", reason: "timeout",
        own: [expect.objectContaining({ kind: "context" }), expect.objectContaining({ kind: "request", turnMs: REQUEST_TIMEOUT_MS + 1 })],
      });
      expect(readFileSync(file + ".3", "utf8")).toBe("older 2");
      expect(existsSync(file + ".4")).toBe(false);
    } finally {
      release();
    }
  });

  test("checkout time consumes the original deadline and appears in the missed poll", async () => {
    const clock = heldClock(new Date(), reportingClock);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const draws: string[] = [];
    const running = startDaemon(process.env, {
      clock,
      checkoutFiles: {
        ...asyncCheckoutFiles,
        async realpath(file) {
          entered.resolve();
          await release.promise;
          return asyncCheckoutFiles.realpath(file);
        },
      },
      renderer: inProcessRenderer((real) => hearingEvents(real, ({ event }) => {
        if (event.kind === "request") draws.push(event.context.sighting.sessionId);
      })),
    });
    started = running;
    const file = daemonPaths(HOST).pollMisses;
    const opened = openedOn(running.connect());
    opened.send(renderRequest("slow-checkout", clock.now() + 150));
    try {
      await entered.promise;
      await clock.settle(151);
    } finally {
      release.resolve();
    }
    // Past the client's deadline and still inside the socket backstop.
    expect(await answered(opened)).toMatchObject({ ok: false, code: "TIMEOUT" });
    await landedEvents(process.env, "slow-checkout", 1);
    await running.stop();
    expect(draws).toEqual([]);
    const line = logLines(file).at(-1)!;
    expect(JSON.parse(line.slice(line.indexOf("{")))).toMatchObject({
      session: "slow-checkout",
      reason: "timeout",
      preparation: expect.arrayContaining([
        expect.objectContaining({ stage: "checkout", elapsedMs: 151, threadCpuMs: null }),
      ]),
      mailboxes: [],
    });
  });

  test("an embedded client with no deadline can still take a draw", async () => {
    const clock = heldClock(new Date(), reportingClock);
    const entered = Promise.withResolvers<void>();
    let draws = 0;
    let release = () => {};
    const renderer = inProcessRenderer((real) => {
      const held = holdable(real);
      return hearingEvents(held.renderer, ({ event }) => {
        if (event.kind === "request") draws++;
        if (event.kind === "context") {
          release = held.hold();
          entered.resolve();
        }
      });
    });
    const running = startDaemon(process.env, { clock, renderer });
    started = running;
    const answer = running.daemon.reply(
      renderRequest("embedded", undefined, 17),
      () => false,
      running.daemon.stats.accept(),
      () => false,
    );
    try {
      await entered.promise;
      await clock.settle(REQUEST_TIMEOUT_MS + 1);
      release();
      await clock.settle(0);
      const { resp, settled } = await answer;
      settled(TAKEN);
      expect(draws).toBe(1);
      expect(drawn(resp).length).toBeGreaterThan(0);
    } finally {
      release();
    }
  });

  test.each([
    { cause: "the socket backstop", budget: 2_000, expiry: REQUEST_TIMEOUT_MS },
    { cause: "the client's deadline", budget: 100, expiry: 100 },
  ])(
    "drops abandoned draws at $cause and still updates the pane",
    async ({ budget, expiry }) => {
      const clock = heldClock(new Date(), reportingClock);
      const occupied = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const draws: string[] = [];
      const contexts: string[] = [];
      let occupyNext = false;
      let occupiedTurn: ReturnType<typeof statsOf> | undefined;
      // [LAW:verifiable-goals] The gate is outside the renderer's timer so
      // it can only appear in the round trip, as a WebKit pause would.
      const local = inProcessRenderer();
      const running = startDaemon(process.env, { clock, renderer: (prepared) => ({
        start: (owner) => {
          const link = local(prepared).start(owner);
          return { ...link, renderer: { answer: async (input) => {
            const { event } = input;
            if (event.kind === "context") {
              const session = event.context.sighting.sessionId;
              contexts.push(session);
              if (session === "draw-a" && occupyNext) {
                occupyNext = false;
                occupiedTurn = statsOf(running.daemon);
              }
            }
            if (event.kind === "request") draws.push(event.context.sighting.sessionId);
            if (event.kind === "stats" && occupiedTurn !== undefined) {
              occupied.resolve();
              await release.promise;
            }
            return link.renderer.answer(input);
          } } };
        },
      }) });
      started = running;
      const file = daemonPaths(HOST).pollMisses;
      const before = logLines(file).length;
      const send = (
        session: string,
        cost: number,
        budgetMs = 2_000,
      ): Opened => {
        const opened = openedOn(running.connect());
        opened.send(renderRequest(session, clock.now() + budgetMs, cost));
        return opened;
      };

      let pane: Opened | undefined;
      try {
        await answered(send("draw-a", 1));
        await clock.settle(LOADS_MS);
        await answered(send("draw-b", 2));
        await clock.settle(LOADS_MS);
        await clock.settle(0);
        draws.length = 0;
        contexts.length = 0;
        occupyNext = true;

        const expiring = send("draw-a", 3, budget);
        await occupied.promise;
        await clock.settle(0);
        const queuedDraw = statsOf(running.daemon);
        const admittedBefore = running.daemon.stats.requestsTotal;
        const departing = send("draw-b", 97);
        await clock.settle(0);
        expect(running.daemon.stats.requestsTotal).toBe(admittedBefore + 1);
        departing.client.destroy();

        await clock.settle(50);
        // By the time its draw is admitted, this client is inside its draw
        // reserve. Its full reply deadline remains ahead of the clock.
        const fresh = send("draw-a", 11, expiry - 50 + 20);
        pane = openedOn(running.connect());
        pane.send({ ...SUBSCRIBE, sessionId: "draw-b", lane: "pane" });
        await clock.settle(expiry - 50 + 1);
        release.resolve();
        expect(await answered(expiring)).toMatchObject({
          ok: false,
          code: "TIMEOUT",
          request: expect.any(Number),
        });
        expect(drawn(await answered(fresh))).toContain("a drawn mark 11");
        expect(
          rendererPanelOf(await queuedDraw, DEFAULT_RENDERER_NAME).mailbox.queued,
        ).toBeGreaterThan(0);
        await clock.settle(0);
        await showing(pane, "a drawn mark 97");
        expect(contexts).toEqual(["draw-a", "draw-b", "draw-a"]);
        expect(expiring.received).toHaveLength(1);
        expect(draws).toEqual(["draw-a"]);
        pane.client.destroy();
        await running.stop();
        const misses = logLines(file).slice(before).map(line => JSON.parse(line.slice(line.indexOf("{"))));
        expect(misses).toHaveLength(2);
        expect(misses).toEqual(expect.arrayContaining([
          expect.objectContaining({ session: "draw-b", reason: "hung-up" }),
          expect.objectContaining({ session: "draw-a", reason: "timeout" }),
        ]));
        for (const miss of misses) {
          expect(miss.memory).toEqual({kind: "in-host"});
          expect(miss.mailboxes).toMatchObject([{
            renderer: DEFAULT_RENDERER_NAME, omitted: 0,
            queued: expect.objectContaining({ request: 1 }),
            turns: expect.arrayContaining([expect.objectContaining({
              kind: "stats", session: null, turnMs: 0, hopMs: expiry + 1, landingMs: 0,
            })]),
          }]);
        }
      } finally {
        release.resolve();
        pane?.client.destroy();
      }
    },
  );
});
