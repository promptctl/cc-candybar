import { keepsHost } from "../helpers/keeps-host";
import { placementSeedOf } from "../../src/config/layout-ops";
import { locatedOnDisk } from "../helpers/located";
import { TEST_ENVIRONMENT } from "../helpers/session-environment";
import { requestedDocument } from "../helpers/collected";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import fs from "node:fs";
import path from "node:path";
import type { Event, RequestId } from "../../src/renderer-interface/interface";
import { takenRequestOf } from "../../src/renderer/world-states";
import { renderWidth } from "../../src/renderer/render-payload";
import { parseFrame, textOf } from "../../src/render/frame";
import { NO_VERBS } from "../helpers/renderer-parts";
import {
  heardContextOf,
  type CheckedRenderRequest,
  type SessionContext,
} from "../../src/renderer-interface/request-context";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { AT, SESSION } from "../helpers/session-rig";
import {
  answered,
  handIn,
  presentOf,
  READ,
  rendererOf,
  snapshotOf,
  worldStateOf,
} from "../helpers/main-renderer";
import { heardRequest } from "../helpers/click";
import { heldClock } from "../helpers/held-clock";
import { ok } from "../../src/utils/outcome";
import { advisory } from "../../src/config/loader/diagnostics";
import { fakeTmux } from "../../scripts/lib/draw-fixtures/payload-owners";
import { rendererHost, type HostWorld } from "../../src/daemon/renderer-host";
import { answerStatusline } from "../../src/daemon/statusline-answer";
import { publishingFrames } from "../../src/daemon/foundations/frame-publication";
import { TEST_SIGNER } from "../helpers/link-signer";
import { admitClick, encodeSegments, VERB_UNDO } from "../../src/click/wire";
import type { WorldState } from "../../src/facts/world-state";
import { paneHint } from "../../src/tmux-hint";
import {
  hearingEvents,
  hostHeld,
  NO_ACTS,
  unfollowedCollector,
} from "../helpers/renderers";
import { hungUpBefore, TAKEN } from "../../src/daemon/foundations/delivery";

import {
  dir,
  cleanups,
  renderer,
  LOG_REFUSED,
  UNREADABLE_HOME,
  unreadableHome,
  checked,
  REQUEST,
  contextTurn,
  configsNamed,
  configure,
  request,
  viewOf,
  done,
  threw,
  followFeed,
  dueFrame,
} from "../helpers/renderer-turns";

// `request`'s config, a bar that draws its pane's tmux session: what a request
// of it owes while the pane's read is on its way.
function drawingTmuxSession(
  request: CheckedRenderRequest,
): CheckedRenderRequest {
  const file = request.requested.target.path;
  if (file === undefined) throw new Error("test needs a config file");
  fs.writeFileSync(
    file,
    `{
    variables: {
      paneSession: { kind: "input", path: "tmux.session", default: "unknown" },
    },
    segments: { pane: { template: "pane={{ .tmux.pane }} world={{ .paneSession }}" } },
    root: { h: ["pane"] },
  }`,
  );
  return request;
}

// The real host/renderer ordering with the test's config discovery on the
// host side. A barrier finishes any acknowledgement queued by the caller.
function productionAnswer(
  t: ReturnType<typeof renderer>,
  seen: Event[],
  override: Partial<Pick<HostWorld["configs"], "follow" | "snapshotOf">> = {},
  closing = new AbortController().signal,
) {
  const { discovery } = t.rig.cache.configs;
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    systemTimekeeper,
    hostHeld(
      hearingEvents(t.r, ({ event }) => {
        if (event.kind !== "viewers") seen.push(event);
      }),
    ),
    () => {},
    unfollowedCollector(t.rig.served.collector),
    {
      ...NO_ACTS,
      unheard: (text) => void t.logged.push(text),
      configs: {
        ...NO_ACTS.configs,
        follow: discovery.follow.bind(discovery),
        snapshotOf: discovery.snapshotOf.bind(discovery),
        ...override,
      },
    },
  );
  return Object.assign(
    () =>
      answerStatusline(
        host,
        publishingFrames(TEST_SIGNER),
        t.rig.served.collector,
        systemTimekeeper,
        closing,
        locatedOnDisk(checked()),
        TEST_ENVIRONMENT,
        REQUEST,
        { kind: "known" },
        { clientEndsAt: null, gone: () => false, site: { kind: "refused", reason: "this case reads no rows" },
      took: () => {} },
        [],
        keepsHost,
      ),
    {
      drain: () =>
        host.answer("viewers", () => ({
          kind: "event",
          event: { kind: "viewers", viewers: {} },
        })),
    },
  );
}

