import { keepsHost } from "../helpers/keeps-host";
import { QUIET_OBSERVERS } from "../helpers/quiet-observers";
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

import { listResolvablePaletteNames } from "../../src/themes/policy";
import { originKey } from "../../src/config-hint";
import { SETTINGS_TRANSITION_KEY } from "../../src/config/reserved-names";
import type { SettingsTransition } from "../../src/renderer-interface/settings-transition";
import { placementSeedOf } from "../../src/config/layout-ops";
import { fakeMetrics } from "../../scripts/lib/draw-fixtures/payload-owners";
import { MetricsProvider } from "../../src/daemon/cache/metrics-provider";
import { requestEvent } from "../../src/daemon/foundations/request-event";
import { checkoutLocation } from "../../src/utils/git-root";
import { TEST_ENV } from "../helpers/session-environment";
import { TEST_ENVIRONMENT } from "../helpers/session-environment";
import { requestedDocument } from "../helpers/collected";
import { daemonFactsOf } from "../../scripts/lib/draw-fixtures/daemon-facts";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  PROTOCOL_VERSION,
  type ReaderRenderRequest,
} from "../../src/daemon/foundations/protocol";
import { checkRenderRequest } from "../../src/daemon/render-checkpoint";
import type {
  Effect,
  Event,
  Notification,
  Renderer,
  RendererOutput,
  RequestId,
  Subscriptions,
} from "../../src/renderer-interface/interface";
import { mainRenderer } from "../../src/renderer/main";
import { takenRequestOf } from "../../src/renderer/world-states";
import {
  drawRender,
  windowFrame,
  renderFrame,
  setUpRender,
  type Delivery,
  type RendererParts,
} from "../../src/renderer/draw-bar";
import { FEED_PERIODS, Feeds } from "../../src/renderer/feeds";
import { renderWidth } from "../../src/renderer/render-payload";
import { composeBar, parseFrame, plainOf, textOf } from "../../src/render/frame";
import { hitMapOf } from "../../src/render/hit-map";
import { viewLanes } from "../../src/renderer/draw-bar";
import { LEVEL_KEY } from "../../src/config/view-level";
import { ASKER_GROUPS, askerOf } from "../helpers/level-groups";
import { DISCLOSURE_CLOSED } from "../../src/config/disclosure";
import type { Layer } from "../../src/config/config-snapshot";
import { MAX_VIEWER_ROWS } from "../../src/render/diagnostics";
import { cellWidth } from "../../src/render/picker";
import { stripRowsOf } from "../../src/render/statusline-geometry";
import { DIAGNOSTICS_VIEWING } from "../../src/config/door";
import { NO_DISPLAY_ISSUES } from "../../scripts/lib/draw-fixtures/displays";
import { viewerLink } from "../helpers/diagnostics-viewer";
import { effectsOf } from "../helpers/click";
import {
  MOVING_FPS,
  UNFOLLOWED_FEEDS,
  type Drawing,
  type Lane,
} from "../../src/config/lanes";
import { nodeClientHint } from "../../src/client-hint";
import {
  holdClickError,
  CLICK_ERROR_HOLD_S,
} from "../../src/daemon/foundations/click-error";
import { SETTINGS_ANCHOR, SETTINGS_OPEN } from "../../src/config/door";
import { CLICK_MODE_KEY } from "../../src/config/click-mode";
import { NO_VERBS, rendererParts } from "../helpers/renderer-parts";
import {
  heardContextOf,
  type CheckedRenderRequest,
  type SessionContext,
} from "../../src/renderer-interface/request-context";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import type { Instant, Tick } from "../../src/utils/instant";
import {
  AT,
  PROJECT,
  SESSION,
  rigHook,
  sessionRig,
  type SessionRig,
} from "../helpers/session-rig";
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
import { locs } from "../helpers/host";
import type { Locations } from "../../src/config/loader/chain-places";
import { advisory } from "../../src/config/loader/diagnostics";
import { fakeTmux } from "../../scripts/lib/draw-fixtures/payload-owners";
import { rendererHost, type HostWorld } from "../../src/daemon/renderer-host";
import type {
  MainRendererParts,
  RendererVerbs,
} from "../../src/renderer/verbs/port";
import { answerStatusline } from "../../src/daemon/statusline-answer";
import { publishingFrames } from "../../src/daemon/foundations/frame-publication";
import { TEST_SIGNER } from "../helpers/link-signer";
import { linksOf } from "../../src/click/read";
import {
  admitClick,
  encodeSegments,
  isBarLink,
  VERB_UNDO,
} from "../../src/click/wire";
import type {
  DaemonFacts,
  DisplayFacts,
  WorldState,
} from "../../src/facts/world-state";
import type { RequestFacts } from "../../src/daemon/foundations/request-event";
import { DAEMON_EVENT_HOLD_S, joinedEvent } from "../../src/utils/event-hold";
import {
  repoConfigs,
  repoConfigsPath,
} from "../../src/daemon/config-discovery/repo-configs";
import { stateDir } from "../../src/daemon/paths";
import { STORAGE_FOLDER } from "../../src/config/loader/plugins";
import { writeStatePlan } from "../helpers/state-file";
import { paneHint, tmuxEnvOf } from "../../src/tmux-hint";
import { environmentKey } from "../../src/daemon/foundations/session-env";
import {
  hearingEvents,
  hostHeld,
  NO_ACTS,
  NO_STORES,
  NOTHING_STORED,
  unfollowedCollector,
} from "../helpers/renderers";
import { hungUpBefore, TAKEN } from "../../src/daemon/foundations/delivery";
import { mainChain } from "../helpers/transcript-records";
import { transcriptWindows } from "../helpers/transcript-windows";
import { keyedEnvironment } from "../../src/daemon/foundations/session-env";
import { nothingHeard } from "../helpers/session-environment";

