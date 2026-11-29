// The main renderer answers a statusline request through `answer` alone
// (src/renderer-interface/interface.ts): the request's turn returns one `present` for
// the statusline, carrying the request it answers and the frame drawn, and the
// present's `effect-done` is what records what the frame showed. A world state
// the host hands in is what its session's view draws from, a retire closes the
// view, and every output says what the open views need read. A due feed frame
// also has a receipt whose `effect-done` records only an accepted delivery.
//
// [LAW:behavior-not-structure] The renderer is built over the daemon's own
// view composition (test/helpers/session-rig.ts) and narrow fakes for the host
// parts its side still reaches; no daemon is built.

import {
  holdClickError,
  lastClickError,
} from "../src/daemon/foundations/click-error";
import { fakeMetrics } from "../scripts/lib/draw-fixtures/payload-owners";
import { MetricsProvider } from "../src/daemon/cache/metrics-provider";
import { requestEvent } from "../src/daemon/foundations/request-event";
import { checkoutLocation } from "../src/utils/git-root";
import { TEST_ENV } from "./helpers/session-environment";
import { TEST_ENVIRONMENT } from "./helpers/session-environment";
import { daemonFactsOf } from "../scripts/lib/draw-fixtures/daemon-facts";
import { MAIN_RENDERER } from "../src/daemon/foundations/renderer-name";
import { sessionIdOf } from "../src/daemon/foundations/session-id";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  PROTOCOL_VERSION,
  type ReaderRenderRequest,
} from "../src/daemon/foundations/protocol";
import { checkRenderRequest } from "../src/daemon/render-checkpoint";
import type {
  Effect,
  Event,
  LaneViewers,
  Notification,
  Presentation,
  Renderer,
  RendererOutput,
  RequestId,
  Subscriptions,
} from "../src/renderer-interface/interface";
import { mainRenderer } from "../src/renderer/main";
import {
  drawRender,
  renderFrames,
  setUpRender,
  type Delivery,
  type RendererParts,
} from "../src/renderer/draw-bar";
import { FEED_PERIODS, Feeds } from "../src/renderer/feeds";
import { renderWidth } from "../src/renderer/render-payload";
import { parseFrame, textOf } from "../src/render/frame";
import { MAX_VIEWER_ROWS } from "../src/render/diagnostics";
import { DIAGNOSTICS_VIEWING } from "../src/config/door";
import type { Pointer } from "../src/click/gesture";
import {
  ANSWERING,
  MOVING_FPS,
  UNFOLLOWED_FEEDS,
  type Lane,
} from "../src/config/lanes";
import { CLICK_MODE_KEY } from "../src/config/click-mode";
import { NO_VERBS, rendererParts } from "./helpers/renderer-parts";
import {
  heardContextOf,
  type CheckedRenderRequest,
  type SessionContext,
} from "../src/renderer-interface/request-context";
import { systemTimekeeper } from "../scripts/lib/system-clock";
import type { Instant, Tick } from "../src/utils/instant";
import {
  AT,
  PROJECT,
  SESSION,
  requestOf,
  sessionRig,
  type SessionRig,
} from "./helpers/session-rig";
import {
  answered,
  handIn,
  presentOf,
  READ,
  rendererOf,
  snapshotOf,
  worldStateOf,
} from "./helpers/main-renderer";
import { heardRequest } from "./helpers/click";
import { heldClock } from "./helpers/held-clock";
import { ok } from "../src/utils/outcome";
import { locs } from "./helpers/host";
import type { Locations } from "../src/config/loader/chain-places";
import { advisory } from "../src/config/loader/diagnostics";
import { fakeTmux } from "../scripts/lib/draw-fixtures/payload-owners";
import { rendererHost, type HostWorld } from "../src/daemon/renderer-host";
import type {
  MainRendererParts,
  RendererVerbs,
} from "../src/renderer/verbs/port";
import { answerStatusline } from "../src/daemon/statusline-answer";
import { publishingFrames } from "../src/daemon/foundations/frame-publication";
import { TEST_SIGNER } from "./helpers/link-signer";
import { linksOf } from "../src/click/read";
import {
  admitClick,
  encodeSegments,
  isBarLink,
  VERB_UNDO,
} from "../src/click/wire";
import type { DaemonFacts, WorldState } from "../src/facts/world-state";
import { DAEMON_EVENT_HOLD_S, joinedEvent } from "../src/utils/event-hold";
import {
  repoConfigs,
  repoConfigsPath,
} from "../src/daemon/config-discovery/repo-configs";
import { stateDir } from "../src/daemon/paths";
import { STORAGE_FOLDER } from "../src/config/loader/plugins";
import { writeStatePlan } from "./helpers/state-file";
import {
  hearingEvents,
  hostHeld,
  noActs, NO_CONFIGS,
  NOTHING_STORED,
  unfollowedCollector,
} from "./helpers/renderers";

let dir: string;
let cleanups: Array<() => void>;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccb-answer-")));
  cleanups = [() => fs.rmSync(dir, { recursive: true, force: true })];
});
afterEach(() => {
  for (const fn of cleanups.reverse()) fn();
});

// The renderer over the rig's render cache and owners, the copies each
// delivered frame recorded in that cache, in the order they were recorded,
// every line the daemon's log was handed, and each pipe event an answer told
// the host it carried. `daemon` is what every world state carries of the
// daemon itself.
function renderer(
  verbs?: RendererVerbs,
  daemon?: () => DaemonFacts,
  locations?: Locations,
): {
  readonly r: Renderer;
  readonly parts: MainRendererParts;
  readonly recorded: string[][];
  // Each session whose view told the cache its data moved, in order.
  readonly changed: string[];
  readonly logged: string[];
  // The cache's log throws on each line starting with `prefix` from here,
  // or on none again for null.
  readonly refuseLog: (prefix: string | null) => void;
  readonly rig: SessionRig;
} {
  const logged: string[] = [];
  const changed: string[] = [];
  let refused: string | null = null;
  const rig = sessionRig(dir, cleanups, {
    log: (level, message) => {
      logged.push(`${level} ${message}`);
      if (refused !== null && message.startsWith(refused))
        throw new Error(`${LOG_REFUSED}: ${refused}`);
    },
    // [LAW:one-source-of-truth] The renderer's own edit drafts.
    editRevision: (origin, session) => parts.edits.revision(origin, session),
    observers: { onViewChanged: (sessionId) => changed.push(sessionId) },
    ...(daemon === undefined ? {} : { daemon }),
    ...(locations === undefined ? {} : { locations }),
  });
  const parts: MainRendererParts = {
    ...rendererParts({
      cache: rig.cache,
      sessionState: rig.sessionState,
      worldStates: rig.served.worldStates,
      verbs,
    }),
    feeds: new Feeds({
      draw: (session, lanes, fps, readings, laneFeeds, prepare) =>
        renderFrames(parts, session, lanes, fps, readings, laneFeeds, prepare),
      pin: (session) => rig.cache.pin(session),
      log: (level, message) => logged.push(`${level} ${message}`),
      periods: FEED_PERIODS,
    }),
  };
  cleanups.push(() => parts.feeds.closeAll(READ.tick));
  // The cache's record of a delivered frame, heard on its way in.
  const recorded: string[][] = [];
  const accept = rig.cache.acceptFrame.bind(rig.cache);
  rig.cache.acceptFrame = (id, candidate) => {
    const result = accept(id, candidate);
    if (result !== null) recorded.push([...candidate.frame.copies.values()]);
    return result;
  };
  return {
    r: mainRenderer(parts, NOTHING_STORED),
    parts,
    recorded,
    changed,
    logged,
    refuseLog: (prefix) => {
      refused = prefix;
    },
    rig,
  };
}

const LOG_REFUSED = "the log sink refused a line";

// Where a load finds the user's home, unreadable while `unreadable` is set:
// a load that throws before any entry takes it.
const UNREADABLE_HOME = "the user's home could not be read";
function unreadableHome(): {
  unreadable: boolean;
  readonly locations: Locations;
} {
  const real = locs();
  const state = { unreadable: false };
  const locations: Locations = {
    ...real,
    get home() {
      if (state.unreadable) throw new Error(UNREADABLE_HOME);
      return real.home;
    },
  };
  return Object.assign(state, { locations });
}

// A statusline request for the rig's session, through the host's checkpoint.
// It passes a flag the client does not know, so its bar lists one error.
// `pane` is the tmux pane its client reports, if any.
function checked(
  pane?: string,
  file = "config.json5",
  terminal: Pick<ReaderRenderRequest, "termCols" | "termRows"> = {},
  project = PROJECT,
): CheckedRenderRequest {
  const configFile = path.join(dir, file);
  fs.writeFileSync(configFile, "{}");
  const { hookData } = requestOf(dir);
  const result = checkRenderRequest(
    {
      v: PROTOCOL_VERSION,
      kind: "render",
      hookData: {
        ...hookData,
        cwd: project,
        workspace: {
          ...hookData.workspace,
          current_dir: project,
          project_dir: project,
        },
      },
      args: ["cc-candybar", "--config", configFile, "--bogus"],
      cwd: project,
      encoding: "frame",
      env: TEST_ENV,
      ...terminal,
      ...(pane === undefined
        ? {}
        : { tmux: { socket: "/tmp/tmux.sock", pane, truecolor: null } }),
    },
    { firstSightOfUnknownHookField: () => false },
    () => {},
    dir,
  );
  if (!result.ok) throw new Error(result.problems.join("; "));
  return result.req;
}