describe("the world state the host hands in", () => {
  test("is what the session's view draws from, and a document equal to the held one keeps the held object", async () => {
    const t = renderer();
    await request(t);
    const held = t.rig.served.worldStates.of(SESSION);
    const next = {
      ...held,
      builtins: { ...held.builtins, hostName: { ...ok("elsewhere"), at: AT } },
    };
    const { effects } = answered(
      await handIn(t.r, {
        kind: "world-state",
        worldState: next,
      }),
    );
    expect(effects).toEqual([]);
    expect(viewOf(t.rig)?.source.facts()).toBe(next);
    answered(
      await handIn(t.r, { kind: "world-state", worldState: { ...next } }),
    );
    expect(viewOf(t.rig)?.source.facts()).toBe(next);
  });

  test("a retire closes the session's view and drops its world state, and logs no error", async () => {
    const t = renderer();
    await request(t);
    expect(viewOf(t.rig)).not.toBeNull();
    const { subscriptions } = await handIn(t.r, {
      kind: "retire",
      session: SESSION,
    });
    expect(viewOf(t.rig)).toBeNull();
    expect(subscriptions.sources).toEqual({});
    expect(() => t.rig.served.worldStates.of(SESSION)).toThrow(
      /no world state for session/,
    );
    // The view stopped observing the document before it went.
    expect(t.logged.filter((line) => line.startsWith("error"))).toEqual([]);
  });

  test("a failed teardown retires the session until another context admits it", async () => {
    const t = renderer();
    await request(t);
    const held = t.rig.served.worldStates.of(SESSION);
    // A newer document held, so `held` is taken again only by a new record.
    await handIn(t.r, {
      kind: "world-state",
      worldState: {
        ...held,
        builtins: {
          ...held.builtins,
          hostName: { ...ok("elsewhere"), at: AT },
        },
      },
    });
    const retireSession = t.rig.cache.retireSession.bind(t.rig.cache);
    t.rig.cache.retireSession = (session) => {
      retireSession(session);
      throw new Error("the view's teardown threw");
    };
    expect(
      threw(await handIn(t.r, { kind: "retire", session: SESSION })).failure
        .message,
    ).toBe("the view's teardown threw");
    expect(() => t.rig.served.worldStates.of(SESSION)).toThrow(
      /no world state for session/,
    );
    const late = answered(
      await handIn(t.r, { kind: "world-state", worldState: held }),
    );
    expect(late.record).toContainEqual(["world-state", "no-live-session"]);
    expect(() => t.rig.served.worldStates.of(SESSION)).toThrow(
      /no world state for session/,
    );
    // A new context takes the document it is handed, whatever the retired one held.
    answered(
      await handIn(t.r, {
        kind: "context",
        context: checked(),
        worldState: held,
      }),
    );
    expect(t.rig.served.worldStates.of(SESSION)).toBe(held);
  });

  test("every output names each open view's plugin sources at their storage keys", async () => {
    const t = renderer();
    const { subscriptions } = await request(t);
    const view = viewOf(t.rig)!;
    expect(subscriptions.sources).toEqual({
      [SESSION]: [...view.state.sources].map(([source, storage]) => ({
        kind: "plugin",
        source,
        storage,
      })),
    });
  });
});