import { claudeTranscript } from "../helpers/transcript-windows";
import { brokenOf } from "../helpers/discovered-load";
const LIVE_REQUEST: Drawing = { by: "request", client: "statusline" };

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
  displays?: () => DisplayFacts,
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
    observers: {
      ...QUIET_OBSERVERS,
      onViewChanged: (sessionId) => changed.push(sessionId),
    },
    ...(daemon === undefined ? {} : { daemon }),
    ...(locations === undefined ? {} : { locations }),
    ...(displays === undefined ? {} : { displays }),
  });
  const parts: MainRendererParts = {
    ...rendererParts({
      cache: rig.cache,
      sessionState: rig.sessionState,
      worldStates: rig.served.worldStates,
      verbs,
    }),
    feeds: new Feeds({
      draw: (
        session,
        fps,
        readings,
        following,
        lanes,
        pointer,
        prepare,
        inputs,
      ) =>
        renderFrame(
          parts,
          session,
          fps,
          readings,
          following,
          lanes,
          pointer,
          prepare,
          inputs,
        ),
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
// It passes flags the client does not know, so its bar lists one error.
// `pane` is the tmux pane its client reports, if any, and `hookData` the
// hook it sends.
function checked(
  pane?: string,
  file = "config.json5",
  terminal: Pick<ReaderRenderRequest, "termCols" | "termRows"> = {},
  project = PROJECT,
  hookData = rigHook(),
  unknownFlags: readonly string[] = ["--bogus"],
): CheckedRenderRequest {
  const configFile = path.join(dir, file);
  fs.writeFileSync(configFile, "{}");
  const clientEnv =
    pane === undefined
      ? TEST_ENV
      : {
          ...TEST_ENV,
          ...tmuxEnvOf({
            socket: "/tmp/tmux.sock",
            pane,
            server: 1,
            truecolor: null,
          }),
        };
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
      args: ["cc-candybar", "--config", configFile, ...unknownFlags],
      cwd: project,
      encoding: "frame",
      ...keyedEnvironment(clientEnv),
      ...(pane === undefined ? {} : { envKey: environmentKey(clientEnv) }),
      ...terminal,
    },
    { firstSightOfUnknownHookField: () => false },
    () => {},
    nothingHeard(dir),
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
  startup?: true,
) =>
  r.answer({
    kind: "event",
    released: [],
    handed: [],
    ...READ,
    event: {
      kind: "context",
      context,
      ...(startup && { startup }),
      worldState: requestedDocument(
        rig.served.collector,
        context,
        TEST_ENVIRONMENT,
      ),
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
      released: [],
      handed: [],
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
  startup?: true,
) => configsNamed(t, await contextTurn(t, context, startup));

// The request as the host delivers one: after the session's config.
const request = async (
  t: { r: Renderer; rig: SessionRig },
  readings = READ,
  context = checked(),
) => {
  await configure(t, context);
  return t.r.answer({
    kind: "event",
    released: [],
    handed: [],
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
  const reference = rig.cache.referenceView(SESSION);
  if (reference === null) return null;
  reference[Symbol.dispose]();
  return reference.view;
}

function presentation(rig: SessionRig, by: "request" | "feed") {
  const view = viewOf(rig);
  return view === null
    ? undefined
    : rig.cache.presentations.layout(SESSION, by, view.presentationTargets[by]);
}

const done = (
  r: Renderer,
  { session, id: of }: Pick<Effect, "session" | "id">,
  ok: boolean,
) =>
  r.answer({
    kind: "event",
    released: [],
    handed: [],
    ...READ,
    event: {
      kind: "effect-done",
      session,
      of,
      outcome: ok ? { kind: "ok" } : { kind: "failed", reason: "left" },
    },
  });

// A turn's output, as the turn that threw.
const threw = (output: RendererOutput) => {
  if (output.kind !== "threw") throw new Error("the turn answered");
  return output;
};

const followFeed = (r: Renderer) =>
  handIn(r, {
    kind: "viewers",
    viewers: {
      [SESSION]: {
        lanes: { statusline: { subscribers: 1, drawing: true } },
        pointer: null,
        shown: true,
        joined: 1,
      },
    },
  });

async function dueTurn(r: Renderer, elapsed = 0) {
  return answered(
    await r.answer({
      kind: "event",
      released: [],
      handed: [],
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
  const worldState = requestedDocument(
    prior.rig.served.collector,
    context,
    TEST_ENVIRONMENT,
  );
  const { discovery } = prior.rig.cache.configs;
  const published: Subscriptions[] = [];
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    systemTimekeeper,
    hostHeld(
      { answer: (input) => current.r.answer(input) },
      systemTimekeeper.monotonic,
    ),
    () => {},
    {
      subscribed: (subscriptions) => void published.push(subscriptions),
      frames: () => {},
      stores: NO_STORES,
      recorded: () => {},
      referenceSession: () => () => {},
    },
    { ...NO_ACTS, configs: discovery },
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
    reference: () => current.rig.cache.reference(origin),
  };
}

describe("a statusline request", () => {
  // A broken file is left out of the bar and named on it, in the running
  // renderer and in its replacement alike, until an edit repairs it.
  test("a replacement draws the chain as it stands, naming the broken file, until a valid edit", async () => {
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
    expect(await draw()).not.toContain("VALID-PLUGIN");
    expect(entry().lastError).toBeNull();
    const broken = brokenOf(entry().state);
    expect(broken).toContain(file);

    await replace();
    expect(await draw()).not.toContain("VALID-PLUGIN");
    expect(brokenOf(entry().state)).toBe(broken);

    await edit(
      "{ segments: { s: { template: 'AFTER-REMOVAL' } }, root: { h: ['s'] } }",
    );
    expect(published.at(-1)?.sources[SESSION]).toEqual([]);
    expect(await draw()).toContain("AFTER-REMOVAL");
    expect(entry().lastError).toBeNull();
    expect(discovery.retainedOf(origin)).toBe("current");
  });

  test("withdrawing project approval drops the repo's plugin while the user's file is broken", async () => {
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
    writeStatePlan(book.plan(() => ({ [dir]: "approved" })));
    const { discovery, published, draw, reload, replace, entry, reference } =
      await restartableRendererHost(context);
    expect(discovery.snapshotOf(origin)?.repo).toMatchObject({
      dir,
      standing: "approved",
    });
    expect(await draw()).toContain("APPROVED-PLUGIN");
    expect(published.at(-1)?.managedFolders).toContain(folder);
    fs.writeFileSync(file, "{ invalid syntax");
    await reload(file);
    expect(entry().lastError).toBeNull();
    const broken = brokenOf(entry().state);
    expect(broken).toContain(file);

    writeStatePlan(book.plan(() => ({})));
    await reload(repoConfigsPath(state));
    expect(discovery.snapshotOf(origin)?.repo).toMatchObject({
      dir,
      standing: "awaiting",
    });
    await replace();
    expect(await draw()).not.toContain("APPROVED-PLUGIN");
    expect(published.at(-1)?.managedFolders).not.toContain(folder);
    expect(brokenOf(entry().state)).toBe(broken);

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
    const error = brokenOf(entry().state);
    expect(error).toContain(file);
    expect(folders()).not.toContain(folder);

    fs.writeFileSync(file, "\n\n{ another invalid edit");
    await reload(file);
    expect(brokenOf(entry().state)).not.toBe(error);

    const state = stateDir({ env: {}, home: dir, tmp: dir });
    const book = repoConfigs(state);
    writeStatePlan(book.plan(() => ({ [dir]: "approved" })));
    const recorded = book.read();
    await reload(repoConfigsPath(state));
    expect(discovery.snapshotOf(context.requested)?.repo).toMatchObject({
      dir,
      standing: "approved",
    });
    const liveFolders = folders();
    const latestError = brokenOf(entry().state);
    await draw();
    await replace();
    expect(folders()).toContain(folder);
    expect(brokenOf(entry().state)).toBe(latestError);
    expect(liveFolders).toEqual(folders());

    fs.rmSync(plugin, { recursive: true });
    await reload(definition);
    expect(folders()).not.toContain(folder);
    expect(brokenOf(entry().state)).toBe(latestError);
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
            lanes: { pane: { drawing: true, subscribers: 1 } },
            pointer: null,
            shown: true,
            joined: 1,
          },
        },
        sessions: [
          {
            context,
            worldState: requestedDocument(
              t.rig.served.collector,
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
    const latest = {
      ...config,
      notices: [
        advisory(["plugin-folder", "retained"], "found after the retained one"),
      ],
    };
    home.unreadable = true;
    threw(
      await handIn(t.r, {
        kind: "start",
        viewers: {},
        sessions: [
          {
            context,
            worldState: requestedDocument(
              t.rig.served.collector,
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
      sighting: { ...mine.sighting, sessionId: second },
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
    const references = jest.spyOn(t.parts.renderCache, "referenceView");
    await dueFrame(t.r);
    await dueFrame(t.r, 1_000);
    const still = await dueTurn(t.r, 2_000);
    // The host gets back the very declaration it already follows.
    expect(still.subscriptions).toBe(subscribed.subscriptions);
    expect(declarations).toHaveBeenCalledTimes(0);
    expect(origins).toHaveBeenCalledTimes(0);
    expect(sessions).toHaveBeenCalledTimes(0);
    // The drawn session's view is held, and the other session's never is.
    expect(references).toHaveBeenCalledWith(SESSION);
    expect(references).not.toHaveBeenCalledWith(second);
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
      const { cost: _cost, ...costless } = rigHook();
      const context = checked(
        undefined,
        "config.json5",
        {},
        PROJECT,
        withCost ? rigHook() : costless,
      );
      const transcript = path.join(dir, "counts.jsonl");
      const at = new Date("2025-01-01T00:00:00Z");
      fs.writeFileSync(
        transcript,
        [
          mainChain.user({ at, content: "go", origin: { kind: "human" } }),
          mainChain.user({ at, content: "go", isMeta: true }),
          mainChain.user({
            at,
            content: "go",
            origin: { kind: "task-notification" },
          }),
        ].join(""),
      );
      const provider = new MetricsProvider({
        windows: transcriptWindows(),
        ledger: t.rig.providers.ledger,
        clock: systemTimekeeper,
      });
      const fold = await provider.refresh(
        SESSION,
        claudeTranscript(transcript),
        "change",
      );
      t.rig.providers.metricsProvider = fakeMetrics(() => fold);
      await t.rig.providers.metricsProvider.refresh(
        SESSION,
        claudeTranscript(transcript),
      );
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
      sighting: { ...mine.sighting, sessionId: other },
    };
    rig.cache.configs.follow(mine.requested);
    const config = rig.cache.configs.discovery.snapshotOf(mine.requested);
    if (config === null) throw new Error("missing shared start config");
    const output = await r.answer({
      kind: "event",
      released: [],
      handed: [],
      ...READ,
      event: {
        kind: "start",
        viewers: {},
        configs: [{ origin: mine.requested, config }],
        sessions: [mine, theirs].map((context) => ({
          context,
          worldState: requestedDocument(
            rig.served.collector,
            context,
            TEST_ENVIRONMENT,
          ),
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
        released: [],
        handed: [],
        ...READ,
        event: {
          kind: "request",
          id: REQUEST,
          context,
        },
      }),
    );
    expect(presentOf(effects)).toMatchObject({ request: REQUEST });
    expect(viewOf(t.rig)?.facts()).toEqual(takenRequestOf(context));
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
    // Each pipe event is its own fault: one never stands for the other. The
    // frame is presented with them, and the request's event spells them.
    const { faults } = presentOf(effects).trouble;
    expect(faults).toEqual(expect.stringContaining(cut.text));
    expect(faults).toEqual(expect.stringContaining(unread.text));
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
    expect(presentOf(effects).trouble.faults).toEqual(
      expect.stringContaining(event.text),
    );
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
    expect(presentation(t.rig, "request")).toBeUndefined();
    await done(t.r, first, true);
    const record = presentation(t.rig, "request");
    const segments = presentation(t.rig, "request")?.segments;
    expect(record).toBeDefined();
    const next = presentOf(answered(await request(t)).effects);
    expect(presentation(t.rig, "request")).toBe(record);
    await done(t.r, next, false);
    expect(presentation(t.rig, "request")).toBe(record);
    expect(presentation(t.rig, "request")?.segments).toBe(segments);
  });

  test("a late statusline receipt cannot replace a newer delivered frame", async () => {
    const t = renderer();
    const older = presentOf(answered(await request(t)).effects);
    const newer = presentOf(answered(await request(t)).effects);
    answered(await done(t.r, newer, true));
    const accepted = presentation(t.rig, "request");
    expect(accepted).toBeDefined();
    answered(await done(t.r, older, true));
    expect(presentation(t.rig, "request")).toBe(accepted);
    expect(t.recorded).toHaveLength(1);
  });

  test("a late confirmed statusline frame can establish the record after a newer write failed", async () => {
    const t = renderer();
    const older = presentOf(answered(await request(t)).effects);
    const newer = presentOf(answered(await request(t)).effects);
    answered(await done(t.r, newer, false));
    expect(presentation(t.rig, "request")).toBeUndefined();
    answered(await done(t.r, older, true));
    expect(presentation(t.rig, "request")).toBeDefined();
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
    const record = presentation(rig, "request");
    const cells = presentation(rig, "request")?.segments;
    const motion = parts.renderCache.presentations.effects(SESSION).lastFrame();
    const warned = parts.renderCache.presentations.diagnostics(
      SESSION,
      "request",
    );
    const draw = () => {
      using setup = setUpRender(parts, takenRequestOf(checked()), READ, []);
      const { drawn, candidate } = drawRender(
        parts,
        setup,
        LIVE_REQUEST,
        new Set(),
        UNFOLLOWED_FEEDS,
        null,
      );
      return { drawn, candidate };
    };
    const first = draw();
    const second = draw();
    expect(second.drawn).toEqual(first.drawn);
    expect(second.candidate).toEqual(first.candidate);
    expect(presentation(rig, "request")).toBe(record);
    expect(presentation(rig, "request")?.segments).toBe(cells);
    expect(parts.renderCache.presentations.effects(SESSION).lastFrame()).toBe(
      motion,
    );
    expect(
      parts.renderCache.presentations.diagnostics(SESSION, "request"),
    ).toBe(warned);
    expect(recorded).toHaveLength(deliveries);
  });

  // [LAW:no-ambient-temporal-coupling] A click mode left on is open state as a
  // menu is, so the draw reports it to the idle clock, which ends it.
  test.each([
    ["click", false],
    ["hover", true],
    ["alt", true],
  ])(
    "a session in click mode %s draws a menu shown: %s",
    async (mode, shown) => {
      const { r, parts, rig } = renderer();
      await request({ r, rig });
      rig.sessionState.set(SESSION, CLICK_MODE_KEY, mode);
      using setup = setUpRender(parts, takenRequestOf(checked()), READ, []);
      const { candidate } = drawRender(
        parts,
        setup,
        LIVE_REQUEST,
        new Set(),
        UNFOLLOWED_FEEDS,
        null,
      );
      expect(candidate.frame.menu.shown).toBe(shown);
    },
  );

  // [LAW:behavior-not-structure] Following changes inside a single view,
  // without a new config, click or hook input to invalidate a cached value.
  test.each([
    ["juiced", "statusline", "node"],
    ["tmux", "pane", "node"],
    ["web", "window", "webkit"],
  ] as const)("the %s feed takes over the template, clock and render facts together", async (rendererName, lane, engine) => {
    const t = renderer();
    const context = checked("%1");
    fs.writeFileSync(path.join(dir, "config.json5"), JSON.stringify({
      globals: { renderer: rendererName },
      segments: { label: { template:
        "{{ .transitions.effective }}/{{ .animationSpeed.effective }}/{{ .engine.effective }} member={{ .tmuxTransitions.effective }}" } },
      root: { h: ["label"] },
    }));
    await configure(t, context);
    const draw = (following: readonly Lane[]) => {
      const facts: RequestFacts = [];
      using setup = setUpRender(t.parts, takenRequestOf(context), READ, facts);
      const { drawn } = drawRender(t.parts, setup, LIVE_REQUEST, new Set(following), UNFOLLOWED_FEEDS, null);
      return { text: textOf(drawn.body), facts: Object.fromEntries(facts) };
    };
    const native = {
      text: expect.stringContaining("false/1x/node member=true"),
      facts: expect.objectContaining({ drawnBy: "native", animationSpeed: "1x", engine: "node", transitions: "false" }),
    };
    expect(draw([])).toEqual(native);
    expect(draw([lane])).toEqual({
      text: expect.stringContaining(`true/5x/${engine} member=true`),
      facts: expect.objectContaining({ drawnBy: rendererName, animationSpeed: "5x", engine, transitions: "true" }),
    });
    expect(draw([])).toEqual(native);
  });

  test("a speed reel reports the passing option while the template and clock use the committed speed", async () => {
    const t = renderer();
    const context = checked("%1");
    fs.writeFileSync(path.join(dir, "config.json5"), JSON.stringify({
      globals: { nativeTransitions: true, nativeSpeed: "5x" },
      segments: { label: { template:
        "shown={{ .nativeSpeed.shown }} committed={{ .animationSpeed.effective }}" } },
      root: "label",
    }));
    answered(await request(t, READ, context));
    t.rig.sessionState.set(SESSION, SETTINGS_TRANSITION_KEY, JSON.stringify({
      origin: originKey(context.requested),
      clock: { playing: true, origin: 0, time: 0, rate: 5 },
      tracks: [{
        key: "nativeSpeed", from: "1x", to: "5x",
        start: READ.at * 5, received: READ.tick, minHold: 5,
      }],
    } satisfies SettingsTransition));
    const facts: RequestFacts = [];
    using setup = setUpRender(t.parts, takenRequestOf(context), READ, facts);
    const frame = drawRender(t.parts, setup, LIVE_REQUEST, new Set(), UNFOLLOWED_FEEDS, null);
    expect(textOf(frame.drawn.body)).toContain("shown=1x committed=5x");
    expect(Object.fromEntries(facts)).toMatchObject({
      drawnBy: "native", animationSpeed: "1x", speed: "5x",
    });
  });

  // The renderer a session chooses draws it only once its lane follows; until
  // then the native statusline draws the bar, at the native speed.
  test.each([
    [[], "native", "1x"],
    [["pane"], "tmux", "20x"],
    [["statusline"], "native", "1x"],
  ] as const)(
    "with tmux chosen and %j following, the bar is drawn by %s at %s",
    async (following, drawnBy, speed) => {
      const { r, parts, rig } = renderer();
      await request({ r, rig });
      rig.sessionState.set(SESSION, "renderer", "tmux");
      rig.sessionState.set(SESSION, "tmuxSpeed", "20x");
      const facts: RequestFacts = [];
      using setup = setUpRender(parts, takenRequestOf(checked()), READ, facts);
      drawRender(
        parts,
        setup,
        LIVE_REQUEST,
        new Set(following),
        UNFOLLOWED_FEEDS,
        null,
      );
      const noted = new Map(facts);
      expect([noted.get("drawnBy"), noted.get("speed")]).toEqual([
        drawnBy,
        speed,
      ]);
    },
  );
});

// While a lane draws a session's bar, the lane is where it moves: Claude
// Code's statusline shows the request's bar still, puts the handoff row in its
// place, or shows the juiced launcher's pushed frames instead.
describe("a statusline request for a bar a lane draws", () => {
  // Two plain cells under a wheel: anything that changes between two instants
  // is the wheel turning them.
  const wheeling = (
    renderer: string,
    globals: object = {},
  ): CheckedRenderRequest => {
    const context = checked("%1");
    fs.writeFileSync(
      path.join(dir, "config.json5"),
      JSON.stringify({
        globals: { renderer, effect: "wheel", ...globals },
        segments: { a: { template: "alpha" }, b: { template: "beta" } },
        root: { h: ["a", "b"] },
      }),
    );
    return context;
  };
  const viewing = (r: Renderer, lanes: readonly Lane[]) =>
    handIn(r, {
      kind: "viewers",
      viewers: {
        [SESSION]: {
          lanes: Object.fromEntries(
            lanes.map((lane) => [lane, { subscribers: 1, drawing: true }]),
          ),
          pointer: null,
          shown: true,
          joined: 1,
        },
      },
    });
  const at = (elapsed: number) => ({
    at: (READ.at + elapsed) as Instant,
    tick: (READ.tick + elapsed) as Tick,
  });
  const feedDraw =
    (t: ReturnType<typeof renderer>) =>
    (
      seconds: number,
      inputs: symbol,
      feeds = UNFOLLOWED_FEEDS,
      wall = seconds,
    ) => {
      const deliveries: Delivery[] = [];
      const result = renderFrame(
        t.parts,
        SESSION,
        MOVING_FPS,
        { ...at(seconds), at: at(wall).at },
        new Set(["pane"]),
        feeds,
        null,
        (candidate) => {
          deliveries.push(candidate);
          return t.parts.mint();
        },
        inputs,
      );
      expect(result?.failure).toBeNull();
      if (result?.frame.kind !== "drawn")
        throw Error("Expected a terminal frame");
      const delivery = deliveries[0]!;
      return {
        frame: result.frame.bar,
        fit: delivery.candidate.frame.layout.record,
        accept: () =>
          t.rig.cache.acceptFrame(delivery.order, delivery.candidate),
      };
    };
  test("a request and a feed sample the same setting at every accepted reel boundary", async () => {
    const t = renderer();
    const context = checked("%1");
    fs.writeFileSync(
      path.join(dir, "config.json5"),
      JSON.stringify({
        globals: {
          renderer: "tmux",
          tmuxSpeed: "1x",
          tmuxTransitions: true,
          palette: "dracula",
        },
        themeDefaults: Object.fromEntries(
          listResolvablePaletteNames().map((name) => [
            name,
            {
              shade: ["nord", "dracula"].includes(name) ? "middle" : "deepest",
            },
          ]),
        ),
        segments: {
          label: {
            template: "Theme={{ .theme.shown }} Shade={{ .shade.effective }}",
          },
        },
        root: "label",
      }),
    );
    answered(await request(t, READ, context));
    const record = {
      origin: originKey(context.requested),
      clock: { playing: true, origin: 0, time: 0, rate: 1 },
      tracks: [
        {
          key: "theme",
          from: "nord",
          to: "dracula",
          start: READ.at,
          received: READ.tick,
          minHold: 1 / 14,
        },
      ],
    } satisfies SettingsTransition;
    t.rig.sessionState.set(
      SESSION,
      SETTINGS_TRANSITION_KEY,
      JSON.stringify(record),
    );
    const feed = feedDraw(t);
    const epoch = Symbol();
    let elapsed = 0;
    const names = new Set<string>();
    for (let count = 0; count < 120; ++count) {
      const pushed = feed(elapsed, epoch);
      pushed.accept();
      const readings = at(elapsed);
      using setup = setUpRender(t.parts, takenRequestOf(context), readings, []);
      const polled = drawRender(
        t.parts,
        setup,
        LIVE_REQUEST,
        new Set(["pane"]),
        UNFOLLOWED_FEEDS,
        null,
      );
      const spelling = (frame: { rows: typeof pushed.frame.rows }) =>
        textOf(frame).match(/Theme=(\w+)/)?.[1];
      const name = spelling(pushed.frame)!;
      expect(name).toBeDefined();
      names.add(name);
      expect(textOf(pushed.frame)).toContain("Shade=middle");
      expect(textOf(polled.drawn.body)).toContain("Shade=middle");
      expect(spelling(polled.drawn.body)).toBe(name);
      expect(polled.drawn.body.nextChange).toBe(pushed.frame.nextChange);
      if (!Number.isFinite(pushed.frame.nextChange)) {
        expect(name).toBe("dracula");
        expect(names.size).toBeGreaterThan(2);
        return;
      }
      expect(pushed.frame.nextChange).toBeGreaterThan(readings.at);
      elapsed = pushed.frame.nextChange - READ.at;
    }
    throw new Error("The reel did not reach its terminal hold");
  });

  test("terminal motion samples only a delivered fit and refreshes at a clock or input change", async () => {
    const t = renderer();
    const context = checked("%1");
    fs.writeFileSync(
      path.join(dir, "config.json5"),
      JSON.stringify({
        globals: { renderer: "tmux", effect: "wheel", tmuxTransitions: false },
        actions: { choose: { set: "choice", to: "a" } },
        segments: {
          a: {
            template: '{{ action "choose" "é 界" }} {{ elapsedSeconds 0 }}',
          },
        },
        root: { h: ["a"] },
      }),
    );
    answered(await request(t, READ, context));
    const epoch = Symbol();
    const draw = feedDraw(t);
    const first = draw(0, epoch);
    const pending = draw(0.1, epoch);
    expect(pending.fit).not.toBe(first.fit);
    first.accept();
    const moving = draw(0.25, epoch);
    expect(moving.fit).toBe(first.fit);
    expect(moving.frame).toEqual(draw(0.25, Symbol()).frame);
    expect(linksOf(moving.frame).length).toBeGreaterThan(0);
    moving.accept();
    expect(pending.accept()).toBeNull();
    expect(draw(0.5, epoch).fit).toBe(first.fit);
    expect(draw(0.5, Symbol()).fit).not.toBe(first.fit);
    const expired = draw(1, epoch);
    expect(expired.fit).not.toBe(first.fit);
    expect(textOf(expired.frame)).not.toBe(textOf(first.frame));
  });

  test("a feed sees the effect its pending rule last settled on in a request", async () => {
    const t = renderer();
    const context = checked("%1");
    fs.writeFileSync(
      path.join(dir, "config.json5"),
      JSON.stringify({
        globals: {
          renderer: "tmux",
          tmuxTransitions: false,
          effect:
            '{{ if eq .drawing.by "request" }}wheel{{ else }}{{ .waitvar }}{{ end }}',
        },
        variables: {
          waitvar: {
            kind: "shell",
            command: "echo none",
            cache: { never: true },
          },
        },
        segments: { label: { template: "effect={{ .effect.effective }}" } },
        root: { h: ["label"] },
      }),
    );
    await configure(t, context);
    const epoch = Symbol();
    const draw = feedDraw(t);
    const first = draw(0, epoch);
    expect(textOf(first.frame)).toContain("effect=none");
    first.accept();
    const reply = await t.r.answer({
      kind: "event",
      handed: [],
      released: [],
      ...READ,
      event: { kind: "request", id: REQUEST, context },
    });
    expect(textOf(presentOf(answered(reply).effects).frame)).toContain(
      "effect=wheel",
    );
    const next = draw(0.2, epoch);
    expect(textOf(next.frame)).toContain("effect=wheel");
    expect(next.frame).toEqual(draw(0.2, Symbol()).frame);
  });

  test("an open menu keeps its fit across millisecond wall rounding and refits after a wall step", async () => {
    const t = renderer();
    const context = wheeling("tmux", { tmuxTransitions: false });
    answered(await request(t, READ, context));
    t.rig.sessionState.set(SESSION, SETTINGS_ANCHOR, SETTINGS_OPEN);
    t.rig.sessionState.set(SESSION, "candybar.tab", "look");
    const draw = feedDraw(t),
      epoch = Symbol();
    const first = draw(0, epoch);
    expect(first.frame.rows.some((row) => row.kind === "menu")).toBe(true);
    first.accept();
    const open = draw(0.1, epoch);
    open.accept();
    const jittered = draw(0.1085, epoch, UNFOLLOWED_FEEDS, 0.108);
    expect(jittered.fit).toBe(open.fit);
    expect(jittered.frame.rows).toEqual(
      draw(0.1085, Symbol(), UNFOLLOWED_FEEDS, 0.108).frame.rows,
    );
    jittered.accept();
    expect(draw(0.2, epoch, UNFOLLOWED_FEEDS, 1.2).fit).not.toBe(open.fit);
  });

  test("click mode alone gives a static bar no flash deadline when wall readings round", async () => {
    const t = renderer();
    fs.writeFileSync(
      path.join(dir, "config.json5"),
      JSON.stringify({
        globals: {
          renderer: "tmux",
          effect: "none",
          tmuxTransitions: false,
          menuTimeout: 15,
        },
        segments: { label: { template: "stable" } },
        root: { h: ["label"] },
      }),
    );
    answered(await request(t, READ, checked("%1")));
    t.rig.sessionState.set(SESSION, CLICK_MODE_KEY, "hover");
    const draw = feedDraw(t),
      epoch = Symbol();
    const first = draw(0, epoch);
    expect(first.frame.rows.every((row) => row.kind === "bar")).toBe(true);
    first.accept();
    const open = draw(0.1, epoch);
    open.accept();
    const jittered = draw(0.1085, epoch, UNFOLLOWED_FEEDS, 0.108);
    const fresh = draw(0.1085, Symbol(), UNFOLLOWED_FEEDS, 0.108);
    expect(jittered.fit).toBe(open.fit);
    expect(jittered.frame).toEqual(fresh.frame);
    expect(jittered.frame.nextChange).toBeGreaterThan(at(15).at);
  });

  test("a draw projection a previous request read does not invalidate a feed that omits it", async () => {
    const t = renderer(),
      context = checked("%1");
    fs.writeFileSync(
      path.join(dir, "config.json5"),
      JSON.stringify({
        globals: { renderer: "tmux", tmuxTransitions: false, effect: "wheel" },
        segments: {
          label: {
            template:
              'base{{ if eq .drawing.by "request" }}-subscribers={{ .feeds.statusline.subscribers }}{{ end }}',
          },
        },
        root: { h: ["label"] },
      }),
    );
    expect(
      textOf(
        presentOf(answered(await request(t, READ, context)).effects).frame,
      ),
    ).toContain("base-subscribers=");
    const epoch = Symbol(),
      draw = feedDraw(t);
    const first = draw(0, epoch);
    expect(textOf(first.frame)).toContain("base");
    expect(textOf(first.frame)).not.toContain("base-subscribers");
    first.accept();
    const feeds = {
      ...UNFOLLOWED_FEEDS,
      statusline: { ...UNFOLLOWED_FEEDS.statusline, subscribers: 2 },
    };
    const later = draw(0.1, epoch, feeds);
    expect(later.fit).toBe(first.fit);
    expect(later.frame).toEqual(draw(0.1, Symbol(), feeds).frame);
  });

  test.each(["click", "daemon"] as const)(
    "a retained wheel releases the frame at its %s error deadline",
    async (source) => {
      const event = joinedEvent(null, "fixture error", READ.at);
      const t = renderer(undefined, () => ({
        ...daemonFactsOf(),
        held:
          source === "daemon"
            ? [{ kind: "task-threw", about: "fixture", event }]
            : [],
      }));
      const context = wheeling("web", { webTransitions: false });
      answered(await request(t, READ, context));
      if (source === "click")
        holdClickError(t.rig.sessionState, SESSION, event.text, READ.at);
      const pointer = { gestures: [], hover: null };
      const initial = windowFrame(t.parts, SESSION, READ, pointer);
      const expires =
        source === "click" ? CLICK_ERROR_HOLD_S : DAEMON_EVENT_HOLD_S;
      expect(initial?.sample?.(at(expires - 0.1).at)).toBeDefined();
      expect(initial?.sample?.(at(expires).at)).toBeUndefined();
      expect(
        windowFrame(t.parts, SESSION, at(expires), pointer)?.sample?.(
          at(expires + 1).at,
        ),
      ).toBeDefined();
    },
  );

  test("a retained wheel reprojects today at host midnight", async () => {
    const t = renderer();
    const context = wheeling("web", { webTransitions: false });
    answered(await request(t, READ, context));
    const midnight = Date.parse("2023-11-15T00:00:00Z") / 1000;
    const initial = windowFrame(t.parts, SESSION, READ, {
      gestures: [],
      hover: null,
    });
    expect(initial?.sample?.((midnight - 1) as Instant)).toBeDefined();
    expect(initial?.sample?.(midnight as Instant)).toBeUndefined();
  });

  // A request's present and its turn's facts.
  const answeredAt = async (
    t: { r: Renderer; rig: SessionRig },
    elapsed: number,
    context: CheckedRenderRequest,
  ) => {
    const { effects, record } = answered(
      await request(t, at(elapsed), context),
    );
    return { present: presentOf(effects), facts: new Map(record) };
  };

  const directTerminal = (t: ReturnType<typeof renderer>, elapsed: number) => {
    const readings = at(elapsed);
    const { feeds } = t.parts;
    const drawn = renderFrame(
      t.parts,
      SESSION,
      MOVING_FPS,
      readings,
      feeds.following(SESSION),
      feeds.feedsOf(SESSION, readings.tick),
      null,
      () => t.parts.mint(),
    );
    if (drawn?.frame.kind !== "drawn") throw new Error("Terminal did not draw");
    return drawn.frame.bar;
  };

  describe.each([
    ["juiced", "statusline", "juicedTransitions"],
    ["tmux", "pane", "tmuxTransitions"],
  ] as const)("%s startup", (chosen, lane, setting) => {
    test("a rejected offer leaves startup ready for the first accepted frame", async () => {
      const t = renderer();
      const context = wheeling(chosen, { effect: "none" });
      answered(await configure(t, context, true));
      answered(await viewing(t.r, [lane]));
      const events = () =>
        t.logged
          .filter((line) => line.includes("terminal startup"))
          .map((line) => line.split(" ").at(-1));
      const offered = await dueFrame(t.r);
      expect(textOf(offered.bar)).not.toContain("alpha");
      answered(await done(t.r, { session: SESSION, id: offered.receipt }, false));
      expect(events()).toEqual(["admitted"]);

      const firstShown = await dueFrame(t.r, 1.4);
      expect(textOf(firstShown.bar)).toBe(textOf(offered.bar));
      const alsoOffered = await dueFrame(t.r, 1.52);
      answered(await done(t.r, { session: SESSION, id: firstShown.receipt }, true));
      answered(
        await done(t.r, { session: SESSION, id: alsoOffered.receipt }, true),
      );
      expect(events()).toEqual(["admitted", "started", "superseded:started"]);
      expect(t.logged.some((line) => line.endsWith(`lane=${lane} started`))).toBe(true);
    });

    test("assembles once, keeps current readings and returns to its still cadence", async () => {
      const t = renderer();
      const hook = rigHook();
      const original = checked("%1", "startup.json5");
      const updated = checked("%1", "startup.json5", {}, PROJECT, {
        ...hook,
        context_window: {
          ...hook.context_window!,
          current_usage: {
            ...hook.context_window!.current_usage!,
            input_tokens: 41000,
          },
        },
      });
      fs.writeFileSync(
        path.join(dir, "startup.json5"),
        JSON.stringify({
          globals: { renderer: chosen, [setting]: true, effect: "none" },
          variables: {
            tokens: {
              kind: "input",
              path: "context.totalTokens",
              type: "number",
            },
          },
          actions: { choose: { set: "choice", to: "a" } },
          segments: {
            usage: { template: "Readout {{ .tokens }}", bg: "#242348" },
            label: {
              template: '{{ action "choose" "é👩‍💻 Long label" }}',
              bg: "#143a63",
            },
          },
          root: { v: [{ h: ["usage"] }, { h: ["label"] }] },
        }),
      );
      answered(await configure(t, original, true));
      const polled = (await answeredAt(t, 0, original)).present.frame;
      expect(textOf(polled)).toContain("Readout 48487");
      expect(textOf(polled)).toContain("é👩‍💻 Long label");
      const show = (seconds: number, active: boolean) =>
        t.r.answer({
          kind: "event",
          ...at(seconds),
          handed: [],
          released: [],
          event: {
            kind: "viewers",
            viewers: active
              ? {
                  [SESSION]: {
                    lanes: { [lane]: { subscribers: 1, drawing: true } },
                    pointer: null,
                    shown: true,
                    joined: 1,
                  },
                }
              : {},
          },
        });
      answered(await show(0, true));
      const first = await dueFrame(t.r);
      expect(textOf(first.bar)).not.toContain("Readout 48487");
      expect(textOf(first.bar)).not.toContain("é👩‍💻 Long label");
      expect(
        first.bar.rows.filter((row) => plainOf(row.runs).trim()),
      ).toHaveLength(polled.rows.length);
      answered(await done(t.r, { session: SESSION, id: first.receipt }, true));
      // Deliver at the times the real feed requests so the frame-rate warning
      // does not become part of the comparison.
      const through = async (elapsed: number) => {
        let frame: Awaited<ReturnType<typeof dueFrame>> | undefined;
        for (
          let next = t.parts.feeds.next();
          next !== null && next <= elapsed;
          next = t.parts.feeds.next()
        ) {
          frame = await dueFrame(t.r, next);
          answered(await done(t.r, { session: SESSION, id: frame.receipt }, true));
        }
        if (!frame) throw new Error("the feed did not draw by " + elapsed);
        return frame;
      };

      // A new request context and a native poll leave the running cue alone.
      await through(0.1);
      await answeredAt(t, 0.1, original);
      // The system controls precede both labels. In reverse order the
      // final label lands first while those controls are still typing.
      const label = "é👩‍💻 Long label";
      const early = await through(0.62);
      expect(textOf(early.bar).includes(label)).toBe(lane === "pane");
      expect(textOf(early.bar)).not.toContain("Readout 48487");
      const staggered = await through(1.14);
      expect(textOf(staggered.bar)).toContain("Readout 48487");
      expect(textOf(staggered.bar).includes(label)).toBe(lane === "pane");
      await answeredAt(t, 1.17, updated);
      const current = await through(1.21);
      expect(textOf(current.bar)).toContain("Readout 41000");
      expect(textOf(current.bar).includes("█")).toBe(lane === "pane");
      expect(textOf(current.bar).includes(label)).toBe(lane === "pane");

      const settled = await through(1.4);
      expect(textOf(settled.bar)).toContain("Readout 41000");
      expect(textOf(settled.bar)).toContain(label);
      const direct = directTerminal(t, 1.4);
      const publish = publishingFrames(TEST_SIGNER);
      const signing = { renderer: DEFAULT_RENDERER_NAME, session: SESSION };
      const painted = publish(settled.bar, signing);
      const live = publish(direct, signing);
      expect(composeBar(painted)).toBe(composeBar(live));
      expect(hitMapOf(live)[1]).not.toHaveLength(0);
      expect(hitMapOf(painted)).toEqual(hitMapOf(live));
      expect(parseFrame(settled.bar).nextChange).toBe(
        parseFrame(direct).nextChange,
      );
      expect((await dueTurn(t.r, 1.5)).frames).toEqual([]);

      answered(await show(2, false));
      answered(await show(2.1, true));
      const rejoined = await dueFrame(t.r, 2.1);
      expect(textOf(rejoined.bar)).toBe(textOf(direct));
    });

    test("disabled transitions present the direct bar on a fresh session", async () => {
      const t = renderer();
      const context = wheeling(chosen, { [setting]: false, effect: "none" });
      answered(await configure(t, context, true));
      answered(await viewing(t.r, [lane]));
      const first = await dueFrame(t.r);
      const direct = directTerminal(t, 0);
      expect(first.bar.rows).toEqual(direct.rows);
      expect(parseFrame(first.bar).nextChange).toBe(direct.nextChange);
    });
  });

  // The context of a `cc-candybar frames` display.
  const framesDisplay = (
    context: CheckedRenderRequest,
  ): CheckedRenderRequest => ({
    ...context,
    hints: {
      ...context.hints,
      client: nodeClientHint("frames", "/cc-candybar/dist/index.mjs"),
    },
  });

  test.each([
    ["juiced", "statusline"],
    ["tmux", "pane"],
    ["web", "window"],
  ] as const)(
    "under the %s renderer, with its %s lane followed, runs no effect",
    async (chosen, lane) => {
      const t = renderer();
      const context = wheeling(chosen);
      await configure(t, context);
      answered(await viewing(t.r, [lane]));
      const first = await answeredAt(t, 0, context);
      const later = await answeredAt(t, 30, context);
      expect(later.present.frame.rows).toEqual(first.present.frame.rows);
      expect(later.facts.get("runsEffects")).toBe("false");
      expect(later.facts.get("effect")).toBe("none");
      expect(later.facts.get("effectRows")).toBe("0made/0reused");
      // Still now, but the wheel moves the next request once no lane draws
      // the bar.
      expect(later.present.frame.motion).toBe("can-move");
    },
  );

  test("a stalled pane reports its scheduled draw delay through the bar's warnings", async () => {
    const t = renderer();
    await configure(t, wheeling("tmux", { tmuxTransitions: false }));
    answered(await viewing(t.r, ["pane"]));
    const first = await dueFrame(t.r);
    answered(await done(t.r, { session: SESSION, id: first.receipt }, true));
    const late = await dueFrame(t.r, 0.5);
    const confirmed = answered(
      await done(t.r, { session: SESSION, id: late.receipt }, true),
    );
    expect(confirmed.record).toContainEqual([
      "faults",
      expect.stringContaining("A scheduled draw was 467 ms late."),
    ]);
  });

  test.each(["native", "web"] as const)(
    "under the %s renderer with no lane followed, turns the wheel as before",
    async (chosen) => {
      const t = renderer();
      const context = wheeling(chosen);
      const first = await answeredAt(t, 0, context);
      answered(await done(t.r, first.present, true));
      const later = await answeredAt(t, 30, context);
      expect(later.present.frame.rows).not.toEqual(first.present.frame.rows);
      expect(later.facts.get("runsEffects")).toBe("true");
      expect(later.facts.get("effect")).toBe("wheel");
    },
  );

  // A `frames` display draws the bar itself, so it moves it.
  test("from a frames display, with the lane followed, turns the wheel", async () => {
    const t = renderer();
    const context = framesDisplay(wheeling("web"));
    await configure(t, context);
    answered(await viewing(t.r, ["window"]));
    const first = await answeredAt(t, 0, context);
    answered(await done(t.r, first.present, true));
    const later = await answeredAt(t, 30, context);
    expect(later.present.frame.rows).not.toEqual(first.present.frame.rows);
    expect(later.facts.get("runsEffects")).toBe("true");
    expect(later.facts.get("effect")).toBe("wheel");
  });

  // What the lane draws next must not depend on a statusline request drawn
  // between its frames, whichever of the two the host confirms first: a
  // request that handed back the motion it read, or that counted as newer
  // than the lane's frame, would start the lane's wheel over.
  test.each(["after", "before"] as const)(
    "accepted %s the lane frame drawn before it, leaves the lane's next frame as it was",
    async (order) => {
      const lane = async (t: { r: Renderer; rig: SessionRig }) => {
        await configure(t, context);
        answered(await viewing(t.r, ["window"]));
        return dueFrame(t.r, 10);
      };
      const context = wheeling("web");
      const untouched = renderer();
      const quiet = await lane(untouched);
      answered(
        await done(untouched.r, { session: SESSION, id: quiet.receipt }, true),
      );
      const t = renderer();
      const feed = await lane(t);
      const between = await answeredAt(t, 20, context);
      expect(between.facts.get("runsEffects")).toBe("false");
      const acceptances = [
        () => done(t.r, { session: SESSION, id: feed.receipt }, true),
        () => done(t.r, between.present, true),
      ];
      for (const accept of order === "after"
        ? acceptances
        : acceptances.toReversed())
        answered(await accept());
      const next = await dueFrame(t.r, 47.3);
      expect(next.bar).toEqual((await dueFrame(untouched.r, 47.3)).bar);
    },
  );

  // Once no lane draws the bar, the statusline's next request moves it on
  // from the frame it last showed: a placement it drew is no new arrival.
  test("drawn after the lane stops, compares against the request it drew without effects", async () => {
    const t = renderer();
    const context = wheeling("web", { webTransitions: true, nativeTransitions: true });
    await configure(t, context);
    answered(await viewing(t.r, ["window"]));
    const shown = await answeredAt(t, 0, context);
    answered(await done(t.r, shown.present, true));
    answered(await handIn(t.r, { kind: "viewers", viewers: {} }));
    const moving = await answeredAt(t, 30, context);
    expect(moving.facts.get("runsEffects")).toBe("true");
    expect(moving.facts.get("fadeBasis")).toBe("compared");
    expect(moving.facts.get("fades")).toBe("-");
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
              lanes: { pane: { drawing: true, subscribers: 1 } },
              pointer: null,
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
              lanes: { pane: { drawing: true, subscribers: 1 } },
              pointer: null,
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
        referenceView: () => null,
        openFailure: () => ({ error: new Error("the view would not open") }),
      },
    } as unknown as RendererParts;
    const frame = renderFrame(
      parts,
      SESSION,
      30,
      READ,
      new Set(["pane"]),
      UNFOLLOWED_FEEDS,
      null,
      () => {
        throw new Error("a failed draw requested a receipt");
      },
    )!;
    expect(frame.frame).toEqual({
      kind: "failed",
      message: "the view would not open",
    });
    expect(frame.failure).not.toBeNull();
  });

  test("a due frame records its shown copies only after its receipt is accepted", async () => {
    const t = renderer();
    const { r, recorded, rig } = t;
    await configure(t, checked());
    const by: string[] = [];
    const accept = rig.cache.acceptFrame.bind(rig.cache);
    rig.cache.acceptFrame = (id, candidate) => {
      const result = accept(id, candidate);
      if (result !== null) by.push(candidate.by);
      return result;
    };
    answered(await followFeed(r));
    const frame = await dueFrame(r);
    expect(recorded).toEqual([]);
    expect(presentation(rig, "feed")).toBeUndefined();
    const delivered = answered(
      await done(r, { session: SESSION, id: frame.receipt }, true),
    );
    expect(delivered.record).toContainEqual([
      "faults",
      expect.stringContaining("--bogus"),
    ]);
    expect(recorded).toEqual([[expect.stringMatching(/--bogus/)]]);
    expect(by).toEqual(["feed"]);
    const same = await dueFrame(r, 1);
    const confirmed = answered(
      await done(r, { session: SESSION, id: same.receipt }, true),
    );
    expect(confirmed.record).toEqual([]);
  });

  // [LAW:effects-at-boundaries] The record and transitions are a surface's
  // own; the animation clock is the session's, one for both.
  test("leaves the request's record of the view as it was, beside its own, under the session's one clock", async () => {
    const { r, parts, rig } = renderer();
    const present = presentOf(answered(await request({ r, rig })).effects);
    await done(r, present, true);
    const answeredRecord = presentation(rig, "request");
    expect(answeredRecord).toBeDefined();
    answered(await followFeed(r));
    const frame = await dueFrame(r);
    expect(presentation(rig, "feed")).toBeUndefined();
    answered(await done(r, { session: SESSION, id: frame.receipt }, true));
    expect(presentation(rig, "request")).toBe(answeredRecord);
    const feedRecord = presentation(rig, "feed");
    expect(feedRecord).toBeDefined();
    expect(feedRecord).not.toBe(answeredRecord);
    const nextRequest = presentOf(answered(await request({ r, rig })).effects);
    answered(await done(r, nextRequest, true));
    expect(presentation(rig, "feed")).toBe(feedRecord);
    expect(parts.renderCache.presentations.stats().effects.sessions).toBe(1);
  });

  test("an older feed receipt keeps its layout without rewinding the newer request's motion", async () => {
    const t = renderer();
    const context = checked();
    fs.writeFileSync(
      path.join(dir, "config.json5"),
      '{ globals: { effect: "wheel" } }',
    );
    const initial = presentOf(
      answered(await request(t, READ, context)).effects,
    );
    answered(await done(t.r, initial, true));
    answered(await followFeed(t.r));
    const feed = await dueFrame(t.r, 1);
    const requestFrame = presentOf(
      answered(
        await request(
          t,
          {
            at: (READ.at + 3) as Instant,
            tick: (READ.tick + 3) as Tick,
          },
          context,
        ),
      ).effects,
    );
    answered(await done(t.r, requestFrame, true));
    const motion = t.rig.cache.presentations.effects(SESSION).lastFrame();
    expect(motion.loopTimes).toEqual([3]);
    const requestLayout = presentation(t.rig, "request");

    answered(await done(t.r, { session: SESSION, id: feed.receipt }, true));
    expect(presentation(t.rig, "feed")).toBeDefined();
    expect(presentation(t.rig, "request")).toBe(requestLayout);
    expect(t.rig.cache.presentations.effects(SESSION).lastFrame()).toBe(motion);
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
    answered(await followFeed(t.r));
    const first = await dueFrame(t.r);
    expect(textOf(parseFrame(first.bar))).not.toContain("ADDED");
    answered(await done(t.r, { session: SESSION, id: first.receipt }, true));
    const view = viewOf(t.rig)!;
    const prior = presentation(t.rig, "feed");
    expect(prior).toBeDefined();
    const deliveries = t.recorded.length;

    await configure(t, {
      ...context,
      sighting: {
        ...context.sighting,
        model: { id: "fixture", displayName: "expanded" },
      },
    });
    const next = await dueFrame(t.r, 2);
    expect(textOf(parseFrame(next.bar))).toContain("ADDED");
    expect(viewOf(t.rig)).toBe(view);
    expect(presentation(t.rig, "feed")).toBe(prior);
    answered(await done(t.r, { session: SESSION, id: next.receipt }, false));
    expect(presentation(t.rig, "feed")).toBe(prior);
    expect(presentation(t.rig, "feed")?.segments).toBe(prior?.segments);
    expect(t.recorded).toHaveLength(deliveries);
  });

  test("draws unsigned clickable addresses for the host to publish", async () => {
    const t = renderer();
    await configure(t, checked());
    answered(await followFeed(t.r));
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
  // what the closed one last showed.
  test("whose feed closed leaves no record of it, and the request's stands", async () => {
    const { r, parts, rig } = renderer();
    const present = presentOf(answered(await request({ r, rig })).effects);
    await done(r, present, true);
    answered(await followFeed(r));
    const frame = await dueFrame(r);
    answered(await done(r, { session: SESSION, id: frame.receipt }, true));
    expect(presentation(rig, "feed")).toBeDefined();
    const pending = await dueFrame(r, 1);
    parts.renderCache.stopDrawing(SESSION, "feed");
    answered(await done(r, { session: SESSION, id: pending.receipt }, true));
    expect(presentation(rig, "feed")).toBeUndefined();
    expect(presentation(rig, "request")).toBeDefined();
  });

  // A wake while a frame is out is owed a frame after it, so a draw that woke
  // its own feed would keep a still bar drawing at the moving rate.
  test("moves nothing its feed wakes for: neither the view's data nor the session's state", async () => {
    const { r, parts, changed, rig } = renderer();
    answered(await request({ r, rig }));
    const candidates: Delivery[] = [];
    const draw = (at: Instant) =>
      renderFrame(
        parts,
        SESSION,
        MOVING_FPS,
        { at, tick: 0 as Tick },
        new Set(),
        UNFOLLOWED_FEEDS,
        null,
        (candidate) => {
          candidates.push(candidate);
          return parts.mint();
        },
      );
    const changedBefore = changed.length;
    const revision = rig.sessionState.latestRevision();
    expect(draw(AT)?.failure).toBeNull();
    expect(draw((AT + 1) as Instant)?.failure).toBeNull();
    expect(candidates).toHaveLength(2);
    expect(presentation(rig, "feed")).toBeUndefined();
    expect(changed.slice(changedBefore)).toEqual([]);
    expect(rig.sessionState.latestRevision()).toBe(revision);
  });
});

describe("a level view", () => {
  // The user's file and, handed in over it, a project file that chooses the
  // engine and says its own words: a bar a view at the user level draws
  // differently, followed by a feed.
  async function levelBar(verbs?: RendererVerbs) {
    const t = renderer(verbs);
    const context = checked(undefined, "level.json5");
    fs.writeFileSync(
      path.join(dir, "level.json5"),
      JSON.stringify({
        globals: { menuTimeout: 15 },
        segments: { said: { template: "USER-SAYS" } },
        root: { h: ["said", ...ASKER_GROUPS] },
      }),
    );
    answered(await configure(t, context));
    const origin = context.requested;
    const config = t.rig.cache.snapshotFor(origin);
    const project: Layer = {
      role: "project",
      path: path.join(dir, "project.json5"),
      content: {
        kind: "text",
        text: JSON.stringify({
          globals: { renderer: "juiced" },
          segments: { said: { template: "PROJECT-SAYS" } },
        }),
      },
      listed: {},
    };
    answered(
      await handIn(t.r, {
        kind: "config",
        origin,
        config: { ...config, chain: [...config.chain, project] },
      }),
    );
    answered(await followFeed(t.r));
    const whole = await dueFrame(t.r);
    expect(textOf(parseFrame(whole.bar))).toContain("PROJECT-SAYS");
    answered(await done(t.r, { session: SESSION, id: whole.receipt }, true));
    return t;
  }

  // [LAW:effects-at-boundaries] What a level view changes is what is drawn:
  // the frame the feed pushes next draws the level, while the window, pane
  // and engine the host runs stay the whole bar's.
  test("a level held between requests reaches the next pushed frame, and the surface stays the whole bar's", async () => {
    const t = await levelBar();
    const surface = viewLanes(t.parts, SESSION, null);
    expect(surface).not.toBeNull();

    // Held and let go with no request between: the turn that wrote the key
    // ends by settling the view, and the next due frame draws it.
    t.parts.sessionState.set(SESSION, LEVEL_KEY, askerOf("user"));
    answered(await followFeed(t.r));
    const atUser = await dueFrame(t.r, 1);
    expect(textOf(parseFrame(atUser.bar))).toContain("USER-SAYS");
    expect(viewLanes(t.parts, SESSION, null)).toEqual(surface);
    answered(await done(t.r, { session: SESSION, id: atUser.receipt }, true));

    t.parts.sessionState.set(SESSION, LEVEL_KEY, DISCLOSURE_CLOSED);
    answered(await followFeed(t.r));
    const again = await dueFrame(t.r, 2);
    expect(textOf(parseFrame(again.bar))).toContain("PROJECT-SAYS");
  });

  // The project's file hands the bar to a tmux pane, and the session follows
  // that pane. A view at the user level leaves the project's file out, but the
  // pane still draws the bar, so the statusline still says where it went, and
  // offers no reset the project's pin would undo.
  test("a level view hands the bar to the lane the whole bar chooses, and says what a reset leaves", async () => {
    const t = await levelBar();
    const { r } = t;
    const origin = checked(undefined, "level.json5").requested;
    const config = t.rig.cache.snapshotFor(origin);
    answered(
      await handIn(r, {
        kind: "config",
        origin,
        config: {
          ...config,
          chain: config.chain.map((layer) =>
            layer.role === "project"
              ? {
                  ...layer,
                  content: {
                    kind: "text",
                    text: JSON.stringify({
                      globals: { renderer: "tmux" },
                      segments: { said: { template: "PROJECT-SAYS" } },
                    }),
                  },
                }
              : layer,
          ),
        },
      }),
    );
    answered(
      await handIn(r, {
        kind: "viewers",
        viewers: {
          [SESSION]: {
            lanes: {
              statusline: { subscribers: 1, drawing: true },
              pane: { subscribers: 1, drawing: true },
            },
            pointer: null,
            shown: true,
            joined: 1,
          },
        },
      }),
    );
    const whole = await dueFrame(t.r, 1);
    const handoffText = (frame: typeof whole) =>
      frame.handoff === null ? null : textOf(parseFrame(frame.handoff));
    expect(handoffText(whole)).toContain("stays chosen by its config");
    answered(await done(t.r, { session: SESSION, id: whole.receipt }, true));

    t.parts.sessionState.set(SESSION, LEVEL_KEY, askerOf("user"));
    answered(await followFeed(t.r));
    answered(
      await handIn(r, {
        kind: "viewers",
        viewers: {
          [SESSION]: {
            lanes: {
              statusline: { subscribers: 1, drawing: true },
              pane: { subscribers: 1, drawing: true },
            },
            pointer: null,
            shown: true,
            joined: 1,
          },
        },
      }),
    );
    const atUser = await dueFrame(t.r, 2);
    expect(textOf(parseFrame(atUser.bar))).toContain("USER-SAYS");
    expect(handoffText(atUser)).toBe(handoffText(whole));
  });

  // [LAW:no-ambient-temporal-coupling] A view held is open state, so its
  // draw starts the menus' idle period; the close that ends it lets the
  // view go before the same due turn draws the feed's frame.
  test("the idle close lets a view go, and the frame of its own due turn draws every level", async () => {
    let parts: MainRendererParts | undefined;
    const t = await levelBar({
      ...NO_VERBS,
      closeIdle: () =>
        parts!.sessionState.set(SESSION, LEVEL_KEY, DISCLOSURE_CLOSED),
    });
    parts = t.parts;
    t.parts.sessionState.set(SESSION, LEVEL_KEY, askerOf("user"));
    answered(await followFeed(t.r));
    const atUser = await dueFrame(t.r, 1);
    expect(textOf(parseFrame(atUser.bar))).toContain("USER-SAYS");
    answered(await done(t.r, { session: SESSION, id: atUser.receipt }, true));

    const closed = await dueFrame(t.r, 1 + 15);
    expect(textOf(parseFrame(closed.bar))).toContain("PROJECT-SAYS");
  });

  test.each(["user", "project", "local"] as const)(
    "a view held at %s draws a menu shown",
    async (level) => {
      const { r, parts, rig } = renderer();
      const context = checked(undefined, "levels.json5");
      fs.writeFileSync(
        path.join(dir, "levels.json5"),
        JSON.stringify({ root: { h: ASKER_GROUPS } }),
      );
      await request({ r, rig }, READ, context);
      rig.sessionState.set(SESSION, LEVEL_KEY, askerOf(level));
      using setup = setUpRender(parts, takenRequestOf(context), READ, []);
      const { candidate } = drawRender(
        parts,
        setup,
        LIVE_REQUEST,
        new Set(),
        UNFOLLOWED_FEEDS,
        null,
      );
      expect(candidate.frame.menu.shown).toBe(true);
    },
  );
});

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
        checkoutLocation,
        checked(),
        TEST_ENVIRONMENT,
        REQUEST,
        { clientEndsAt: null, gone: () => false },
        [],
        keepsHost,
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
      await host.answer(() => ({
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
      checkoutLocation,
      checked(),
      TEST_ENVIRONMENT,
      REQUEST,
      { clientEndsAt: null, gone: () => false },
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
        host.answer(() => ({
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
        checkoutLocation,
        drawingTmuxSession(checked(pane, `${id}.json5`)),
        TEST_ENVIRONMENT,
        id as RequestId,
        {
          clientEndsAt: null,
          gone: () => false,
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
      checkoutLocation,
      context,
      TEST_ENVIRONMENT,
      id as RequestId,
      { clientEndsAt: null, gone: () => false },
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

// [LAW:verifiable-goals] Someone who opens the viewer sees all of it, on the
// statusline Claude Code draws and on a feed's frame alike: every row Claude
// Code shows of a statusline and no more, the toolbar on the last, and no row
// past the columns Claude Code keeps, so the scrollbar's column stands.
describe("the diagnostics viewer stands whole in what Claude Code shows of a statusline", () => {
  // Flags enough that their one message needs more rows than any bound.
  const flags = Array.from({ length: 100 }, (_, i) => `--unknown-${i}`);
  // The open viewer as the statusline draws it and as a feed's frame does.
  async function viewers(termRows: number, strips: number | undefined) {
    const terminal = { termCols: 60, termRows };
    const t = renderer(undefined, undefined, undefined, () => ({
      ...NO_DISPLAY_ISSUES,
      ...(strips !== undefined && { stripRows: stripRowsOf(strips) }),
    }));
    const current = checked(
      undefined,
      "config.json5",
      terminal,
      PROJECT,
      rigHook(),
      flags,
    );
    const statusline = async () =>
      parseFrame(
        presentOf(answered(await request(t, READ, current)).effects).frame,
      );
    const open = viewerLink(await statusline(), "open");
    const [opens] = effectsOf(open!.url);
    t.parts.sessionState.set(SESSION, DIAGNOSTICS_VIEWING, opens!.args[2]!);
    answered(await followFeed(t.r));
    const feed = parseFrame((await dueFrame(t.r)).bar);
    return [await statusline(), feed];
  }
  test.each([
    ["in the client's terminal", 24, undefined, 7],
    ["at the viewer's own ceiling", 80, undefined, MAX_VIEWER_ROWS],
    // The strips' rows bound the bar whatever the client's terminal measures,
    // which shrinks as a strip trading rows with it grows.
    ["in the rows the session's strips leave it", 34, 9, 9],
    ["in strips taller than the client's statusline", 20, 9, 9],
    ["in a held strip shorter than the client's statusline", 40, 3, 3],
  ])("%s", async (_, termRows, strips, rows) => {
    for (const viewer of await viewers(termRows, strips)) {
      expect(viewer.rows).toHaveLength(rows);
      expect(plainOf(viewer.rows.at(-1)!.runs)).toContain("[1/1]");
      // 60 columns less Claude Code's two margins on each side.
      for (const row of viewer.rows)
        expect(cellWidth(plainOf(row.runs))).toBe(56);
      // The scrollbar's column, last in every row, from ▲ to ▼.
      const scrollbar = viewer.rows.map((row) => plainOf(row.runs).at(-1));
      expect([scrollbar[0], scrollbar.at(-1)]).toEqual(["▲", "▼"]);
    }
  });
  // Claude Code shows no statusline in a terminal 10 rows tall, so the
  // viewer takes the one row any bar takes: its toolbar.
  test("in a terminal too short for a statusline", async () => {
    for (const viewer of await viewers(10, undefined)) {
      expect(viewer.rows).toHaveLength(1);
      expect(plainOf(viewer.rows[0]!.runs)).toContain("[1/1]");
    }
  });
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
        released: [],
        handed: [],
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