const REQUEST = 7 as RequestId;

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


// The session's context as the host delivers one ahead of a request: with the
// world state its collector read at the request's keys.
const contextTurn = (
  { r, rig }: { r: Renderer; rig: SessionRig },
  context: CheckedRenderRequest,
) =>
  r.answer({
    kind: "event",
    ...READ,
    event: {
      kind: "context",
      context,
      worldState: rig.served.collector.requested(context, TEST_ENVIRONMENT),
    },
  });

// What the host's slot does after `output`: the config of each origin it
// names that the renderer holds none of, each its own turn, and the last
// output's subscriptions handed back to the collector. Answers that output.
const configsNamed = async (
  { r, rig }: { r: Renderer; rig: SessionRig },
  output: RendererOutput,
): Promise<RendererOutput> => {
  let last = output;
  for (const origin of output.subscriptions.configs) {
    if (rig.cache.holdsConfig(origin)) continue;
    rig.cache.configs.follow(origin);
    last = await r.answer({
      kind: "event",
      ...READ,
      event: {
        kind: "config",
        origin,
        config: rig.cache.configs.discovery.snapshotOf(origin)!,
      },
    });
  }
  rig.served.collector.subscribed(last.subscriptions);
  return last;
};

// The session's context, and the config it waits for.
const configure = async (
  t: { r: Renderer; rig: SessionRig },
  context: CheckedRenderRequest,
) => configsNamed(t, await contextTurn(t, context));

// The request as the host delivers one: after the session's config.
const request = async (
  t: { r: Renderer; rig: SessionRig },
  readings = READ,
) => {
  const context = checked();
  await configure(t, context);
  return t.r.answer({
    kind: "event",
    ...readings,
    event: {
      kind: "request",
      id: REQUEST,
      context,
    },
  });
};

// The session's view as the cache holds it, released at once.
function viewOf(rig: SessionRig) {
  const held = rig.cache.holdView(SESSION);
  if (held === null) return null;
  held[Symbol.dispose]();
  return held.view;
}

function presentation(rig: SessionRig, by: Lane) {
  const view = viewOf(rig);
  return view === null
    ? undefined
    : rig.cache.presentations.layout(SESSION, by, view.presentationTargets[by]);
}

const done = (
  r: Renderer,
  { session, id: of }: Pick<Effect, "session" | "id">,
  ok: boolean,
  presentation: Presentation = "presented",
) =>
  r.answer({
    kind: "event",
    ...READ,
    event: {
      kind: "effect-done",
      session,
      of,
      outcome: ok
        ? { kind: "ok", presentation }
        : { kind: "failed", reason: "left" },
    },
  });

// A turn's output, as the turn that threw.
const threw = (output: RendererOutput) => {
  if (output.kind !== "threw") throw new Error("the turn answered");
  return output;
};



// One subscriber drawing a lane, in its first turn.
const DRAWING: LaneViewers = {
  subscribers: 1,
  pointer: null,
  turn: 1,
};

// A follower on `lane` watches the session. Lane B draws Claude Code's own
// statusline, the surface a request's answer is shown on.
const followFeed = (r: Renderer, lane: Lane = "statusline") =>
  handIn(r, {
    kind: "viewers",
    viewers: {
      [SESSION]: {
        lanes: { [lane]: DRAWING },
        shown: true,
        joined: 1,
      },
    },
  });

async function dueTurn(r: Renderer, elapsed = 0) {
  return answered(
    await r.answer({
      kind: "event",
      at: (READ.at + elapsed) as Instant,
      tick: (READ.tick + elapsed) as Tick,
      event: { kind: "due" },
    }),
  );
}

async function dueFrame(r: Renderer, elapsed = 0) {
  const { frames } = await dueTurn(r, elapsed);
  expect(frames).toHaveLength(1);
  const pushed = frames[0];
  if (pushed?.frame.kind !== "drawn") throw new Error("the feed drew no bar");
  expect(pushed.session).toBe(SESSION);
  return pushed.frame;
}

async function restartableRendererHost(context: CheckedRenderRequest) {
  const prior = renderer();
  let current = prior;
  const origin = context.requested;
  const worldState = prior.rig.served.collector.requested(
    context,
    TEST_ENVIRONMENT,
  );
  const { discovery } = prior.rig.cache.configs;
  const published: Subscriptions[] = [];
  const host = rendererHost(
    MAIN_RENDERER,
    systemTimekeeper,
    hostHeld(
      { answer: (input) => current.r.answer(input) },
      systemTimekeeper.monotonic,
    ),
    () => {},
    {
      subscribed: (subscriptions) => void published.push(subscriptions),
      frames: () => {},
      prepare: () => () => {},
      recorded: () => {},
      holding: () => () => {},
    },
    { ...noActs(), configs: discovery },
  );
  cleanups.push(() => host.closeWake());
  const submit = (event: Notification) =>
    host.answer(() => ({ kind: "event", event }));
  const draw = async () => {
    const { effects } = await submit({ kind: "request", id: REQUEST, context });
    return textOf(parseFrame(presentOf(effects).frame));
  };
  expect(await submit({ kind: "context", context, worldState })).toMatchObject({
    kind: "answered",
  });
  const reload = async (file: string) => {
    expect(discovery.landed([file])).toEqual([origin]);
    const config = discovery.snapshotOf(origin);
    if (config === null) throw new Error("missing changed config");
    expect(await submit({ kind: "config", origin, config })).toMatchObject({
      kind: "answered",
    });
  };
  const replace = async () => {
    current = renderer();
    expect(
      await host.start(
        () => ({
          kind: "event",
          event: {
            kind: "start",
            viewers: {},
            sessions: [{ context, worldState }],
          },
        }),
        [],
      ),
    ).toMatchObject({ kind: "answered" });
  };
  return {
    discovery,
    published,
    draw,
    reload,
    replace,
    entry: () => current.rig.cache.getOrCreate(origin),
    hold: () => current.rig.cache.hold(origin),
  };
}