describe("the session's config, ahead of its request", () => {
  test("opens the session's view and names what it reads, with no effect", async () => {
    const t = renderer();
    const { effects, subscriptions } = answered(await configure(t, checked()));
    expect(effects).toEqual([]);
    const view = viewOf(t.rig)!;
    expect(subscriptions.sources).toEqual({
      [SESSION]: [...view.state.sources].map(([source, storage]) => ({
        kind: "plugin",
        source,
        storage,
      })),
    });
    expect(presentOf(answered(await request(t)).effects)).toMatchObject({
      kind: "present",
      request: REQUEST,
    });
  });

  test("one that throws answers its request with a failure naming the renderer, and the request is not delivered", async () => {
    const t = renderer();
    const kinds: string[] = [];
    const host = rendererHost(
      DEFAULT_RENDERER_NAME,
      systemTimekeeper,
      hostHeld(hearingEvents(t.r, (input) => kinds.push(input.event.kind))),
      () => {},
      unfollowedCollector(t.rig.served.collector),
      { ...NO_ACTS, configs: t.rig.cache.configs.discovery },
    );
    cleanups.push(() => host.closeWake());
    // Its origin's config was delivered, so the next context opens the view itself.
    const context = checked();
    const worldState = requestedDocument(
      t.rig.served.collector,
      context,
      TEST_ENVIRONMENT,
    );
    expect(
      await host.answer("context", () => ({
        kind: "event",
        event: { kind: "context", context, worldState },
      })),
    ).toMatchObject({ kind: "answered" });
    expect(kinds.splice(0)).toEqual(["context", "config"]);
    t.rig.cache.referenceSession = () => {
      throw new Error("the opening broke");
    };
    const facts: Array<readonly [string, string]> = [];
    const answered = await answerStatusline(
      host,
      publishingFrames(TEST_SIGNER),
      t.rig.served.collector,
      systemTimekeeper,
      new AbortController().signal,
      locatedOnDisk(checked()),
      TEST_ENVIRONMENT,
      REQUEST,
      { kind: "known" },
      { clientEndsAt: null, gone: () => false, site: { kind: "refused", reason: "this case reads no rows" },
      took: () => {} },
      facts as never,
      keepsHost,
    );
    expect(kinds).toEqual(["context"]);
    expect(answered.resp).toMatchObject({
      ok: false,
      error: expect.stringMatching(
        /^renderer main: its context turn: the opening broke/,
      ),
    });
    // The render event still opens with the session, and says what the
    // context the opening was for carried.
    expect(facts[0]).toEqual(["sid", SESSION]);
    expect(new Map(facts).get("badArgs")).toMatch(/--bogus/);
  });

  test("a cold render waits for config in its context slot, then owns one present and acknowledgement", async () => {
    const t = renderer();
    const seen: Event[] = [];
    const ask = productionAnswer(t, seen);
    const reply = await ask();
    expect(reply.resp.ok).toBe(true);

    expect(seen.map((event) => event.kind)).toEqual([
      "context",
      "config",
      "request",
    ]);
    expect(seen.at(-1)).toMatchObject({ id: REQUEST });
    reply.settled(TAKEN);
    await ask.drain();
    expect(seen.filter((event) => event.kind === "effect-done")).toEqual([
      expect.objectContaining({
        kind: "effect-done",
        session: SESSION,
        outcome: { kind: "ok" },
      }),
    ]);
    expect(t.recorded).toHaveLength(1);
  });

  test("a failed config ends the original cold render before it draws", async () => {
    const t = renderer();
    const apply = t.rig.cache.configure.bind(t.rig.cache);
    let broken = true;
    t.rig.cache.configure = (origin, snapshot) => {
      if (!broken) return apply(origin, snapshot);
      broken = false;
      throw new Error("config load broke");
    };
    const seen: Event[] = [];
    const ask = productionAnswer(t, seen);
    const reply = await ask();
    expect(reply.resp).toMatchObject({
      ok: false,
      error: "renderer main: its config turn: config load broke",
    });
    reply.settled(TAKEN);
    await ask.drain();
    expect(seen.map((event) => event.kind)).toEqual(["context", "config"]);
    expect(t.recorded).toEqual([]);
  });

  test("closing during preparation ends the request without a present", async () => {
    const t = renderer();
    const { discovery } = t.rig.cache.configs;
    const seen: Event[] = [];
    const closing = new AbortController();
    const ask = productionAnswer(
      t,
      seen,
      {
        snapshotOf: (origin) => {
          closing.abort();
          return discovery.snapshotOf(origin);
        },
      },
      closing.signal,
    );
    const reply = await ask();
    expect(reply.resp).toMatchObject({
      ok: false,
      error: "renderer main: the daemon closed: render refused",
    });
    reply.settled(TAKEN);
    await ask.drain();
    expect(seen.map((event) => event.kind)).toEqual(["context", "config"]);
    expect(t.recorded).toEqual([]);
  });

  test("a config discovery failure answers the first request and the next request can configure", async () => {
    const t = renderer();
    const { discovery } = t.rig.cache.configs;
    const seen: Event[] = [];
    let first = true;
    const ask = productionAnswer(t, seen, {
      follow: (origins) => {
        if (first) {
          first = false;
          throw new Error("config discovery broke");
        }
        discovery.follow(origins);
      },
    });
    const reply = await ask();
    expect(reply.resp).toMatchObject({
      ok: false,
      error: "renderer main: its config turn: config discovery broke",
    });
    expect(seen.map((event) => event.kind)).toEqual(["context"]);
    const ready = await ask();
    expect(ready.resp.ok).toBe(true);
    ready.settled(hungUpBefore("the client left"));
    await ask.drain();
    expect(seen.map((event) => event.kind)).toEqual([
      "context",
      "context",
      "config",
      "request",
      "effect-done",
    ]);
    expect(t.recorded).toEqual([]);
  });

  test("a snapshot that never reached the renderer can be served at the next context", async () => {
    const t = renderer();
    const { discovery } = t.rig.cache.configs;
    const seen: Event[] = [];
    let attempts = 0;
    const ask = productionAnswer(t, seen, {
      snapshotOf: (origin) => {
        if (++attempts === 1) {
          throw new Error("config snapshot could not be sent");
        }
        return discovery.snapshotOf(origin);
      },
    });
    const reply = await ask();
    expect(reply.resp).toMatchObject({
      ok: false,
      error:
        "renderer main: its config turn: config snapshot could not be sent",
    });
    expect(seen.map((event) => event.kind)).toEqual(["context"]);
    await ask.drain();
    expect(attempts).toBe(1);
    const ready = await ask();
    expect(ready.resp.ok).toBe(true);
    ready.settled(TAKEN);
    await ask.drain();
    expect(seen.map((event) => event.kind)).toEqual([
      "context",
      "context",
      "config",
      "request",
      "effect-done",
    ]);
    expect(attempts).toBe(2);
    expect(t.recorded).toHaveLength(1);
  });

  test.each(["a cold session", "a session already open elsewhere"])(
    "a cold click for %s preserves its own error and delivers the retained config to a waiting session",
    async (target) => {
      const waiting = heardRequest("waiting", "/nowhere/waiting", {
        encoding: "frame",
      });
      const clicked = heardRequest("clicked", waiting.requested.cwd);
      const session = clicked.sighting.sessionId;
      const time = heldClock(new Date(0));
      let refuseFirstSnapshot = true;
      const host = rendererHost(
        DEFAULT_RENDERER_NAME,
        time,
        hostHeld(rendererOf(), time.monotonic),
        () => {},
        unfollowedCollector({
          subscribed() {},
          referenceSession: () => () => {},
        }),
        {
          ...NO_ACTS,
          configs: {
            ...NO_ACTS.configs,
            follow() {},
            snapshotOf(origin) {
              if (origin.cwd === waiting.requested.cwd && refuseFirstSnapshot) {
                refuseFirstSnapshot = false;
                throw new Error("first snapshot unavailable");
              }
              return snapshotOf("{}");
            },
          },
        },
      );
      cleanups.push(() => host.closeWake());
      const open = (context: CheckedRenderRequest) =>
        host.answer("context", () => ({
          kind: "event",
          event: {
            kind: "context",
            context,
            worldState: worldStateOf(context.sighting.sessionId),
          },
        }));
      if (target === "a session already open elsewhere")
        expect(
          await open(heardRequest(session, "/nowhere/elsewhere")),
        ).toMatchObject({ kind: "answered" });
      expect(await open(waiting)).toMatchObject({
        configFailure: { message: "first snapshot unavailable" },
      });

      const click = admitClick(
        VERB_UNDO,
        encodeSegments([session]),
        TEST_SIGNER,
      ).click;
      const result = await host.answerClick(session, "desktop", () => ({
        kind: "event",
        event: {
          kind: "click",
          placementSeed: placementSeedOf("test-click"),
          click,
          context: heardContextOf(clicked),
        },
      }));
      expect(result).toMatchObject({
        kind: "threw",
        failure: { message: expect.stringContaining("nothing to undo") },
      });
      expect(await host.command({ kind: "stats" })).toMatchObject({
        stats: { rendererTurns: { parked: 0 } },
      });
      const drawn = await host.answer("request", () => ({
        kind: "event",
        event: { kind: "request", id: REQUEST, context: waiting },
      }));
      expect(drawn).toMatchObject({ kind: "answered" });
      const present = presentOf(drawn.effects);
      expect(present.request).toBe(REQUEST);
      drawn.settlePresentation(present, null);
    },
  );

  test("a request with no config before it is refused, naming the session", async () => {
    const t = renderer();
    const answering = await t.r.answer({
      kind: "event",
      released: [],
      handed: [],
      ...READ,
      event: {
        kind: "request",
        id: REQUEST,
        context: checked(),
      },
    });
    expect(threw(answering).failure.message).toMatch(
      new RegExp(`no world state for session "${SESSION}"`),
    );
  });
});

describe("an event that waits for its origin's config", () => {
  test("a context at an origin the renderer holds no config for parks, its output names the origin, and the config turn opens its view", async () => {
    const t = renderer();
    const context = checked();
    const parked = answered(await contextTurn(t, context));
    expect(parked.subscriptions.configs).toEqual([context.requested]);
    expect(parked.subscriptions.sources).toEqual({});
    expect(new Map(parked.record).get("parked")).toBe("context");
    expect(viewOf(t.rig)).toBeNull();
    const configured = answered(await configsNamed(t, parked));
    expect(viewOf(t.rig)).not.toBeNull();
    expect(Object.keys(configured.subscriptions.sources)).toEqual([SESSION]);
  });

  test("a premature request owns no present and a later request is answered in its own turn", async () => {
    const t = renderer();
    const context = checked();
    const waiting = answered(await contextTurn(t, context));
    const request = { kind: "request", id: REQUEST, context } as const;
    const early = threw(await handIn(t.r, request));
    expect(early.failure.message).toMatch(/config is pending for session/);
    expect(early.effects).toEqual([]);

    const configured = answered(await configsNamed(t, waiting));
    expect(configured.effects).toEqual([]);
    const drawn = answered(await handIn(t.r, request));
    const present = presentOf(drawn.effects);
    expect(present.request).toBe(REQUEST);
    answered(await done(t.r, present, true));
  });

  test("a world state handed in while its context is parked is taken, and the config turn opens the view at it", async () => {
    const t = renderer();
    const parked = answered(await contextTurn(t, checked()));
    const held = t.rig.served.worldStates.of(SESSION);
    const next = {
      ...held,
      builtins: { ...held.builtins, hostName: { ...ok("elsewhere"), at: AT } },
    };
    answered(await handIn(t.r, { kind: "world-state", worldState: next }));
    answered(await configsNamed(t, parked));
    expect(viewOf(t.rig)?.source.facts()).toBe(next);
  });

  test("config arriving for a previous origin leaves the opening at the newest context", async () => {
    const t = renderer();
    const first = checked("%1", "first.json5");
    const current = checked("%2");
    const firstWaiting = answered(await contextTurn(t, first));
    const currentWaiting = answered(await contextTurn(t, current));
    expect(currentWaiting.subscriptions.configs).toEqual([current.requested]);

    answered(await configsNamed(t, firstWaiting));
    expect(viewOf(t.rig)).toBeNull();

    answered(await configsNamed(t, currentWaiting));
    expect(viewOf(t.rig)?.facts()).toEqual(takenRequestOf(current));
  });

  test("a parked context its session retired before the config came opens nothing, and the origin is let go", async () => {
    const t = renderer();
    const context = checked();
    answered(await contextTurn(t, context));
    const retired = answered(
      await handIn(t.r, { kind: "retire", session: SESSION }),
    );
    expect(retired.subscriptions.configs).toEqual([]);
    t.rig.cache.configs.follow(context.requested);
    answered(
      await handIn(t.r, {
        kind: "config",
        origin: context.requested,
        config: t.rig.cache.configs.discovery.snapshotOf(context.requested)!,
      }),
    );
    expect(viewOf(t.rig)).toBeNull();
  });

  // A session retires when idle, and the entry stays to draw it again, so
  // the config it loads from stays current.
  test("a retired session's origin stays named while the cache entry it loaded lives", async () => {
    const t = renderer();
    const context = checked();
    await configure(t, context);
    const retired = answered(
      await handIn(t.r, { kind: "retire", session: SESSION }),
    );
    expect(retired.subscriptions.configs).toEqual([context.requested]);
    expect(t.rig.cache.holdsConfig(context.requested)).toBe(true);
  });
});