describe("a statusline request", () => {
  test("a replacement keeps the selected plugin build and the current error until valid removal", async () => {
    const context = checked();
    const origin = context.requested;
    const file = path.join(dir, "config.json5");
    const plugin = path.join(dir, "p");
    fs.mkdirSync(plugin);
    fs.writeFileSync(
      path.join(plugin, "plugin.json5"),
      `{
      sources: { marker: { scope: 'session', refresh: { watch: true }, read: { file: { json: true } } } },
      segments: { marker: { template: 'VALID-PLUGIN' } }
    }`,
    );
    fs.writeFileSync(
      file,
      '{ plugins: ["./p/plugin.json5"], root: { h: ["plugins.p.marker"] } }',
    );
    const { discovery, published, draw, reload, replace, entry } =
      await restartableRendererHost(context);
    expect(await draw()).toContain("VALID-PLUGIN");
    const good = discovery.snapshotOf(origin);
    if (good === null) throw new Error("missing accepted config");
    expect(discovery.retainedOf(origin)).toBe("current");
    const originalSources = published.at(-1)?.sources[SESSION];
    expect(originalSources).toEqual([
      expect.objectContaining({ kind: "plugin", source: "plugins.p.marker" }),
    ]);

    const edit = async (text: string) => {
      fs.writeFileSync(file, text);
      await reload(file);
    };
    await edit("{ invalid syntax");
    expect(await draw()).toContain("VALID-PLUGIN");
    expect(discovery.retainedOf(origin)).toBe(good);
    const error = entry().lastError;
    expect(error).not.toBeNull();

    await replace();
    expect(published.at(-1)?.sources[SESSION]).toEqual(originalSources);
    expect(await draw()).toContain("VALID-PLUGIN");
    expect(entry().lastError).toBe(error);
    expect(discovery.retainedOf(origin)).toBe(good);

    await edit(
      "{ segments: { s: { template: 'AFTER-REMOVAL' } }, root: { h: ['s'] } }",
    );
    expect(published.at(-1)?.sources[SESSION]).toEqual([]);
    expect(await draw()).toContain("AFTER-REMOVAL");
    expect(entry().lastError).toBeNull();
    expect(discovery.retainedOf(origin)).toBe("current");
  });

  test("withdrawing project approval replaces the live last-good build even while config is invalid", async () => {
    const context = checked(undefined, "config.json5", {}, dir);
    const origin = context.requested;
    const file = path.join(dir, "config.json5");
    const plugin = path.join(dir, ".cc-candybar", "plugins", "p");
    const folder = path.join(plugin, STORAGE_FOLDER);
    fs.mkdirSync(plugin, { recursive: true });
    fs.writeFileSync(
      path.join(plugin, "plugin.json5"),
      `{
      sources: { marker: { scope: 'session', refresh: { watch: true }, read: { file: { json: true } } } },
      segments: { marker: { template: 'APPROVED-PLUGIN' } }
    }`,
    );
    fs.writeFileSync(file, '{ root: { h: ["repo.p.marker"] } }');
    const state = stateDir({ env: {}, home: dir, tmp: dir });
    const book = repoConfigs(state);
    expect(
      writeStatePlan(book.plan(() => ({ [dir]: "approved" }))),
    ).toMatchObject({ kind: "ok" });
    const { discovery, published, draw, reload, replace, entry, hold } =
      await restartableRendererHost(context);
    expect(discovery.snapshotOf(origin)?.repo).toMatchObject({
      dir,
      standing: "approved",
    });
    expect(await draw()).toContain("APPROVED-PLUGIN");
    expect(published.at(-1)?.managedFolders).toContain(folder);
    fs.writeFileSync(file, "{ invalid syntax");
    await reload(file);
    expect(await draw()).toContain("APPROVED-PLUGIN");
    const error = entry().lastError;
    expect(error).not.toBeNull();

    {
      using drawing = hold();
      expect(writeStatePlan(book.plan(() => ({})))).toMatchObject({
        kind: "ok",
      });
      await reload(repoConfigsPath(state));
      expect(discovery.snapshotOf(origin)?.repo).toMatchObject({
        dir,
        standing: "awaiting",
      });
      expect(published.at(-1)?.managedFolders).toContain(folder);
      expect(drawing.state.config.segments["repo.p.marker"]).toBeDefined();
    }
    const live = await draw();
    const liveFolders = published.at(-1)?.managedFolders;
    expect(entry().lastError).toBe(error);

    await replace();
    expect(await draw()).not.toContain("APPROVED-PLUGIN");
    expect(entry().lastError).toBe(error);
    expect(live).not.toContain("APPROVED-PLUGIN");
    expect(liveFolders).not.toContain(folder);

    fs.writeFileSync(
      file,
      "{ segments: { s: { template: 'RECOVERED' } }, root: { h: ['s'] } }",
    );
    await reload(file);
    expect(await draw()).toContain("RECOVERED");
    expect(entry().lastError).toBeNull();
  });

  test("the bundled fallback follows project discovery while the authored config is invalid", async () => {
    const context = checked(undefined, "config.json5", {}, dir);
    const file = path.join(dir, "config.json5");
    fs.writeFileSync(file, "{ invalid syntax");
    const plugin = path.join(dir, ".cc-candybar", "plugins", "p");
    const definition = path.join(plugin, "plugin.json5");
    const folder = path.join(plugin, STORAGE_FOLDER);
    fs.mkdirSync(plugin, { recursive: true });
    fs.writeFileSync(
      definition,
      `{
      sources: { marker: { scope: 'session', refresh: { watch: true }, read: { file: { json: true } } } }
    }`,
    );
    const { discovery, published, draw, reload, replace, entry } =
      await restartableRendererHost(context);
    const folders = () => published.at(-1)?.managedFolders;
    const fallback = entry().state;
    const error = entry().lastError;
    expect(error).not.toBeNull();
    expect(folders()).not.toContain(folder);

    fs.writeFileSync(file, "\n\n{ another invalid edit");
    await reload(file);
    expect(entry().lastError).not.toBe(error);
    expect(entry().state).toBe(fallback);

    const state = stateDir({ env: {}, home: dir, tmp: dir });
    const book = repoConfigs(state);
    expect(
      writeStatePlan(book.plan(() => ({ [dir]: "approved" }))),
    ).toMatchObject({ kind: "ok" });
    const recorded = book.read();
    await reload(repoConfigsPath(state));
    expect(discovery.snapshotOf(context.requested)?.repo).toMatchObject({
      dir,
      standing: "approved",
    });
    const liveFolders = folders();
    const latestError = entry().lastError;
    await draw();
    await replace();
    expect(folders()).toContain(folder);
    expect(entry().lastError).toBe(latestError);
    expect(liveFolders).toEqual(folders());

    fs.rmSync(plugin, { recursive: true });
    await reload(definition);
    expect(folders()).not.toContain(folder);
    expect(entry().lastError).toBe(latestError);
    expect(book.read()).toEqual(recorded);
    const remaining = folders();
    await replace();
    expect(folders()).toEqual(remaining);
  });

  test("the first warm start declaration keeps a pinned view and an origin retained without a session", async () => {
    const t = renderer();
    const context = checked();
    const inactive = checked(undefined, "inactive-config.json5").requested;
    const offerings = [context.requested, inactive].map((origin) => {
      t.rig.cache.configs.follow(origin);
      const config = t.rig.cache.configs.discovery.snapshotOf(origin);
      if (config === null) throw new Error("the host did not hold the config");
      return { origin, config, retained: "current" as const };
    });
    const first = answered(
      await handIn(t.r, {
        kind: "start",
        viewers: {
          [SESSION]: {
            lanes: { pane: DRAWING },
            shown: true,
            joined: 1,
          },
        },
        sessions: [
          {
            context,
            worldState: t.rig.served.collector.requested(
              context,
              TEST_ENVIRONMENT,
            ),
          },
        ],
        configs: offerings,
      }),
    );

    expect(Object.keys(first.subscriptions.sources)).toEqual([SESSION]);
    expect(first.subscriptions.configs).toEqual(
      expect.arrayContaining([context.requested, inactive]),
    );
    expect((await dueFrame(t.r)).bar.rows.length).toBeGreaterThan(0);
  });

  test("a start whose retained build throws still records the latest offer and opens its session", async () => {
    const home = unreadableHome();
    const t = renderer(undefined, undefined, home.locations);
    const context = checked();
    const origin = context.requested;
    t.rig.cache.configs.follow(origin);
    const config = t.rig.cache.configs.discovery.snapshotOf(origin);
    if (config === null) throw new Error("the host did not hold the config");
    const latest = { ...config, notices: [advisory(["plugin-folder", "retained"], "found after the retained one")] };
    home.unreadable = true;
    threw(
      await handIn(t.r, {
        kind: "start",
        viewers: {},
        sessions: [
          {
            context,
            worldState: t.rig.served.collector.requested(
              context,
              TEST_ENVIRONMENT,
            ),
          },
        ],
        configs: [{ origin, config: latest, retained: config }],
      }),
    );
    expect(t.rig.cache.snapshotFor(origin)).toBe(latest);
    expect(t.rig.served.worldStates.contextOf(SESSION)).not.toBeNull();

    home.unreadable = false;
    answered(await request(t));
    expect(t.rig.cache.getOrCreate(origin).revision.snapshot).toBe(latest);
  });

  test("successive ordinary draws retain the active subscription declaration", async () => {
    const t = renderer();
    const first = answered(await request(t));
    const shown = presentOf(first.effects);
    expect(first.subscriptions.configs).toHaveLength(1);
    expect(Object.keys(first.subscriptions.sources)).toEqual([SESSION]);
    answered(await done(t.r, shown, true));

    const next = answered(await request(t));
    expect(presentOf(next.effects).frame.rows).toEqual(shown.frame.rows);
    expect(next.subscriptions).toBe(first.subscriptions);
  });

  test("still feed draws do not read all active subscriptions again", async () => {
    const t = renderer();
    const mine = checked();
    const second = sessionIdOf("another-session");
    const theirs: CheckedRenderRequest = {
      ...mine,
      hookData: { ...mine.hookData, session_id: second },
    };
    await configure(t, mine);
    answered(
      await handIn(t.r, { kind: "request", id: REQUEST, context: mine }),
    );
    await configure(t, theirs);
    answered(
      await handIn(t.r, { kind: "request", id: REQUEST, context: theirs }),
    );
    const subscribed = await followFeed(t.r);
    expect(Object.keys(subscribed.subscriptions.sources)).toEqual([
      SESSION,
      second,
    ]);
    const declarations = jest.spyOn(t.parts.renderCache, "subscriptions");
    const origins = jest.spyOn(t.parts.renderCache, "origins");
    const sessions = jest.spyOn(t.parts.worldStates, "sessions");
    const holds = jest.spyOn(t.parts.renderCache, "holdView");
    await dueFrame(t.r);
    await dueFrame(t.r, 1_000);
    const still = await dueTurn(t.r, 2_000);
    // The host gets back the very declaration it already follows.
    expect(still.subscriptions).toBe(subscribed.subscriptions);
    expect(declarations).toHaveBeenCalledTimes(0);
    expect(origins).toHaveBeenCalledTimes(0);
    expect(sessions).toHaveBeenCalledTimes(0);
    // The drawn session's view is held, and the other session's never is.
    expect(holds).toHaveBeenCalledWith(SESSION);
    expect(holds).not.toHaveBeenCalledWith(second);
    const retired = answered(
      await handIn(t.r, { kind: "retire", session: second }),
    );
    expect(retired.subscriptions).not.toBe(subscribed.subscriptions);
    expect(Object.keys(retired.subscriptions.sources)).toEqual([SESSION]);
  });

  test("is answered by one present for the statusline, carrying its request and the drawn bar", async () => {
    const { effects, record } = answered(await request(renderer()));
    const present = presentOf(effects);
    expect(present).toMatchObject({
      kind: "present",
      surface: "statusline",
      session: SESSION,
      request: REQUEST,
    });
    expect(present.frame.rows.length).toBeGreaterThan(0);
    // The turn's record is the draw's half of the render event.
    expect(new Map(record).has("at")).toBe(true);
  });

  test.each([true, false])(
    "a render event reports the transcript counts when the hook carries cost: %s",
    async (withCost) => {
      const t = renderer();
      const session = checked();
      const { cost: _cost, ...hookData } = session.hookData;
      const context = withCost ? session : { ...session, hookData };
      const transcript = path.join(dir, "counts.jsonl");
      const line = (extra: object) => JSON.stringify({
        type: "user",
        message: { role: "user", content: "go" },
        timestamp: "2025-01-01T00:00:00Z",
        ...extra,
      });
      fs.writeFileSync(transcript, [
        line({ origin: { kind: "human" } }),
        line({ isMeta: true }),
        line({ origin: { kind: "task-notification" } }),
      ].join("\n") + "\n");
      const provider = new MetricsProvider({ clock: systemTimekeeper });
      const fold = await provider.refresh(SESSION, transcript, "change");
      t.rig.providers.metricsProvider = fakeMetrics(() => fold);
      await t.rig.providers.metricsProvider.refresh(SESSION, transcript);
      await configure(t, context);

      const turn = await handIn(t.r, { kind: "request", id: REQUEST, context });
      const { record } = answered(turn);
      const event = requestEvent("render", [...record], { kind: "ok" }, 0);
      expect(event.line).toContain(
        withCost ? " prompts=1 nonPrompts=2 " : " prompts=- nonPrompts=- ",
      );
    },
  );

  // A restarted renderer: the host releases whatever its first output does
  // not name, a tmux status row included.
  test("starts two live sessions from the same offered config in one turn", async () => {
    const t = renderer();
    const { r, rig } = t;
    const mine = checked();
    const other = sessionIdOf("other-session");
    const theirs: CheckedRenderRequest = {
      ...mine,
      hookData: { ...mine.hookData, session_id: other },
    };
    rig.cache.configs.follow(mine.requested);
    const config = rig.cache.configs.discovery.snapshotOf(mine.requested);
    if (config === null) throw new Error("missing shared start config");
    const output = await r.answer({
      kind: "event",
      ...READ,
      event: {
        kind: "start",
        viewers: {},
        configs: [{ origin: mine.requested, config }],
        sessions: [mine, theirs].map((context) => ({
          context,
          worldState: rig.served.collector.requested(context, TEST_ENVIRONMENT),
        })),
      },
    });
    expect(output.kind).toBe("answered");
    expect(output.subscriptions.configs).toEqual([mine.requested]);
    expect(Object.keys(output.subscriptions.sources).sort()).toEqual(
      [SESSION, other].sort(),
    );
  });

  test("has its context's facts on its context turn's record, which opens with the session", async () => {
    const { record } = await contextTurn(renderer(), checked());
    expect(record[0]).toEqual(["sid", SESSION]);
    expect(new Map(record).get("badArgs")).toMatch(/--bogus/);
    expect(new Map(record).get("encoding")).toBe("frame");
  });

  test("whose view closed after its config turn opens it again at its own context and is answered", async () => {
    const t = renderer();
    const context = checked();
    await configure(t, context);
    // An eviction between the two turns.
    t.rig.cache.retireSession(SESSION);
    expect(viewOf(t.rig)).toBeNull();
    const { effects } = answered(
      await t.r.answer({
        kind: "event",
        ...READ,
        event: {
          kind: "request",
          id: REQUEST,
          context,
        },
      }),
    );
    expect(presentOf(effects)).toMatchObject({ request: REQUEST });
    expect(viewOf(t.rig)?.facts()).toBe(context);
  });

  test("owes a request each pipe event past its hold until an answer has carried it, as its own warning", async () => {
    const event = (text: string, answered: boolean) => ({
      text,
      ...READ,
      answered,
    });
    const cut = event(
      "a launched program's pipe outlived its launch: cut",
      false,
    );
    const unread = event(
      "a launched program's pipe outlived its launch: read",
      true,
    );
    const t = renderer(undefined, () => ({
      ...daemonFactsOf(),
      held: [
        { kind: "launch-pipes", about: cut.text, event: cut },
        { kind: "launch-pipes", about: unread.text, event: unread },
      ],
    }));
    const { effects, record } = answered(
      await request(t, {
        at: (READ.at + DAEMON_EVENT_HOLD_S + 600) as Instant,
        tick: READ.tick,
      }),
    );
    // The answered one is over; the one no answer carried is still owed.
    expect(new Map(record).get("pipeEvent")).toBe("owed");
    expect(presentOf(effects).displayedEvents).toEqual([
      { kind: "launch-pipes", about: cut.text, event: cut },
    ]);
  });

  test("reports which launcher events the statusline drew alongside the frame, one warning each", async () => {
    const event = (text: string) => ({ text, ...READ, answered: false });
    const cut = event("a launched program's pipe outlived its launch: cut");
    const unread = event("a launched program's pipe outlived its launch: read");
    const t = renderer(undefined, () => ({
      ...daemonFactsOf(),
      launcher: {
        kind: "lifeline",
        message: "programs launched now would outlive their launcher",
      },
      held: [
        { kind: "launch-pipes", about: cut.text, event: cut },
        { kind: "launch-pipes", about: unread.text, event: unread },
      ],
    }));
    const { effects, record } = answered(await request(t));
    const facts = new Map(record);
    expect(facts.get("warn")).toBe("lifeline,launch-pipes,launch-pipes");
    expect(facts.get("pipeEvent")).toBe("held,held");
    // Each pipe event is its own fault: one never stands for the other.
    expect(facts.get("faults")).toEqual(expect.stringContaining(cut.text));
    expect(facts.get("faults")).toEqual(expect.stringContaining(unread.text));
    expect(presentOf(effects).displayedEvents).toEqual([
      { kind: "launch-pipes", about: cut.text, event: cut },
      { kind: "launch-pipes", about: unread.text, event: unread },
    ]);
  });

  test("reports which daemon act failure the statusline drew alongside the frame", async () => {
    const event = joinedEvent(null, "copy: pbcopy failed: exit 1", READ.at);
    const t = renderer(undefined, () => ({
      ...daemonFactsOf(),
      held: [{ kind: "act-failed", about: "act-failed", event }],
    }));
    const { effects, record } = answered(await request(t));
    expect(new Map(record).get("warn")).toBe("act-failed");
    expect(presentOf(effects).displayedEvents).toEqual([
      { kind: "act-failed", about: "act-failed", event },
    ]);
  });

  test("draws a daemon task that threw as an error, and reports the event alongside the frame", async () => {
    const task = "session sweep";
    const event = joinedEvent(null, `${task} threw: it broke`, READ.at);
    const t = renderer(undefined, () => ({
      ...daemonFactsOf(),
      held: [{ kind: "task-threw", about: task, event }],
    }));
    const { effects, record } = answered(await request(t));
    const facts = new Map(record);
    expect(facts.get("err")).toBe("Y");
    expect(facts.get("faults")).toEqual(expect.stringContaining(event.text));
    expect(presentOf(effects).displayedEvents).toEqual([
      { kind: "task-threw", about: task, event },
    ]);
  });

  test("records what its frame showed only once the present's effect-done says it arrived", async () => {
    const { r, recorded, rig } = renderer();
    const { effects } = answered(await request({ r, rig }));
    expect(recorded).toEqual([]);
    await done(r, presentOf(effects), true);
    expect(recorded).toEqual([[expect.stringMatching(/--bogus/)]]);
  });

  test("a dropped statusline reply preserves the last delivered layout and segment cells", async () => {
    const t = renderer();
    const first = presentOf(answered(await request(t)).effects);
    expect(presentation(t.rig, "statusline")).toBeUndefined();
    await done(t.r, first, true);
    const record = presentation(t.rig, "statusline");
    const segments = presentation(t.rig, "statusline")?.segments;
    expect(record).toBeDefined();
    const next = presentOf(answered(await request(t)).effects);
    expect(presentation(t.rig, "statusline")).toBe(record);
    await done(t.r, next, false);
    expect(presentation(t.rig, "statusline")).toBe(record);
    expect(presentation(t.rig, "statusline")?.segments).toBe(segments);
  });

  test("a late statusline receipt cannot replace a newer delivered frame", async () => {
    const t = renderer();
    const older = presentOf(answered(await request(t)).effects);
    const newer = presentOf(answered(await request(t)).effects);
    answered(await done(t.r, newer, true));
    const accepted = presentation(t.rig, "statusline");
    expect(accepted).toBeDefined();
    answered(await done(t.r, older, true));
    expect(presentation(t.rig, "statusline")).toBe(accepted);
    expect(t.recorded).toHaveLength(1);
  });

  test("a late confirmed statusline frame can establish the record after a newer write failed", async () => {
    const t = renderer();
    const older = presentOf(answered(await request(t)).effects);
    const newer = presentOf(answered(await request(t)).effects);
    answered(await done(t.r, newer, false));
    expect(presentation(t.rig, "statusline")).toBeUndefined();
    answered(await done(t.r, older, true));
    expect(presentation(t.rig, "statusline")).toBeDefined();
    expect(t.recorded).toHaveLength(1);
  });

  test("records nothing for a present its client never took, and hears of each present once", async () => {
    const { r, recorded, rig } = renderer();
    const present = presentOf(answered(await request({ r, rig })).effects);
    await done(r, present, false);
    expect(recorded).toEqual([]);
    expect(threw(await done(r, present, true)).failure.message).toMatch(
      /no present, change or act on its way/,
    );
  });
});