describe("two requests of one session at different keys", () => {
  test("each reaches the renderer with the world state read at its own keys, and each draws once", async () => {
    const t = renderer();
    // The pane's tmux session, answered when the case lands it.
    const landings = new Map<string, () => void>();
    const tmux = fakeTmux(
      (_references, hint) =>
        new Promise((resolve) =>
          landings.set(hint.pane, () => resolve(ok(`on ${hint.pane}`))),
        ),
    );
    t.rig.providers.tmuxService.declare = tmux.declare as never;
    const requests: WorldState[] = [];
    const drawings: RequestId[] = [];
    const host = rendererHost(
      DEFAULT_RENDERER_NAME,
      systemTimekeeper,
      hostHeld(
        hearingEvents(t.r, (input) => {
          if (input.event.kind === "context")
            requests.push(input.event.worldState);
          if (input.event.kind === "request") drawings.push(input.event.id);
        }),
      ),
      () => {},
      unfollowedCollector(t.rig.served.collector),
      { ...NO_ACTS, configs: t.rig.cache.configs.discovery },
    );
    t.rig.served.route(host);
    const ask = (pane: string, id: number) =>
      answerStatusline(
        host,
        publishingFrames(TEST_SIGNER),
        t.rig.served.collector,
        systemTimekeeper,
        new AbortController().signal,
        locatedOnDisk(drawingTmuxSession(checked(pane, `${id}.json5`))),
        TEST_ENVIRONMENT,
        id as RequestId,
        { kind: "known" },
        {
          clientEndsAt: null,
          gone: () => false,
          site: { kind: "refused", reason: "this case reads no rows" },
      took: () => {},
        },
        [],
        keepsHost,
      );

    const first = ask("%1", 1);
    // The second arrives while the first's pane is unread.
    const second = ask("%2", 2);
    // Each config reaches the renderer as its turn in the mailbox comes.
    await new Promise((resolve) => setImmediate(resolve));
    expect(requests.map((w) => w.builtins.tmux.kind)).toEqual([
      "pending",
      "pending",
    ]);
    landings.get("%1")!();
    landings.get("%2")!();
    const answered = await Promise.all([first, second]);
    for (const answer of answered) {
      expect(answer.resp).toMatchObject({ ok: true });
      answer.settled(TAKEN);
    }
    // Each drew once, from the world state read at its own keys.
    expect([...drawings].sort()).toEqual([1, 2]);
    const view = viewOf(t.rig)!;
    expect(paneHint(view.facts().hints.tmux)?.pane).toBe("%2");
    expect(view.source.facts().builtins.tmux).toMatchObject({
      kind: "ok",
      value: { session: "on %2" },
    });
  });
});

test("overlapping requests each draw at their own client's width, then a feed and a regular request use the live width", async () => {
  const t = renderer();
  const narrow = checked("%1", "config.json5", { termCols: 80, termRows: 4 });
  const wide = checked("%2", "config.json5", { termCols: 200, termRows: 18 });
  if (wide.requested.target.path === undefined)
    throw new Error("test needs a config file");
  fs.writeFileSync(
    wide.requested.target.path,
    `{
    globals: { autoWrap: true },
    variables: {
      paneSession: { kind: "input", path: "tmux.session", default: "unknown" },
      width: { kind: "template", template: "{{ .term.cols }}" },
    },
    segments: {
      geometry: { template: "width={{ .width }} pane={{ .tmux.pane }} world={{ .paneSession }}" },
      longA: { template: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
      longB: { template: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
    },
    root: { h: ["geometry", "longA", "longB"] },
  }`,
  );

  // Each request's pane is read before it draws, so each frame shows its own
  // client's pane.
  const tmux = fakeTmux(async (_references, hint) => ok(`on ${hint.pane}`));
  t.rig.providers.tmuxService.declare = tmux.declare as never;
  const drawings: RequestId[] = [];
  const collector = t.rig.served.collector;
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    systemTimekeeper,
    hostHeld(
      hearingEvents(t.r, ({ event }) => {
        if (event.kind === "request") drawings.push(event.id);
      }),
    ),
    () => {},
    unfollowedCollector(collector),
    { ...NO_ACTS, configs: t.rig.cache.configs.discovery },
  );
  t.rig.served.route(host);
  const ask = (context: CheckedRenderRequest, id: number) =>
    answerStatusline(
      host,
      publishingFrames(TEST_SIGNER),
      collector,
      systemTimekeeper,
      new AbortController().signal,
      locatedOnDisk(context),
      TEST_ENVIRONMENT,
      id as RequestId,
      { kind: "known" },
      { clientEndsAt: null, gone: () => false, site: { kind: "refused", reason: "this case reads no rows" },
      took: () => {} },
      [],
      keepsHost,
    );

  const first = ask(narrow, 1);
  const second = ask(wide, 2);
  const newer = await second;
  const older = await first;
  // Each drew once, from the world state read at its own keys.
  expect(drawings).toEqual([1, 2]);
  const expectFrame = (resp: typeof newer.resp) => {
    if (!resp.ok || !("frame" in resp))
      throw new Error(`expected a frame: ${JSON.stringify(resp)}`);
    return parseFrame(resp.frame);
  };
  const wideFrame = expectFrame(newer.resp);
  const narrowFrame = expectFrame(older.resp);
  // Each frame is laid out at its own client's width. The narrow request drew
  // with its pane unread, so its geometry segment is not drawn; the width shows
  // in the wide frame and in how the narrow one wraps.
  const label = (request: CheckedRenderRequest) =>
    `width=${renderWidth(request.hints, request.sighting)}`;
  expect(textOf(wideFrame)).toContain(label(wide));
  expect(narrowFrame.rows.length).toBeGreaterThan(wideFrame.rows.length);
  for (const answer of [newer, older]) answer.settled(TAKEN);

  const view = viewOf(t.rig)!;
  expect(view.facts().hints).toMatchObject({
    tmux: { pane: "%2" },
    termCols: 200,
  });
  expect(view.source.facts().builtins.tmux).toMatchObject({
    kind: "ok",
    value: { session: "on %2" },
  });
  expect(view.source.payload().term.cols).toBe(
    renderWidth(wide.hints, wide.sighting),
  );
  answered(await followFeed(t.r));
  const feed = await dueFrame(t.r);
  expect(textOf(parseFrame(feed.bar))).toContain(label(wide));
  answered(await done(t.r, { session: SESSION, id: feed.receipt }, true));

  const again = await ask(wide, 3);
  expect(textOf(expectFrame(again.resp))).toContain(label(wide));
  again.settled(TAKEN);
});