describe("a draw", () => {
  // [LAW:effects-at-boundaries] What a draw made comes back as values, and
  // only the turn that drew it keeps them.
  test("drawn twice from the same state and instant is the same frame and memory, and leaves the renderer as it found it", async () => {
    const { r, parts, recorded, rig } = renderer();
    const present = presentOf(answered(await request({ r, rig })).effects);
    await done(r, present, true);
    const deliveries = recorded.length;
    const record = presentation(rig, "statusline");
    const cells = presentation(rig, "statusline")?.segments;
    const motion = parts.renderCache.presentations.effects(SESSION, "statusline").lastFrame();
    const warned = parts.renderCache.presentations.diagnostics(
      SESSION,
      "statusline",
    );
    const draw = () => {
      using setup = setUpRender(parts, checked(), READ, []);
      const { drawn, candidate } = drawRender(
        parts,
        setup,
        ANSWERING,
        UNFOLLOWED_FEEDS,
      )("statusline", null, []);
      return { drawn, candidate };
    };
    const first = draw();
    const second = draw();
    expect(second.drawn).toEqual(first.drawn);
    expect(second.candidate).toEqual(first.candidate);
    expect(presentation(rig, "statusline")).toBe(record);
    expect(presentation(rig, "statusline")?.segments).toBe(cells);
    expect(parts.renderCache.presentations.effects(SESSION, "statusline").lastFrame()).toBe(
      motion,
    );
    expect(
      parts.renderCache.presentations.diagnostics(SESSION, "statusline"),
    ).toBe(warned);
    expect(recorded).toHaveLength(deliveries);
  });

  // [LAW:no-ambient-temporal-coupling] A click mode left on is open state as a
  // menu is, so the draw reports it to the idle clock, which ends it.
  test.each([
    ["click", false],
    ["hover", true],
    ["alt", true],
  ])("a session in click mode %s draws a menu shown: %s", async (mode, shown) => {
    const { r, parts, rig } = renderer();
    await request({ r, rig });
    rig.sessionState.set(SESSION, CLICK_MODE_KEY, mode);
    using setup = setUpRender(parts, checked(), READ, []);
    const { candidate } = drawRender(
      parts,
      setup,
      ANSWERING,
      UNFOLLOWED_FEEDS,
    )("statusline", null, []);
    expect(candidate.frame.menu.shown).toBe(shown);
  });
});