describe("a click", () => {
  // A click on the rig's session's link, delivered by the CLI.
  const click = (
    verb: string,
    live: CheckedRenderRequest | null = null,
  ): Event => ({
    kind: "click",
    placementSeed: placementSeedOf("test-click"),
    click: { scope: "session", verb, session: SESSION, steps: [] },
    context: live === null ? null : heardContextOf(live),
  });

  test("a refused click never moves to a new origin, and a later click uses the latest context", async () => {
    const seen: Array<SessionContext | null> = [];
    const t = renderer({
      ...NO_VERBS,
      click: (_click, facts) => void seen.push(facts.context),
    });
    const first = checked("%1", "first.json5");
    const current = checked("%2");
    const firstWaiting = answered(await contextTurn(t, first));
    expect(threw(await handIn(t.r, click("act"))).failure.message).toContain(
      "no configuration for this click",
    );

    const currentWaiting = answered(await contextTurn(t, current));
    answered(await configsNamed(t, firstWaiting));
    expect(seen).toEqual([]);
    answered(await configsNamed(t, currentWaiting));
    expect(seen).toEqual([]);
    answered(await handIn(t.r, click("act", current)));
    expect(seen).toEqual([heardContextOf(current)]);
  });

  test("a load that throws fails the request that needs it, and the next one loads the same delivery once it can", async () => {
    const home = unreadableHome();
    const t = renderer(undefined, undefined, home.locations);
    const context = checked(undefined, "availability.json5");
    fs.writeFileSync(
      path.join(dir, "availability.json5"),
      JSON.stringify({
        globals: { renderer: "juiced" },
        variables: {
          canWrite: {
            kind: "input",
            path: "layers.user",
            type: "boolean",
            default: false,
          },
        },
        segments: {
          access: {
            template:
              "{{ if .canWrite }}WRITABLE{{ else }}UNAVAILABLE{{ end }}",
          },
        },
        root: { h: ["access"] },
      }),
    );
    answered(await configure(t, context));
    const event = { kind: "request", context, id: REQUEST } as const;
    const ordinary = () => handIn(t.r, event);
    const first = presentOf(answered(await ordinary()).effects);
    expect(textOf(first.frame)).toContain("WRITABLE");
    answered(await done(t.r, first, true));
    answered(await followFeed(t.r));
    const ready = await dueFrame(t.r);
    expect(textOf(parseFrame(ready.bar))).toContain("WRITABLE");
    answered(await done(t.r, { session: SESSION, id: ready.receipt }, true));

    // The host discovered an edit: the same layers, the user's text moved.
    const origin = context.requested;
    const config = t.rig.cache.configs.discovery.snapshotOf(origin)!;
    const edited = {
      ...config,
      chain: config.chain.map((layer) =>
        layer.content.kind === "text"
          ? {
              ...layer,
              content: {
                kind: "text" as const,
                text: `${layer.content.text}\n`,
              },
            }
          : layer,
      ),
    };
    home.unreadable = true;
    expect(
      threw(await handIn(t.r, { kind: "config", origin, config: edited }))
        .failure.message,
    ).toContain(UNREADABLE_HOME);
    // Until a load of the offer is taken, the live frame and every write
    // see the throw, though the bar still draws what it last loaded.
    const faulted = await dueFrame(t.r, 1);
    expect(textOf(parseFrame(faulted.bar))).toContain("UNAVAILABLE");
    const access = viewOf(t.rig)?.configAccess();
    expect(access?.kind).toBe("unavailable");
    expect(access?.kind === "unavailable" && access.error).toContain(
      UNREADABLE_HOME,
    );
    answered(await done(t.r, { session: SESSION, id: faulted.receipt }, true));
    expect(threw(await ordinary()).failure.message).toContain(UNREADABLE_HOME);

    // No second config turn: the next request loads what the host offered.
    home.unreadable = false;
    const recovered = presentOf(answered(await ordinary()).effects);
    expect(textOf(recovered.frame)).toContain("WRITABLE");
    answered(await done(t.r, recovered, true));
    expect(t.rig.cache.getOrCreate(origin).revision.snapshot).toBe(edited);

    // An offer that digests alike is the config already loaded: nothing
    // loads, and the view stays.
    const live = viewOf(t.rig);
    const loads = () =>
      t.logged.filter((line) => line.startsWith("info config load ")).length;
    const loaded = loads();
    answered(
      await handIn(t.r, { kind: "config", origin, config: { ...edited } }),
    );
    expect(loads()).toBe(loaded);
    expect(viewOf(t.rig)).toBe(live);
  });

  test("a load that throws and then an offer of the config already loaded clears the throw", async () => {
    const home = unreadableHome();
    const t = renderer(undefined, undefined, home.locations);
    const context = checked();
    answered(await configure(t, context));
    const event = { kind: "request", context, id: REQUEST } as const;
    answered(
      await done(
        t.r,
        presentOf(answered(await handIn(t.r, event)).effects),
        true,
      ),
    );
    const origin = context.requested;
    const config = t.rig.cache.snapshotFor(origin);
    // An edit to what the load reads: a notice alone would be served by the
    // load the entry already holds, and read nothing.
    const moved = {
      ...config,
      chain: config.chain.map((layer) =>
        layer.content.kind === "text"
          ? {
              ...layer,
              content: {
                kind: "text" as const,
                text: `${layer.content.text}\n`,
              },
            }
          : layer,
      ),
    };

    home.unreadable = true;
    threw(await handIn(t.r, { kind: "config", origin, config: moved }));
    expect(viewOf(t.rig)?.configAccess().kind).toBe("unavailable");

    // The host takes the edit back: the offer digests as the load the entry
    // holds, and the entry still loads it, since its latest load threw.
    home.unreadable = false;
    answered(await handIn(t.r, { kind: "config", origin, config }));
    expect(viewOf(t.rig)?.configAccess().kind).toBe("available");
  });

  test("a step that throws after the take reaches the config turn, and every other step still runs: an open draft takes the host's new findings", async () => {
    const t = renderer();
    const context = checked(undefined, "steps.json5");
    const file = path.join(dir, "steps.json5");
    const bar = (template: string) =>
      JSON.stringify({
        globals: { renderer: "juiced" },
        segments: { said: { template } },
        root: { h: ["said"] },
      });
    fs.writeFileSync(file, bar("BEFORE-EDIT"));
    answered(await configure(t, context));
    const event = { kind: "request", context, id: REQUEST } as const;
    const first = presentOf(answered(await handIn(t.r, event)).effects);
    expect(textOf(first.frame)).toContain("BEFORE-EDIT");
    answered(await done(t.r, first, true));

    const origin = context.requested;
    const config = t.rig.cache.snapshotFor(origin);
    t.parts.edits.open(SESSION, origin, config, new Map());
    t.rig.cache.settleViews();
    // The host found the file edited, and a notice beside it. The draft pins
    // the file's text and takes the rest of what the host found.
    const NOTICE = advisory(
      ["plugin-folder", "sibling"],
      "a shadowed sibling was found",
    );
    const edited = {
      ...config,
      notices: [NOTICE],
      chain: config.chain.map((layer) =>
        layer.path === file
          ? {
              ...layer,
              content: { kind: "text" as const, text: bar("AFTER-EDIT") },
            }
          : layer,
      ),
    };

    // The first step after each take, its load line, throws.
    t.refuseLog("config load ");
    expect(
      threw(await handIn(t.r, { kind: "config", origin, config: edited }))
        .failure.message,
    ).toContain(LOG_REFUSED);
    t.refuseLog(null);
    expect(t.rig.cache.holdsConfig(origin)).toBe(true);

    // Both entries took their load, so using them loads nothing.
    const loads = () =>
      t.logged.filter((line) => line.startsWith("info config load ")).length;
    const loaded = loads();
    expect(t.rig.cache.getOrCreate(origin).revision.snapshot).toBe(edited);
    expect(
      t.rig.cache.getOrCreate(origin, SESSION).revision.snapshot.notices,
    ).toEqual([NOTICE]);
    const next = presentOf(answered(await handIn(t.r, event)).effects);
    expect(textOf(next.frame)).toContain("BEFORE-EDIT");
    expect(loads()).toBe(loaded);
  });

  test("a config turn whose load threw keeps the host's offer until its session retires", async () => {
    const home = unreadableHome();
    const t = renderer(undefined, undefined, home.locations);
    const context = checked();
    answered(await contextTurn(t, context));
    const origin = context.requested;
    t.rig.cache.configs.follow(origin);
    const config = t.rig.cache.configs.discovery.snapshotOf(origin);
    if (config === null) throw new Error("expected the followed config");
    home.unreadable = true;
    expect(
      threw(await handIn(t.r, { kind: "config", origin, config })).failure
        .message,
    ).toContain(UNREADABLE_HOME);
    expect(viewOf(t.rig)).toBeNull();
    expect(t.rig.cache.holdsConfig(origin)).toBe(true);
    home.unreadable = false;
    answered(await handIn(t.r, { kind: "retire", session: SESSION }));
    expect(t.rig.cache.holdsConfig(origin)).toBe(false);
  });

  test("a session whose opening threw can recover without replaying an earlier click", async () => {
    const acted = jest.fn();
    const home = unreadableHome();
    const t = renderer(
      { ...NO_VERBS, click: acted },
      undefined,
      home.locations,
    );
    const context = checked();
    answered(await contextTurn(t, context));
    expect(
      threw(await handIn(t.r, click("act", context))).failure.message,
    ).toContain("no configuration for this click");
    const { discovery } = t.rig.cache.configs;
    discovery.follow([context.requested]);
    const config = discovery.snapshotOf(context.requested);
    if (config === null) throw new Error("expected the followed config");
    const configEvent = {
      kind: "config",
      origin: context.requested,
      config,
    } as const;

    home.unreadable = true;
    expect(threw(await handIn(t.r, configEvent)).failure.message).toContain(
      UNREADABLE_HOME,
    );
    expect(viewOf(t.rig)).toBeNull();
    expect(acted).not.toHaveBeenCalled();

    home.unreadable = false;
    answered(await handIn(t.r, configEvent));
    expect(viewOf(t.rig)?.facts()).toEqual(takenRequestOf(context));
    expect(acted).not.toHaveBeenCalled();
    answered(await handIn(t.r, click("act", context)));
    expect(acted).toHaveBeenCalledTimes(1);
  });

  test("a late config after retirement runs no handler for an earlier refused click", async () => {
    const acted = jest.fn();
    const t = renderer({ ...NO_VERBS, click: acted });
    const context = checked();
    const waiting = answered(await contextTurn(t, context));
    expect(
      threw(await handIn(t.r, click("act", context))).failure.message,
    ).toContain("no configuration for this click");

    const retired = answered(
      await handIn(t.r, { kind: "retire", session: SESSION }),
    );
    expect(retired.subscriptions.configs).toEqual([]);
    answered(await configsNamed(t, waiting));
    expect(viewOf(t.rig)).toBeNull();
    expect(acted).not.toHaveBeenCalled();
  });

  test("answers with what the open views read once its handler has run", async () => {
    // The handler closes the session's view, so an output read before it ran
    // would still name the view's sources.
    let act = (): void => {};
    const t = renderer({
      ...NO_VERBS,
      click: () => act(),
      closeIdle: () => {
        throw new Error("no idle close here");
      },
    });
    act = () => t.rig.cache.retireSession(SESSION);
    const before = await request(t);
    expect(Object.keys(before.subscriptions.sources)).toEqual([SESSION]);
    const { effects, subscriptions, record } = answered(
      await handIn(t.r, click("act")),
    );
    expect(effects).toEqual([]);
    expect(subscriptions.sources).toEqual({});
    // The host records what it knows of the click; this act waited on
    // nothing, and the click handed the session in, with the picks its files
    // hold.
    expect(record).toEqual([["handedState", `${SESSION}:picks`]]);
  });

  test("that throws once its handler has acted names what the open views read then", async () => {
    let act = (): void => {};
    const t = renderer({
      ...NO_VERBS,
      click: () => act(),
      closeIdle: () => {
        throw new Error("no idle close here");
      },
    });
    act = () => {
      t.rig.cache.retireSession(SESSION);
      throw new Error("a later step broke");
    };
    const before = await request(t);
    expect(Object.keys(before.subscriptions.sources)).toEqual([SESSION]);
    const thrown = threw(await handIn(t.r, click("act")));
    expect(thrown.failure.message).toBe("a later step broke");
    expect(thrown.subscriptions.sources).toEqual({});
  });

  test("hands its act the host's newest request of its session, though the session has retired", async () => {
    let seen: SessionContext | null | undefined;
    const t = renderer({
      ...NO_VERBS,
      click: (_click, facts) => {
        seen = facts.context;
      },
      closeIdle: () => {
        throw new Error("no idle close here");
      },
    });
    await request(t);
    await handIn(t.r, { kind: "retire", session: SESSION });
    const latest = checked("%3");
    // The entry its request loaded still names the origin, so the click's
    // config is held and it runs in its own turn.
    answered(await handIn(t.r, click("act", latest)));
    expect(seen).toEqual(heardContextOf(latest));
  });
});