describe("a feed's frame", () => {
  // A feed is owed nothing past the hold, where a request is owed what no
  // answer has carried.
  test.each([
    [DAEMON_EVENT_HOLD_S - 1, true],
    [DAEMON_EVENT_HOLD_S + 1, false],
  ])(
    "a pane frame %s seconds after a pipe event shows it: %s",
    async (elapsed, shown) => {
      const event = {
        text: "a launched program's pipe outlived its launch: cut",
        ...READ,
        answered: false,
      };
      const t = renderer(undefined, () => ({
        ...daemonFactsOf(),
        held: [{ kind: "launch-pipes", about: event.text, event }],
      }));
      await configure(t, checked("%1"));
      answered(
        await handIn(t.r, {
          kind: "viewers",
          viewers: {
            [SESSION]: {
              lanes: { pane: DRAWING },
              shown: true,
              joined: 1,
            },
          },
        }),
      );
      const frame = await dueFrame(t.r, elapsed);
      expect(frame.displayedEvents).toEqual(
        shown
          ? [{ kind: "launch-pipes", about: event.text, event }]
          : undefined,
      );
    },
  );

  test.each([false, true])(
    "a pane frame displays the daemon warning while its answered state is %s",
    async (shown) => {
      const event = {
        ...joinedEvent(null, "a daemon act failed", READ.at),
        answered: shown,
      };
      const t = renderer(undefined, () => ({
        ...daemonFactsOf(),
        held: [{ kind: "act-failed", about: "act-failed", event }],
      }));
      await configure(t, checked("%1"));
      answered(
        await handIn(t.r, {
          kind: "viewers",
          viewers: {
            [SESSION]: {
              lanes: { pane: DRAWING },
              shown: true,
              joined: 1,
            },
          },
        }),
      );
      const frame = await dueFrame(t.r);
      expect(frame.displayedEvents).toEqual(
        shown
          ? undefined
          : [{ kind: "act-failed", about: "act-failed", event }],
      );
      const confirmed = answered(
        await done(t.r, { session: SESSION, id: frame.receipt }, true),
      );
      expect(confirmed.record).toContainEqual([
        "faults",
        expect.stringContaining(event.text),
      ]);
    },
  );

  test("whose render threw names the failure for the host to publish", () => {
    const parts = {
      renderCache: {
        holdView: () => null,
        openFailure: () => ({ error: new Error("the view would not open") }),
      },
    } as unknown as RendererParts;
    const frames = renderFrames(
      parts,
      SESSION,
      [
        ["statusline", DRAWING],
        ["pane", DRAWING],
      ],
      30,
      READ,
      UNFOLLOWED_FEEDS,
      () => {
        throw new Error("a failed draw requested a receipt");
      },
    );
    // A view that would not open fails every lane, each naming its own.
    expect(
      frames?.map(([lane, { frame, failure }]) => [lane, frame, failure?.line]),
    ).toEqual(
      (["statusline", "pane"] as const).map((lane) => [
        lane,
        { kind: "failed", message: "the view would not open" },
        expect.stringMatching(new RegExp(`^frame lane=${lane} `)),
      ]),
    );
  });

  test("a due frame records its shown copies only after its receipt is accepted", async () => {
    const t = renderer();
    const { r, recorded, rig } = t;
    await configure(t, checked());
    const by: Lane[] = [];
    const accept = rig.cache.acceptFrame.bind(rig.cache);
    rig.cache.acceptFrame = (id, candidate) => {
      const result = accept(id, candidate);
      if (result !== null) by.push(candidate.surface);
      return result;
    };
    answered(await followFeed(r, "pane"));
    const frame = await dueFrame(r);
    expect(recorded).toEqual([]);
    expect(presentation(rig, "pane")).toBeUndefined();
    const delivered = answered(
      await done(r, { session: SESSION, id: frame.receipt }, true),
    );
    expect(delivered.record).toContainEqual([
      "faults",
      expect.stringContaining("--bogus"),
    ]);
    expect(recorded).toEqual([[expect.stringMatching(/--bogus/)]]);
    expect(by).toEqual(["pane"]);
    const same = await dueFrame(r, 1);
    const confirmed = answered(
      await done(r, { session: SESSION, id: same.receipt }, true),
    );
    expect(confirmed.record).toEqual([]);
  });

  // [LAW:effects-at-boundaries] The record, transitions and animation clock
  // are a surface's own.
  test("leaves the request's record of the view as it was, beside its own", async () => {
    const { r, parts, rig } = renderer();
    const present = presentOf(answered(await request({ r, rig })).effects);
    await done(r, present, true);
    const answeredRecord = presentation(rig, "statusline");
    expect(answeredRecord).toBeDefined();
    answered(await followFeed(r, "pane"));
    const frame = await dueFrame(r);
    expect(presentation(rig, "pane")).toBeUndefined();
    answered(await done(r, { session: SESSION, id: frame.receipt }, true));
    expect(presentation(rig, "statusline")).toBe(answeredRecord);
    const feedRecord = presentation(rig, "pane");
    expect(feedRecord).toBeDefined();
    expect(feedRecord).not.toBe(answeredRecord);
    const nextRequest = presentOf(answered(await request({ r, rig })).effects);
    answered(await done(r, nextRequest, true));
    expect(presentation(rig, "pane")).toBe(feedRecord);
    expect(parts.renderCache.presentations.stats().effects.sessions).toBe(1);
  });

  test("an older feed receipt keeps its layout without moving the newer request's clock", async () => {
    const t = renderer();
    const initial = presentOf(answered(await request(t)).effects);
    answered(await done(t.r, initial, true));
    answered(await followFeed(t.r, "pane"));
    const feed = await dueFrame(t.r, 1);
    const requestFrame = presentOf(
      answered(
        await request(t, {
          at: (READ.at + 3) as Instant,
          tick: (READ.tick + 3) as Tick,
        }),
      ).effects,
    );
    answered(await done(t.r, requestFrame, true));
    const effects = t.rig.cache.presentations;
    const motion = effects.effects(SESSION, "statusline").lastFrame();
    expect(motion.t).toBe(3);
    // Each surface's own clock.
    const clock = (surface: Lane) =>
      effects.effects(SESSION, surface).clockAt((READ.at + 4) as Instant, 2)
        .timeline;
    const newest = clock("statusline");
    const requestLayout = presentation(t.rig, "statusline");

    answered(await done(t.r, { session: SESSION, id: feed.receipt }, true));
    expect(presentation(t.rig, "pane")).toBeDefined();
    expect(presentation(t.rig, "statusline")).toBe(requestLayout);
    expect(effects.effects(SESSION, "statusline").lastFrame()).toBe(motion);
    expect(clock("statusline")).toEqual(newest);
    expect(effects.effects(SESSION, "pane").lastFrame()).not.toBe(motion);
  });

  test("a dropped frame preserves the last accepted layout, cells and copies", async () => {
    const t = renderer();
    const context = checked();
    fs.writeFileSync(
      path.join(dir, "config.json5"),
      JSON.stringify({
        variables: {
          modelName: {
            kind: "input",
            path: "model.display_name",
            type: "string",
          },
        },
        segments: {
          base: { template: "BASE" },
          added: { template: "ADDED", when: '{{ eq .modelName "expanded" }}' },
        },
        root: { h: ["base", "added"] },
      }),
    );
    await configure(t, context);
    answered(await followFeed(t.r, "pane"));
    const first = await dueFrame(t.r);
    expect(textOf(parseFrame(first.bar))).not.toContain("ADDED");
    answered(await done(t.r, { session: SESSION, id: first.receipt }, true));
    const view = viewOf(t.rig)!;
    const prior = presentation(t.rig, "pane");
    expect(prior).toBeDefined();
    const deliveries = t.recorded.length;

    await configure(t, {
      ...context,
      hookData: {
        ...context.hookData,
        model: { id: "fixture", display_name: "expanded" },
      },
    });
    const next = await dueFrame(t.r, 2);
    expect(textOf(parseFrame(next.bar))).toContain("ADDED");
    expect(viewOf(t.rig)).toBe(view);
    expect(presentation(t.rig, "pane")).toBe(prior);
    answered(await done(t.r, { session: SESSION, id: next.receipt }, false));
    expect(presentation(t.rig, "pane")).toBe(prior);
    expect(presentation(t.rig, "pane")?.segments).toBe(prior?.segments);
    expect(t.recorded).toHaveLength(deliveries);
  });

  test("a frame no display showed records why", async () => {
    const t = renderer();
    await configure(t, checked());
    answered(await followFeed(t.r, "pane"));
    const frame = await dueFrame(t.r);
    const lost = answered(
      await done(t.r, { session: SESSION, id: frame.receipt }, false),
    );
    expect(lost.record).toEqual(
      expect.arrayContaining([
        ["delivery", "failed"],
        ["reason", "left"],
      ]),
    );
  });

  test("a presented frame whose view the renderer let go records that it was not accepted", async () => {
    const t = renderer();
    await configure(t, checked());
    answered(await followFeed(t.r, "pane"));
    const frame = await dueFrame(t.r);
    answered(await handIn(t.r, { kind: "retire", session: SESSION }));
    const late = answered(
      await done(t.r, { session: SESSION, id: frame.receipt }, true),
    );
    expect(late.record).toContainEqual(["presentation", "unaccepted"]);
  });

  // The click error is owed past its hold to Claude Code's statusline, so a
  // pane's frame that showed it leaves it owed there.
  test.each([
    ["pane", false],
    ["statusline", true],
  ] as const)(
    "a presented %s frame that showed the click error answers it: %s",
    async (lane, answers) => {
      const t = renderer();
      await configure(t, checked());
      holdClickError(t.rig.sessionState, SESSION, "the click failed", READ.at);
      answered(await followFeed(t.r, lane));
      const frame = await dueFrame(t.r);
      answered(await done(t.r, { session: SESSION, id: frame.receipt }, true));
      expect(lastClickError(t.rig.sessionState, SESSION)?.answered).toBe(
        answers,
      );
    },
  );

  test("draws unsigned clickable addresses for the host to publish", async () => {
    const t = renderer();
    await configure(t, checked());
    answered(await followFeed(t.r, "pane"));
    const frame = await dueFrame(t.r);
    const links = linksOf(parseFrame(frame.bar)).filter(({ url }) =>
      isBarLink(url),
    );
    expect(links.length).toBeGreaterThan(0);
    for (const { url } of links)
      expect(TEST_SIGNER.openLink(url)).toMatchObject({
        kind: "failed",
        reason: expect.stringContaining("no signature"),
      });
    answered(await done(t.r, { session: SESSION, id: frame.receipt }, false));
  });

  // A feed that opens again draws its first frame, fading nothing in from
  // what the closed one last showed: the host no longer offers it.
  test("whose feed's turn passed leaves no record of it, and the request's stands", async () => {
    const { r, rig } = renderer();
    const present = presentOf(answered(await request({ r, rig })).effects);
    await done(r, present, true);
    answered(await followFeed(r, "pane"));
    const frame = await dueFrame(r);
    answered(await done(r, { session: SESSION, id: frame.receipt }, true));
    const shown = presentation(rig, "pane");
    expect(shown).toBeDefined();
    // A frame whose turn passed before its delivery is not the record, and
    // the reason is said.
    const pending = await dueFrame(r, 1);
    const turned = answered(
      await done(r, { session: SESSION, id: pending.receipt }, true, "turned"),
    );
    expect(turned.record).toContainEqual(["presentation", "turned"]);
    expect(presentation(rig, "pane")).toBe(shown);
    answered(
      await r.answer({
        kind: "event",
        ...READ,
        event: { kind: "due" },
        presentation: {
          order: 1000,
          sessions: [
            { session: SESSION, revision: 0, bases: { statusline: present.id } },
          ],
        },
      }),
    );
    expect(presentation(rig, "pane")).toBeUndefined();
    expect(presentation(rig, "statusline")).toBeDefined();
  });

  // A wake while a frame is out is owed a frame after it, so a draw that woke
  // its own feed would keep a still bar drawing at the moving rate.
  test("moves nothing its feed wakes for: neither the view's data nor the session's state", async () => {
    const { r, parts, changed, rig } = renderer();
    answered(await request({ r, rig }));
    const candidates: Delivery[] = [];
    const draw = (at: Instant) =>
      renderFrames(
        parts,
        SESSION,
        [["pane", DRAWING]],
        MOVING_FPS,
        { at, tick: 0 as Tick },
        UNFOLLOWED_FEEDS,
        (candidate) => {
          candidates.push(candidate);
          return { id: parts.mint() };
        },
      )?.[0]?.[1];
    const changedBefore = changed.length;
    const revision = rig.sessionState.latestRevision();
    expect(draw(AT)?.failure).toBeNull();
    expect(draw((AT + 1) as Instant)?.failure).toBeNull();
    expect(candidates).toHaveLength(2);
    expect(presentation(rig, "pane")).toBeUndefined();
    expect(changed.slice(changedBefore)).toEqual([]);
    expect(rig.sessionState.latestRevision()).toBe(revision);
  });
});

// [LAW:one-source-of-truth] Each surface is drawn its own frame, from the
// session's state and its own pointer and accepted presentation.
describe("each surface's frame", () => {
  // A pane under a pointer standing on the `open` action, delivering every
  // gesture a mode stands for.
  const hovered: Pointer = {
    gestures: ["left", "alt+left", "hover"],
    hover: "open",
  };
  // `tip` shows only where the pointer stands on `open`, wearing an effect
  // of its own, so its clock is a placement's.
  const HOVER_TIP = {
    actions: { open: { set: "panel", to: "open" } },
    variables: { panel: { kind: "state", key: "panel", default: "shut" } },
    segments: {
      opener: { template: '{{ action "open" "▸ panel" }}' },
      tip: { template: "TIP", when: '{{ eq .hover "open" }}' },
    },
    root: {
      h: ["opener", { seg: "tip", id: "tipTag", settings: { effect: "pulse" } }],
    },
  };

  async function surfaces() {
    const t = renderer();
    const context = checked();
    fs.writeFileSync(
      path.join(dir, "config.json5"),
      JSON.stringify(HOVER_TIP),
    );
    await configure(t, context);
    // One surface's frame drawn `elapsed` seconds in, kept only by `accept`.
    // Every lane named drawn in one call, as a feed draws them at one tick.
    const drawAll = (
      lanes: ReadonlyArray<readonly [Lane, Pointer | null]>,
      elapsed: number,
    ) => {
      const deliveries: Delivery[] = [];
      const drawn = renderFrames(
        t.parts,
        SESSION,
        lanes.map(([lane, pointer]) => [lane, { ...DRAWING, pointer }] as const),
        MOVING_FPS,
        {
          at: (READ.at + elapsed) as Instant,
          tick: (READ.tick + elapsed) as Tick,
        },
        UNFOLLOWED_FEEDS,
        (made) => {
          deliveries.push(made);
          return { id: t.parts.mint() };
        },
      );
      if (drawn === null) throw new Error("the session drew no bar");
      return drawn.map(([surface, { frame }], i) => {
        const delivery = deliveries[i];
        if (frame.kind !== "drawn" || delivery === undefined)
          throw new Error(`the ${surface} drew no bar`);
        return { surface, frame, candidate: delivery.candidate };
      });
    };
    const draw = (surface: Lane, pointer: Pointer | null, elapsed: number) => {
      const [{ frame, candidate }] = drawAll([[surface, pointer]], elapsed) as [
        ReturnType<typeof drawAll>[number],
      ];
      return {
        bar: frame.bar,
        text: textOf(parseFrame(frame.bar)),
        own: candidate.frame.motion.frame.own,
        accept: () =>
          expect(
            t.parts.renderCache.acceptFrame(frame.receipt, candidate),
          ).not.toBeNull(),
      };
    };
    return { t, draw, drawAll };
  }

  // [LAW:one-source-of-truth] A feed draws every lane following the session
  // from one setup; each lane's frame is still its own.
  test("draws each lane in one call the frame its own draw would be", async () => {
    const { draw, drawAll } = await surfaces();
    const together = drawAll(
      [
        ["statusline", null],
        ["pane", hovered],
      ],
      0,
    );
    expect(together.map(({ surface, frame }) => [surface, frame.bar])).toEqual([
      ["statusline", draw("statusline", null, 0).bar],
      ["pane", draw("pane", hovered, 0).bar],
    ]);
  });

  test("reads its own surface's hover and gestures: the pane draws the hovered tip and no mode button, the statusline the button and no tip", async () => {
    const { draw } = await surfaces();
    const pane = draw("pane", hovered, 0);
    const line = draw("statusline", null, 0);
    expect(pane.text).toContain("TIP");
    expect(pane.text).not.toContain("☝");
    expect(line.text).not.toContain("TIP");
    expect(line.text).toContain("☝");
  });

  // [LAW:verifiable-goals] Purity across surfaces: a surface's next frame is
  // the same whether or not another surface's frame was accepted between.
  test("is the same whether or not another surface's frame, drawing other placements, was accepted in between", async () => {
    const { draw } = await surfaces();
    draw("pane", hovered, 0).accept();
    const pane = draw("pane", hovered, 2);
    const line = draw("statusline", null, 3);
    draw("statusline", null, 1).accept();
    // The tip only the pane draws keeps its clock across the statusline's
    // frame, which draws no tip.
    const paneAfter = draw("pane", hovered, 2);
    expect(paneAfter.bar).toEqual(pane.bar);
    expect(paneAfter.own).toEqual([
      expect.objectContaining({ placement: "tipTag", t: 2 }),
    ]);
    draw("pane", hovered, 2.5).accept();
    expect(draw("statusline", null, 3).bar).toEqual(line.bar);
  });

  // [LAW:no-ambient-temporal-coupling] The idle period that ends a click mode
  // is the session's, so a surface that delivers the mode's gesture itself,
  // and draws in plain click, still reports the mode as open.
  test("reports a stored click mode to the idle clock on a surface that delivers its gesture", async () => {
    const { t, draw } = await surfaces();
    t.rig.sessionState.set(SESSION, CLICK_MODE_KEY, "alt");
    using setup = setUpRender(t.parts, checked(), READ, []);
    const { candidate } = drawRender(
      t.parts,
      setup,
      { by: "feed", fps: MOVING_FPS },
      UNFOLLOWED_FEEDS,
    )("pane", hovered, []);
    expect(candidate.frame.menu.shown).toBe(true);
    expect(draw("statusline", null, 0).text).toContain("⌥");
    expect(draw("pane", hovered, 0).text).not.toContain("⌥");
  });
});

test("a request answered while a pane follows is the whole bar", async () => {
  const t = renderer();
  answered(await followFeed(t.r, "pane"));
  const present = presentOf(answered(await request(t)).effects);
  const followed = await dueFrame(t.r);
  // Only the rate cell tells them apart: a request is polled, a feed pushed.
  const rateless = (bar: typeof present.frame) =>
    textOf(parseFrame(bar)).replace(/ *(polled|≤\d+ fps) */, " RATE ");
  expect(rateless(present.frame)).toBe(rateless(followed.bar));
  expect(textOf(parseFrame(present.frame))).toContain("polled");
});

describe("the world state the host hands in", () => {
  test("is what the session's view draws from, and an older seq is refused", async () => {
    const t = renderer();
    await request(t);
    const held = t.rig.served.worldStates.of(SESSION);
    const next = {
      ...held,
      seq: held.seq + 1,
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
    expect(
      threw(await handIn(t.r, { kind: "world-state", worldState: held }))
        .failure.message,
    ).toMatch(/does not follow the held seq/);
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
      worldState: { ...held, seq: held.seq + 1 },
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
    // A new context can start below the seq the retired document had.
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
    MAIN_RENDERER,
    systemTimekeeper,
    hostHeld(
      hearingEvents(t.r, ({ event }) => {
        if (event.kind !== "viewers") seen.push(event);
      }),
    ),
    () => {},
    unfollowedCollector(t.rig.served.collector),
    {
      ...noActs(),
      unheard: (text) => void t.logged.push(text),
      configs: {
        ...NO_CONFIGS,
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
        () => {},
        checkoutLocation,
        checked(),
        TEST_ENVIRONMENT,
        REQUEST,
        { waitEndsAt: systemTimekeeper.monotonic() + 5000, gone: () => false },
        [],
      ),
    {
      drain: () =>
        host.answer(() => ({
          kind: "event",
          event: { kind: "viewers", viewers: {} },
        })),
    },
  );
}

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
      MAIN_RENDERER,
      systemTimekeeper,
      hostHeld(hearingEvents(t.r, (input) => kinds.push(input.event.kind))),
      () => {},
      unfollowedCollector(t.rig.served.collector),
      { ...noActs(), configs: t.rig.cache.configs.discovery },
    );
    cleanups.push(() => host.closeWake());
    // Its origin's config was delivered, so the next context opens the view itself.
    const context = checked();
    const worldState = t.rig.served.collector.requested(
      context,
      TEST_ENVIRONMENT,
    );
    expect(
      await host.answer(() => ({
        kind: "event",
        event: { kind: "context", context, worldState },
      })),
    ).toMatchObject({ kind: "answered" });
    expect(kinds.splice(0)).toEqual(["context", "config"]);
    t.rig.cache.holdSession = () => {
      throw new Error("the opening broke");
    };
    const facts: Array<readonly [string, string]> = [];
    const answered = await answerStatusline(
      host,
      publishingFrames(TEST_SIGNER),
      t.rig.served.collector,
      systemTimekeeper,
      new AbortController().signal,
      () => {},
      checkoutLocation,
      checked(),
      TEST_ENVIRONMENT,
      REQUEST,
      { waitEndsAt: systemTimekeeper.monotonic() + 5000, gone: () => false },
      facts as never,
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
    reply.settled(true);
    await ask.drain();
    expect(seen.filter((event) => event.kind === "effect-done")).toEqual([
      expect.objectContaining({
        kind: "effect-done",
        session: SESSION,
        // The host's verdict: Claude Code's statusline shows the answer.
        outcome: { kind: "ok", presentation: "presented" },
      }),
    ]);
    expect(t.recorded).toHaveLength(1);
  });

  test("a failed config ends the original cold render before it waits or draws", async () => {
    const t = renderer();
    const apply = t.rig.cache.configure.bind(t.rig.cache);
    let broken = true;
    t.rig.cache.configure = (origin, snapshot) => {
      if (!broken) return apply(origin, snapshot);
      broken = false;
      throw new Error("config load broke");
    };
    const waits = jest.spyOn(t.rig.served.collector, "moved");
    const seen: Event[] = [];
    const ask = productionAnswer(t, seen);
    const reply = await ask();
    expect(reply.resp).toMatchObject({
      ok: false,
      error: "renderer main: its config turn: config load broke",
    });
    reply.settled(true);
    await ask.drain();
    expect(seen.map((event) => event.kind)).toEqual(["context", "config"]);
    expect(waits).not.toHaveBeenCalled();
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
    reply.settled(true);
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
    ready.settled(false);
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
    ready.settled(true);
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
      const session = clicked.hookData.session_id;
      const time = heldClock(new Date(0));
      let refuseFirstSnapshot = true;
      const host = rendererHost(
        MAIN_RENDERER,
        time,
        hostHeld(rendererOf(), time.monotonic),
        () => {},
        unfollowedCollector({ subscribed() {}, holding: () => () => {} }),
        {
          ...noActs(),
          configs: {
            ...NO_CONFIGS,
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
        host.answer(() => ({
          kind: "event",
          event: {
            kind: "context",
            context,
            worldState: worldStateOf(context.hookData.session_id),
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
      const result = await host.answerClick(session, () => ({
        kind: "event",
        actsOn: "desktop",
        event: { kind: "click", placementSeed: "test-click", click, context: heardContextOf(clicked) },
      }));
      expect(result).toMatchObject({
        kind: "threw",
        failure: { message: expect.stringContaining("nothing to undo") },
      });
      expect(await host.command({ kind: "stats" })).toMatchObject({
        stats: { rendererTurns: { parked: 0 } },
      });
      const drawn = await host.answer(() => ({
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

  test("a world state handed in while its context is parked is taken in its order, and the config turn opens the view at it", async () => {
    const t = renderer();
    const parked = answered(await contextTurn(t, checked()));
    const held = t.rig.served.worldStates.of(SESSION);
    const next = { ...held, seq: held.seq + 1 };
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
    expect(viewOf(t.rig)?.facts()).toBe(current);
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
  test("each reaches the renderer with the world state read at its own keys, and both answers draw the newest request's", async () => {
    const t = renderer();
    // The pane's tmux session, answered when the case lands it.
    const landings = new Map<string, () => void>();
    const tmux = fakeTmux(
      (_holds, hint) =>
        new Promise((resolve) =>
          landings.set(hint.pane, () => resolve(ok(`on ${hint.pane}`))),
        ),
    );
    t.rig.providers.tmuxService.declare = tmux.declare as never;
    const requests: WorldState[] = [];
    const drawings: RequestId[] = [];
    const host = rendererHost(
      MAIN_RENDERER,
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
      { ...noActs(), configs: t.rig.cache.configs.discovery },
    );
    t.rig.served.route(host);
    const ask = (pane: string, id: number) =>
      answerStatusline(
        host,
        publishingFrames(TEST_SIGNER),
        t.rig.served.collector,
        systemTimekeeper,
        new AbortController().signal,
        () => {},
        checkoutLocation,
        drawingTmuxSession(checked(pane, `${id}.json5`)),
        TEST_ENVIRONMENT,
        id as RequestId,
        {
          waitEndsAt: systemTimekeeper.monotonic() + 10_000,
          gone: () => false,
        },
        [],
      );

    let firstAnswered = false;
    const first = ask("%1", 1).then((a) => {
      firstAnswered = true;
      return a;
    });
    // The second arrives while the first waits on its pane.
    const second = ask("%2", 2);
    // Each config reaches the renderer as its turn in the mailbox comes.
    await new Promise((resolve) => setImmediate(resolve));
    expect(requests.map((w) => w.builtins.tmux.kind)).toEqual([
      "pending",
      "pending",
    ]);
    // The pane the session left lands: nothing reads it, so the first still
    // waits, now on the newest request's pane.
    landings.get("%1")!();
    await new Promise((resolve) => setImmediate(resolve));
    expect(firstAnswered).toBe(false);
    landings.get("%2")!();
    const answered = await Promise.all([first, second]);
    for (const answer of answered) {
      expect(answer.resp).toMatchObject({ ok: true });
      answer.settled(true);
    }
    // Each drew once with its pane unread, and again as the wait ended.
    expect([...drawings].sort()).toEqual([1, 1, 2, 2]);
    const view = viewOf(t.rig)!;
    expect(view.facts().hints.tmux?.pane).toBe("%2");
    expect(view.source.facts().builtins.tmux).toMatchObject({
      kind: "ok",
      value: { session: "on %2" },
    });
  });
});

test("overlapping requests draw the latest pane with each client's width, then a feed and a regular request use the live width", async () => {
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

  // The test releases the older request last, after the newer pane's read.
  const landings = new Map<string, () => void>();
  const tmux = fakeTmux(
    (_holds, hint) =>
      new Promise((resolve) =>
        landings.set(hint.pane, () => resolve(ok(`on ${hint.pane}`))),
      ),
  );
  t.rig.providers.tmuxService.declare = tmux.declare as never;
  const contexts: WorldState[] = [];
  const drawings: RequestId[] = [];
  const collector = t.rig.served.collector;
  const host = rendererHost(
    MAIN_RENDERER,
    systemTimekeeper,
    hostHeld(
      hearingEvents(t.r, ({ event }) => {
        if (event.kind === "context") contexts.push(event.worldState);
        if (event.kind === "request") drawings.push(event.id);
      }),
    ),
    () => {},
    unfollowedCollector(collector),
    { ...noActs(), configs: t.rig.cache.configs.discovery },
  );
  t.rig.served.route(host);
  let resumeOlder = (): void => {};
  const olderCanDraw = new Promise<void>((resolve) => {
    resumeOlder = resolve;
  });
  let olderSourcesReady = false;
  const earlierCollector = {
    requested: collector.requested.bind(collector),
    holding: collector.holding.bind(collector),
    moved: async (...args: Parameters<typeof collector.moved>) => {
      const moved = await collector.moved(...args);
      olderSourcesReady = true;
      await olderCanDraw;
      return moved;
    },
  };
  const ask = (
    context: CheckedRenderRequest,
    id: number,
    sources: typeof earlierCollector,
  ) =>
    answerStatusline(
      host,
      publishingFrames(TEST_SIGNER),
      sources,
      systemTimekeeper,
      new AbortController().signal,
      () => {},
      checkoutLocation,
      context,
      TEST_ENVIRONMENT,
      id as RequestId,
      { waitEndsAt: systemTimekeeper.monotonic() + 10_000, gone: () => false },
      [],
    );

  const first = ask(narrow, 1, earlierCollector);
  const second = ask(wide, 2, collector);
  await new Promise((resolve) => setImmediate(resolve));
  expect(contexts.map((w) => w.builtins.tmux.kind)).toEqual([
    "pending",
    "pending",
  ]);
  landings.get("%1")!();
  await new Promise((resolve) => setImmediate(resolve));
  expect(olderSourcesReady).toBe(false);
  landings.get("%2")!();
  const newer = await second;
  resumeOlder();
  const older = await first;
  // Each drew once with its pane unread; then the newer drew as its pane
  // landed, and the older once the case let it.
  expect(drawings).toEqual([1, 2, 2, 1]);
  const expectFrame = (resp: typeof newer.resp) => {
    if (!resp.ok || !("frame" in resp))
      throw new Error(`expected a frame: ${JSON.stringify(resp)}`);
    return parseFrame(resp.frame);
  };
  const wideFrame = expectFrame(newer.resp);
  const narrowFrame = expectFrame(older.resp);
  const label = (request: CheckedRenderRequest) =>
    `width=${renderWidth(request.hints)} pane=%2 world=on %2`;
  expect(textOf(narrowFrame)).toContain(label(narrow));
  expect(textOf(wideFrame)).toContain(label(wide));
  expect(narrowFrame.rows.length).toBeGreaterThan(wideFrame.rows.length);
  for (const answer of [newer, older]) answer.settled(true);

  const view = viewOf(t.rig)!;
  expect(view.facts().hints).toMatchObject({
    tmux: { pane: "%2" },
    termCols: 200,
  });
  expect(view.source.facts().builtins.tmux).toMatchObject({
    kind: "ok",
    value: { session: "on %2" },
  });
  expect(view.source.payload().term.cols).toBe(renderWidth(wide.hints));
  answered(await followFeed(t.r));
  const feed = await dueFrame(t.r);
  expect(textOf(parseFrame(feed.bar))).toContain(label(wide));
  answered(await done(t.r, { session: SESSION, id: feed.receipt }, true));

  const again = await ask(wide, 3, collector);
  expect(textOf(expectFrame(again.resp))).toContain(label(wide));
  again.settled(true);
});

test("diagnostics use the requesting client's rows or its own default ceiling", async () => {
  const t = renderer();
  const current = checked(undefined, "config.json5", { termRows: 18 });
  // An error of many lines, so a viewer open on it fills any ceiling.
  fs.writeFileSync(
    path.join(dir, "config.json5"),
    JSON.stringify({
      root: { h: Array.from({ length: 30 }, (_, i) => `missing${i}`) },
    }),
  );
  await configure(t, current);
  const draw = (terminal: Pick<ReaderRenderRequest, "termRows">) => {
    using setup = setUpRender(t.parts, current, READ, [], terminal);
    return drawRender(
      t.parts,
      setup,
      ANSWERING,
      UNFOLLOWED_FEEDS,
    )("statusline", null, []).drawn.body.rows;
  };
  // Shows the viewer where a click on the drawn bar would: the first link
  // whose description starts `described` (any link, when empty).
  const viewing = (described: string) => {
    const opens = draw({})
      .flatMap((row) => row.runs)
      .flatMap(({ link }) =>
        typeof link === "object" &&
        link?.kind === "action" &&
        (described === "" || link.description?.startsWith(described))
          ? link.effects
          : [],
      )
      .flatMap((effect) => ("args" in effect ? [effect.args] : []))
      .find((args) => args[1] === DIAGNOSTICS_VIEWING);
    if (opens === undefined) throw new Error(`no ${described} link`);
    t.rig.sessionState.set(SESSION, DIAGNOSTICS_VIEWING, opens[2]!);
  };
  // The indicator opens the first message, the flag; its › steps to the
  // config's error.
  viewing("");
  viewing("show diagnostic 2");
  for (const [terminal, rows] of [
    [{ termRows: 4 }, 4],
    [{}, MAX_VIEWER_ROWS],
  ] as const)
    expect(draw(terminal)).toHaveLength(rows);
});

describe("a click", () => {
  // A click on the rig's session's link, delivered by the CLI.
  const click = (
    verb: string,
    live: CheckedRenderRequest | null = null,
  ): Event => ({
    kind: "click", placementSeed: "test-click",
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
        globals: { experimentalStatusline: true },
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
    const moved = { ...config, notices: [advisory(["plugin-folder", "host"], "a notice the host found")] };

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
        globals: { experimentalStatusline: true },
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
    t.rig.cache.refreshEditedView(SESSION);
    // The host found the file edited, and a notice beside it. The draft pins
    // the file's text and takes the rest of what the host found.
    const NOTICE = advisory(["plugin-folder", "sibling"], "a shadowed sibling was found");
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
    expect(threw(await handIn(t.r, click("act", context))).failure.message).toContain(
      "no configuration for this click",
    );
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
    expect(viewOf(t.rig)?.facts()).toBe(context);
    expect(acted).not.toHaveBeenCalled();
    answered(await handIn(t.r, click("act", context)));
    expect(acted).toHaveBeenCalledTimes(1);
  });

  test("a late config after retirement runs no handler for an earlier refused click", async () => {
    const acted = jest.fn();
    const t = renderer({ ...NO_VERBS, click: acted });
    const context = checked();
    const waiting = answered(await contextTurn(t, context));
    expect(threw(await handIn(t.r, click("act", context))).failure.message).toContain(
      "no configuration for this click",
    );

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
    // The host records what it knows of the click; this act waited on nothing.
    expect(record).toEqual([]);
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

describe("the idle close", () => {
  test("closes, in a due turn, the menus of each session idle past its timeout, with no effect", async () => {
    const closed: Array<[string, number]> = [];
    const t = renderer({
      ...NO_VERBS,
      closeIdle: (sessionId, _latest, { idleS }) => {
        closed.push([sessionId, idleS]);
      },
    });
    t.parts.menuIdle.drew(SESSION, 0 as Tick, true, 30);
    const due = (tick: number) =>
      t.r.answer({
        kind: "event",
        at: AT,
        tick: tick as Tick,
        event: { kind: "due" },
      });
    expect(answered(await due(29)).effects).toEqual([]);
    expect(closed).toEqual([]);
    const { effects, wake } = answered(await due(30));
    expect(effects).toEqual([]);
    expect(closed).toEqual([[SESSION, 30]]);
    // Taken as closed: no close is due until a draw shows a menu again.
    expect(wake).toBeNull();
    expect(answered(await due(1000)).effects).toEqual([]);
    expect(closed).toHaveLength(1);
  });
});
