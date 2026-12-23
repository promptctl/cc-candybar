import { noTmuxReads } from "../helpers/tmux-reads";
import { keepsHost } from "../helpers/keeps-host";
// [LAW:behavior-not-structure] A plugin's `sources`, through what a session
// sees and what the daemon reports: the bar a session's view draws, the holds
// and watches the storage owner counts, the load events — never which internal
// function ran. Every view here is the daemon's own: a render cache over the
// payload providers, declared by `declareLanes`, drawn from `sessionSource`.

import { byteCountOf } from "../../src/daemon/foundations/memory-limit";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { locatedOnDisk } from "../helpers/located";
import { TEST_ENV } from "../helpers/session-environment";
import {
  daemonFactsOf,
  FILE_EVENTS_STALLED,
} from "../../scripts/lib/draw-fixtures/daemon-facts";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import {
  eventRenderer,
  hostHeld,
  NO_ACTS,
  NOTHING_STORED,
  unfollowedCollector,
} from "../helpers/renderers";
import { TEST_SESSION } from "../../scripts/lib/draw-fixtures/payload-session";
import { withTranscriptLanes } from "../../scripts/lib/draw-fixtures/payload-owners";
import { observable, reaction, runInAction, type IObservableValue } from "mobx";
import { RefreshLedger } from "../../src/utils/refresh-ledger";
import { valueOf } from "../../src/utils/logfmt";
import { HOST, hostOf } from "../../scripts/lib/host";
import { WORLD, worldOf, processLauncher } from "../helpers/host";
import type { Host, World } from "../../src/host";
import { TEST_SIGNER } from "../helpers/link-signer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPayloadProviders } from "../../src/daemon/payload-providers";
import { settledPrices } from "../helpers/prices";
import { handDelivery, type HandDelivery } from "../helpers/hand-delivery";
import {
  WatcherRegistry,
  type WatcherCounters,
} from "../../src/daemon/cache/watchers";
import {
  pluginLoadLine,
  RenderCache,
  type SessionView,
} from "../../src/renderer/render-cache";
import type { Collector } from "../../src/daemon/collector";
import { collected } from "../helpers/collected";
import {
  projectSources,
  renderOptionsOf,
  sourceFieldsOf,
  sourceSummaryOf,
} from "../../src/renderer/render-payload";
import {
  sessionSource,
  type SessionSource,
} from "../../src/renderer/session-source";
import { SessionState } from "../../src/renderer/session-state";
import type { DaemonFacts } from "../../src/facts/world-state";
import { restamp } from "../../src/facts/fact";
import { EMPTY_HISTORY_DEPTH } from "../../src/renderer/settings-history";
import { drawDsl } from "../../src/dsl/render";
import { segmentErrorsOf } from "../../scripts/lib/draw-fixtures/draw-payload";
import { VariableStore } from "../../src/var-system/store";
import { resolvePath, SourceRegistry } from "../../src/var-system/sources";
import { UNFOLLOWED_FEEDS, type Drawing } from "../../src/config/lanes";
import { renderConfig, type ConfigDraw } from "../helpers/config-fixture";
import { instantOf } from "../../src/utils/instant";
import { ABSENT, failed, ok, PENDING } from "../../src/utils/outcome";
import type { Run } from "../../src/facts/source-identity";
import { settledLane } from "../../src/utils/reading";
import { installFromRepo } from "../../src/plugin-install";
import { REPO_PLUGIN_DIR } from "../../src/daemon/config-discovery/plugin-folders";
import { textOf, ansiOf, parseFrame } from "../../src/render/frame";
import { heardRequest } from "../helpers/click";
import { takenRequestOf } from "../../src/renderer/world-states";
import { viewHook } from "../../scripts/lib/draw-fixtures/view-facts";
import { ReloadSignal } from "../helpers/reload-signal";
import { whenObserved } from "../helpers/observed-value";
import { eventually } from "../helpers/test-end";
import { manualDirectoryWatches } from "../../scripts/lib/draw-fixtures/directory-watches";
import { locations, stateDir } from "../../src/daemon/paths";
import {
  configHost,
  followManagedStorage,
  loadDiscovered,
  type ConfigHost,
} from "../helpers/config-host";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { SourceRuns } from "../../src/daemon/source-runs";
import type { WorldStates } from "../../src/renderer/world-states";
import { NOTHING_READ } from "../../src/dsl/view-source";
import { mainRenderer } from "../../src/renderer/main";
import { rendererParts } from "../helpers/renderer-parts";
import {
  rendererHost,
  type RendererHost,
} from "../../src/daemon/renderer-host";
import { answerStatusline } from "../../src/daemon/statusline-answer";
import { publishingFrames } from "../../src/daemon/foundations/frame-publication";
import { checkRenderRequest } from "../../src/daemon/render-checkpoint";
import { PROTOCOL_VERSION } from "../../src/daemon/foundations/protocol";
import type { Frame } from "../../src/render/frame";
import type { RequestId } from "../../src/renderer-interface/interface";
import type { RequestFacts } from "../../src/daemon/foundations/request-event";

import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { TEST_ENVIRONMENT } from "../helpers/session-environment";
import { TAKEN } from "../../src/daemon/foundations/delivery";
import { inProcessParser } from "../../src/utils/transcript-parser";
import { inForceInputs } from "../../src/config/effective-globals";
import { drawnSelection } from "../../scripts/lib/draw-fixtures/selection";
import { keyedEnvironment } from "../../src/daemon/foundations/session-env";
import { nothingHeard } from "../helpers/session-environment";

const S1 = sessionIdOf("s1");

const SOURCE = `{ scope: "session", refresh: { watch: true }, read: { file: { json: true } } }`;
const STATUS = "plugins.p.status";

let dir: string;
let cleanups: Array<() => void>;
// The machine a test runs on: this worker's own unless its describe states another.
let host: Host = HOST;
let world: World = WORLD;
beforeEach(() => {
  host = HOST;
  world = WORLD;
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccb-sources-")));
  cleanups = [() => fs.rmSync(dir, { recursive: true, force: true })];
});
afterEach(() => {
  for (const fn of cleanups.reverse()) fn();
});

function write(rel: string, contents: string): string {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, contents);
  return p;
}

// The fixture plugin: one session source, a segment gated on it, one that
// reads it unguarded, and whatever else a test lays beside them.
function plugin(extra = "", folder = path.join(dir, "p")): string {
  const definition = path.join(folder, "plugin.json5");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(
    definition,
    `{
      sources: { status: ${SOURCE} },
      segments: {
        gated: { when: '{{ hasKey .plugins.p "status" }}', template: 'home={{ .plugins.p.status.home }}' },
        bare: { template: 'bare={{ .plugins.p.status.home }}' },
      },
      ${extra}
    }`,
  );
  return definition;
}

// A user config listing the fixture plugin and placing `placed`.
function config(placed: readonly string[], more = ""): string {
  plugin();
  return write(
    "config.json5",
    `{ plugins: ["./p/plugin.json5"], segments: { mine: { template: "mine" } }, root: { h: ${JSON.stringify(placed)} } ${more} }`,
  );
}

// The program's contract: the whole file, renamed into place.
function programWrites(storage: string, sid: string, doc: unknown): void {
  fs.mkdirSync(storage, { recursive: true });
  const tmp = path.join(storage, `.${sid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(doc));
  fs.renameSync(tmp, path.join(storage, `${sid}.json`));
}

interface Rig {
  readonly directories: ReturnType<typeof manualDirectoryWatches>;
  readonly cache: RenderCache<SessionSource>;
  // The host's half: what discovery hands the cache at each origin.
  readonly configs: ConfigHost;
  readonly providers: ReturnType<typeof createPayloadProviders>;
  readonly counters: WatcherCounters;
  // What the daemon's owner of file events says, by hand: its period too.
  readonly fileEvents: HandDelivery;
  readonly sessionState: SessionState;
  readonly warnings: IObservableValue<DaemonFacts["fileEvents"]>;
  readonly reloads: ReloadSignal;
  readonly lines: string[];
  readonly collector: Collector;
  readonly worldStates: WorldStates;
  readonly route: (host: RendererHost) => void;
  // A request's turn as the main renderer takes one: the world state the
  // collector read at its keys taken, the session's view held, and the
  // cache's subscriptions handed back to the collector.
  reference(
    configFile: string,
    sid?: string,
  ): ReturnType<RenderCache<SessionSource>["referenceSession"]>;
  // What the turn that opens session s1's view reads of it, before that
  // turn's subscriptions reach the collector.
  inTurn<T>(
    configFile: string,
    read: (view: SessionView<SessionSource>) => T,
  ): T;
}

// The daemon's own composition of a render cache (src/daemon/daemon.ts).
function rig(): Rig {
  const directories = manualDirectoryWatches();
  const counters: WatcherCounters = {
    watchersOpened: 0,
    watchersClosed: 0,
    watchRefusals: 0,
    watchErrors: 0,
    dirWatchesOpened: 0,
    dirWatchesClosed: 0,
  };
  const lines: string[] = [];
  const log = (level: string, message: string): void => {
    lines.push(`${level} ${message}`);
  };
  const reloads = new ReloadSignal();
  const watchers = new WatcherRegistry({
    watchDirectory: directories.open,
    clock: reloads.clock,
    counters,
    logger: log,
  });
  // Every file here lives in one folder, so the sessions' transcript watches
  // would share it with the storage folders these cases count: the trigger
  // hears nothing here, as in every rig.
  const fileEvents = handDelivery();
  const ledger = new RefreshLedger(log);
  const providers = withTranscriptLanes({
    ledger,
    environment: TEST_ENVIRONMENT,
    ...createPayloadProviders({ tmux: noTmuxReads,
      parser: inProcessParser(),
      timeZone: SAMPLE_REGION.timeZone,
      prices: settledPrices,
      clock: systemTimekeeper,
      launcher: world.launcher,
      host,
      watchers,
      fileEvents,
      logger: log,
      ledger,
      sourceRuns: new SourceRuns({
        ledger,
        watchers,
        launcher: world.launcher,
        clock: systemTimekeeper,
      }),
    }),
  });
  const sessionState = new SessionState();
  sessionState.take(S1, null, null);
  const warnings = observable.box<DaemonFacts["fileEvents"]>([], {
    deep: false,
  });
  const hints = {
    env: { ...TEST_ENV, CLAUDE_CONFIG_DIR: path.join(dir, "claude") },
  };
  const served = collected(
    {
      owners: providers,
      daemon: () => daemonFactsOf(warnings.get()),
      log,
    },
    cleanups,
  );
  const cache = new RenderCache<SessionSource>(
    {
      region: SAMPLE_REGION,
      editRevision: () => null,
      clock: systemTimekeeper,
      locations: locations(host),
      sessionState,
      log,
      source: sessionSource({
        sessionState,
        worldStates: served.worldStates,
        home: providers.home,
        log: () => {},
        history: () => EMPTY_HISTORY_DEPTH,
        navigation: () => 0,
      }),
    },
    {
      budgetBytes: byteCountOf(1024 * 1024 * 1024),
      observers: reloads.observers,
    },
  );
  served.serve(cache);
  const stopFollowing = followManagedStorage(cache, providers.managedStorage);
  const configs = configHost(cache, {
    locations: locations(host),
    stateDir: stateDir(host),
    watchers,
    log,
    reloaded: (folders) => providers.managedStorage.recheck(folders),
  });
  cleanups.push(() => {
    cache.close();
    stopFollowing();
    configs.close();
    // The watch-less trigger built over them, then every provider's own.
    providers.transcriptLanes.close();
    for (const [, close] of providers.closes) close();
    watchers.closeAll();
  });
  return {
    directories,
    cache,
    configs,
    providers,
    counters,
    fileEvents,
    sessionState,
    warnings,
    reloads,
    lines,
    collector: served.collector,
    worldStates: served.worldStates,
    route: served.route,
    reference: (configFile, sid = "s1") => {
      const facts = takenRequestOf(heardRequest(sid, dir, hints));
      return served.config(facts, () =>
        cache.referenceSession(configs.at(dir, dir, configFile), facts),
      );
    },
    inTurn: (configFile, read) => {
      const facts = takenRequestOf(heardRequest("s1", dir, hints));
      let seen: ReturnType<typeof read> | undefined;
      const held = served.config(facts, () => {
        const opened = cache.referenceSession(
          configs.at(dir, dir, configFile),
          facts,
        );
        seen = read(opened.view);
        return opened;
      });
      cleanups.push(() => held[Symbol.dispose]());
      return seen!;
    },
  };
}

// One frame of the session's view, as the daemon draws one: its payload as
// the view derives it, this draw's own facts beside it.
function draw(view: SessionView<SessionSource>): {
  readonly text: string;
  readonly errors: readonly string[];
} {
  const effective = view.source.effective();
  const selection = drawnSelection(effective);
  const { frame, warnings } = drawDsl(
    view.state.config,
    view.state.compiled,
    view.store,
    view.registry,
    {
      ...inForceInputs(selection),
      drawing: { by: "request", client: "statusline" } satisfies Drawing,
      feeds: UNFOLLOWED_FEEDS,
      today: undefined,
    },
    instantOf(new Date()),
    renderOptionsOf(effective, 200),
    selection,
  );
  const errors = segmentErrorsOf(warnings);
  return { text: textOf(frame), errors };
}

// The view of session `sid`, held as a render holds it, released at cleanup.
function viewOf(
  r: Rig,
  configFile: string,
  sid = "s1",
): SessionView<SessionSource> {
  const reference = r.reference(configFile, sid);
  cleanups.push(() => reference[Symbol.dispose]());
  return reference.view;
}

const storageOf = (folder = path.join(dir, "p")): string =>
  path.join(fs.realpathSync(folder), "session");

// The source's lane has answered its first read.
async function answered(
  view: SessionView<SessionSource>,
  name = STATUS,
): Promise<void> {
  await whenObserved(
    () => view.source.facts().sources[name]?.kind !== "pending",
    `${name}'s first read`,
  );
}

// The program writes once. Deliver its directory event at that point and
// observe the consumer's asynchronous read completing.
function writeAndShow(
  rig: Rig,
  folder: string,
  sid: string,
  document: unknown,
  shown: () => boolean,
  what: string,
): Promise<void> {
  programWrites(folder, sid, document);
  rig.directories.change(fs.realpathSync(folder), `${sid}.json`);
  rig.reloads.clock.sweep();
  return eventually(shown, what);
}

describe("a source's declaration", () => {
  function clean(o: ConfigDraw): string {
    if (o.kind !== "clean")
      throw new Error(`expected clean, got ${JSON.stringify(o)}`);
    return textOf(o.rendered);
  }
  function fatal(o: ConfigDraw): string {
    if (o.kind !== "fatal")
      throw new Error(`expected fatal, got ${JSON.stringify(o)}`);
    return [o.message, ...o.warnings].join("\n");
  }
  const listing = (sources: string, extra = ""): string => {
    write(
      "p/plugin.json5",
      `{ sources: ${sources}, segments: { s: { template: "s" } }, ${extra} }`,
    );
    return write(
      "config.json5",
      `{ plugins: ["./p/plugin.json5"], segments: { mine: { template: "mine" } }, root: { h: ["mine"] } }`,
    );
  };

  test("the built arm loads, lowered to a session document in the plugin folder's managed storage", () => {
    const r = rig();
    const p = listing(`{ status: ${SOURCE} }`);
    const loaded = loadDiscovered(dir, dir, p, {
      region: SAMPLE_REGION,
      clock: systemTimekeeper,
      stateDir: stateDir(host),
      locations: locations(host),
      sessionState: r.sessionState,
    });
    try {
      expect(loaded.error).toBeNull();
      expect(loaded.state!.config.variables[STATUS]).toEqual({
        kind: "source",
        storage: path.join(dir, "p", "session"),
      });
      expect([...loaded.state!.sources]).toEqual([
        [STATUS, path.join(dir, "p", "session")],
      ]);
      // A build holds no folder; the cache's hold on the state it serves
      // makes it, so the program has somewhere to write.
      expect(fs.existsSync(path.join(dir, "p", "session"))).toBe(false);
      r.cache.getOrCreate(r.configs.at(dir, dir, p));
      expect(fs.statSync(path.join(dir, "p", "session")).isDirectory()).toBe(
        true,
      );
    } finally {
      loaded.state?.registry.dispose();
    }
  });

  test.each([
    [
      "another scope",
      `{ scope: "repo", refresh: { watch: true }, read: { file: { json: true } } }`,
      "sources.status.scope",
    ],
    [
      "another trigger",
      `{ scope: "session", refresh: { period: "10s" }, read: { file: { json: true } } }`,
      "sources.status.refresh.period",
    ],
    [
      "no trigger",
      `{ scope: "session", read: { file: { json: true } } }`,
      "sources.status.refresh",
    ],
    [
      "another reader",
      `{ scope: "session", refresh: { watch: true }, read: { module: "./read.mjs" } }`,
      "sources.status.read.module",
    ],
    [
      "a text read",
      `{ scope: "session", refresh: { watch: true }, read: { file: { text: true } } }`,
      "sources.status.read.file.text",
    ],
    [
      "a file path",
      `{ scope: "session", refresh: { watch: true }, read: { file: { json: true, path: "./x.json" } } }`,
      "sources.status.read.file.path",
    ],
    [
      "a field no source has",
      `{ scope: "session", refresh: { watch: true }, read: { file: { json: true } }, key: "x" }`,
      "sources.status.key",
    ],
  ])(
    "%s drops the plugin, naming the field and what is built",
    async (_what, source, field) => {
      const message = fatal(
        await renderConfig(world, listing(`{ status: ${source} }`), dir),
      );
      expect(message).toContain(
        `plugin ${path.join(dir, "p/plugin.json5")} was not loaded`,
      );
      expect(message).toContain(field);
      expect(message).toContain(
        `what is built is a source {"scope":"session","refresh":{"watch":true},"read":{"file":{"json":true}}}`,
      );
    },
  );

  test("a dropped plugin declares no sources: no folder made, no watch held", () => {
    const r = rig();
    write(
      "p/plugin.json5",
      `{ sources: { status: ${SOURCE} }, segments: { s: { template: "{{ " } } }`,
    );
    const p = write(
      "config.json5",
      `{ plugins: ["./p/plugin.json5"], segments: { mine: { template: "mine" } }, root: { h: ["mine"] } }`,
    );
    const loaded = loadDiscovered(dir, dir, p, {
      region: SAMPLE_REGION,
      clock: systemTimekeeper,
      stateDir: stateDir(host),
      locations: locations(host),
      sessionState: r.sessionState,
    });
    try {
      expect(
        loaded.state!.plugins.dropped.map((d) => [d.scope, d.name]),
      ).toEqual([["plugins", "p"]]);
      expect(loaded.state!.sources.size).toBe(0);
      expect(fs.existsSync(path.join(dir, "p", "session"))).toBe(false);
      expect(r.providers.managedStorage.stats().folders).toBe(0);
    } finally {
      loaded.state?.registry.dispose();
    }
  });

  test("a user config naming a dropped plugin's source still loads: its read draws the drop, and its run refreshes nothing of it", () => {
    const r = rig();
    write(
      "p/plugin.json5",
      `{ sources: { status: ${SOURCE} }, segments: { s: { template: "{{ " } } }`,
    );
    const p = write(
      "config.json5",
      `{ plugins: ["./p/plugin.json5"],
         actions: { raise: { run: ["/bin/true"], refreshes: ["plugins.p.status"] } },
         segments: { mine: { template: "x{{ .plugins.p.status.home }}" } },
         root: { h: ["mine"] } }`,
    );
    const loaded = loadDiscovered(dir, dir, p, {
      region: SAMPLE_REGION,
      clock: systemTimekeeper,
      stateDir: stateDir(host),
      locations: locations(host),
      sessionState: r.sessionState,
    });
    try {
      expect(loaded.error).toBeNull();
      const { config, plugins } = loaded.state!;
      expect(plugins.dropped.map((d) => [d.scope, d.name])).toEqual([
        ["plugins", "p"],
      ]);
      // The namespace is the drop, so every name under it reads it.
      expect(config.variables["plugins.p"]).toMatchObject({ kind: "dropped" });
      expect(config.actions.raise).toMatchObject({ refreshes: [] });
      expect([...plugins.reached]).toEqual([
        path.join(dir, "p", "plugin.json5"),
      ]);
    } finally {
      loaded.state?.registry.dispose();
    }
  });

  test("a source's name is one identifier", async () => {
    const message = fatal(
      await renderConfig(world, listing(`{ "a.b": ${SOURCE} }`), dir),
    );
    expect(message).toContain(`source name "a.b" is not one identifier`);
  });

  test("a source and a variable of the same name is a load error naming both", async () => {
    const message = fatal(
      await renderConfig(
        world,
        listing(
          `{ status: ${SOURCE} }`,
          `variables: { status: { kind: "literal", value: 1 } }`,
        ),
        dir,
      ),
    );
    expect(message).toContain(
      `source "status" and variable "status" are one name`,
    );
  });

  // [LAW:one-source-of-truth] A session's file is one document: two sources
  // reading it would be two names for it.
  test("two sources reading the same session file drop the plugin, naming both and the file", async () => {
    const message = fatal(
      await renderConfig(
        world,
        listing(`{ status: ${SOURCE}, other: ${SOURCE} }`),
        dir,
      ),
    );
    expect(message).toContain(
      `plugin ${path.join(dir, "p/plugin.json5")} was not loaded`,
    );
    expect(message).toContain(
      `sources.status: sources .plugins.p.status and .plugins.p.other read the same file, ${path.join(dir, "p", "session", "<session id>.json")}: a session's file is one document, read by one source`,
    );
  });

  test("another plugin whose folder is the same real folder is dropped, naming both sources and the file", async () => {
    write(
      "p/plugin.json5",
      `{ sources: { status: ${SOURCE} }, segments: { s: { template: "s" } } }`,
    );
    fs.symlinkSync(path.join(dir, "p"), path.join(dir, "q"));
    const p = write(
      "config.json5",
      `{ plugins: ["./p/plugin.json5", "./q/plugin.json5"], segments: { mine: { template: "mine" } }, root: { h: ["mine", "plugins.p.s", "plugins.q.s"] } }`,
    );
    const message = fatal(await renderConfig(world, p, dir));
    expect(message).toContain(
      `plugin ${path.join(dir, "q/plugin.json5")} was not loaded`,
    );
    expect(message).not.toContain(
      `plugin ${path.join(dir, "p/plugin.json5")} was not loaded`,
    );
    expect(message).toContain(
      `sources .plugins.p.status and .plugins.q.status read the same file, ${path.join(dir, "p", "session", "<session id>.json")}`,
    );
  });

  test("`variables:` cannot author a source", async () => {
    write(
      "p/plugin.json5",
      `{ variables: { status: { kind: "source", storage: "/tmp" } }, segments: { s: { template: "s" } } }`,
    );
    const p = write(
      "config.json5",
      `{ plugins: ["./p/plugin.json5"], segments: { mine: { template: "mine" } }, root: { h: ["mine"] } }`,
    );
    const message = fatal(await renderConfig(world, p, dir));
    expect(message).toContain(
      `plugin ${path.join(dir, "p/plugin.json5")} was not loaded`,
    );
    expect(message).toContain("variables.status.kind");
  });

  // [LAW:nothing-unseen] The config-load event counts the sources the loaded
  // plugins declared, and `pluginVariables=` counts only what `variables:`
  // declared, never a source's synthesized variable.
  test("the load event counts sources apart from plugin variables", () => {
    const r = rig();
    write("q/plugin.json5", `{ sources: { other: ${SOURCE} } }`);
    write(
      "p/plugin.json5",
      `{ sources: { status: ${SOURCE} }, variables: { v: { kind: "literal", value: 1 } } }`,
    );
    const p = write(
      "config.json5",
      `{ plugins: ["./p/plugin.json5", "./q/plugin.json5"], segments: { mine: { template: "mine" } }, root: { h: ["mine"] } }`,
    );
    const loaded = loadDiscovered(dir, dir, p, {
      region: SAMPLE_REGION,
      clock: systemTimekeeper,
      stateDir: stateDir(host),
      locations: locations(host),
      sessionState: r.sessionState,
    });
    try {
      expect(pluginLoadLine(loaded.layers, loaded.state!)).toContain(
        " plugins loaded=2 sources=2 pluginVariables=1 dropped=0 ",
      );
    } finally {
      loaded.state?.registry.dispose();
    }
  });
});

// The fixture runs no plugin program: every declared source
// reads absent, as a session's does before its program first writes.
describe("rendering a source before the plugin writes", () => {
  test("a hasKey-gated segment exits clean, the segment hidden", async () => {
    const outcome = await renderConfig(
      world,
      config(["mine", "plugins.p.gated"]),
      dir,
    );
    if (outcome.kind !== "clean") throw new Error(JSON.stringify(outcome));
    expect(outcome.warnings).toEqual([]);
    expect(textOf(outcome.rendered)).toContain("mine");
    expect(textOf(outcome.rendered)).not.toContain("home=");
  });

  test("the same read unguarded exits fatal, naming the missing field", async () => {
    const outcome = await renderConfig(
      world,
      config(["mine", "plugins.p.bare"]),
      dir,
    );
    if (outcome.kind !== "fatal") throw new Error(JSON.stringify(outcome));
    expect(outcome.message).toContain('segment "plugins.p.bare"');
    expect(outcome.message).toContain(
      'field "plugins.p.status.home" not found on receiver',
    );
  });
});

describe("a session reads its source", () => {
  test("absent until the program writes: hasKey reads false and the gated segment hides; the write draws the field", async () => {
    const r = rig();
    const view = viewOf(r, config(["mine", "plugins.p.gated"]));
    await answered(view);
    expect(view.source.facts().sources[STATUS]).toMatchObject(ABSENT);
    const before = draw(view);
    expect(before.errors).toEqual([]);
    expect(before.text).toContain("mine");
    expect(before.text).not.toContain("home=");
    await writeAndShow(
      r,
      storageOf(),
      "s1",
      { home: "/h/one" },
      () => draw(view).text.includes("home=/h/one"),
      "the program's write",
    );
    expect(draw(view).errors).toEqual([]);
  });

  test("an unguarded read before the write is the missing-field error", async () => {
    const r = rig();
    const view = viewOf(r, config(["plugins.p.bare"]));
    await answered(view);
    const { errors } = draw(view);
    expect(errors).toEqual([expect.stringContaining("not found on receiver")]);
    expect(errors[0]).toContain("status");
  });

  test("another session's file is not this session's", async () => {
    const r = rig();
    const file = config(["plugins.p.gated"]);
    const a = viewOf(r, file, "s-a");
    const b = viewOf(r, file, "s-b");
    await answered(a);
    await answered(b);
    await writeAndShow(
      r,
      storageOf(),
      "s-a",
      { home: "/a" },
      () => draw(a).text.includes("home=/a"),
      "session a's write",
    );
    expect(draw(b).text).not.toContain("home=");
  });

  test("a shell keyed on a source no segment reads runs with the source's value, and the view holds the source's key", async () => {
    const r = rig();
    const counter = path.join(dir, "runs");
    plugin(
      `variables: { runs: { kind: "shell", command: "echo x >> ${counter}; wc -l < ${counter} | tr -d ' '", cache: { key: '{{ .plugins.p.status.home }}' } } },`,
    );
    const p = write(
      "config.json5",
      `{ plugins: ["./p/plugin.json5"], segments: { mine: { template: "runs={{ .plugins.p.runs }}" } }, root: { h: ["mine"] } }`,
    );
    const view = viewOf(r, p);
    await answered(view);
    expect(view.source.facts().sources).toHaveProperty([STATUS]);
    expect(r.providers.managedStorage.stats().referenced).toBe(1);
    const runs = (): number =>
      Number(/runs=(\d+)/.exec(draw(view).text)?.[1] ?? 0);
    // Before the write the key has nothing to read, so the shell has not run.
    expect(runs()).toBe(0);
    await writeAndShow(
      r,
      storageOf(),
      "s1",
      { home: "/one" },
      () => runs() > 0,
      "the shell's run under the first value",
    );
    const first = runs();
    await writeAndShow(
      r,
      storageOf(),
      "s1",
      { home: "/two" },
      () => runs() > first,
      "the shell's run under the second value",
    );
  });
});

// The view derives a source's document from its payload, compared by content.
describe("a source's document", () => {
  function sourceDoc(payload: () => unknown) {
    const store = new VariableStore(systemTimekeeper);
    const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
    registry.declareSourceDocument(STATUS);
    registry.bindInputs({
      session: () => TEST_SESSION,
      read: (p) => resolvePath(payload(), p),
      ...NOTHING_READ,
      drawnAt: () => {
        throw new Error("no depth is read");
      },
    });
    cleanups.push(() => registry.dispose());
    return () => store.readDocument(STATUS);
  }

  test("reads the payload's reading at its own name: pending, ok, absent, failed", () => {
    for (const reading of [
      PENDING,
      ok({ home: "/h" }),
      ABSENT,
      { kind: "failed", reason: "bad json" },
    ]) {
      expect(
        sourceDoc(() => ({ plugins: { p: { status: reading } } }))(),
      ).toEqual(reading);
    }
  });

  test("anything else at its name reads failed, never a throw", () => {
    for (const held of [null, 3, "x", { kind: "other" }]) {
      expect(sourceDoc(() => ({ plugins: { p: { status: held } } }))()).toEqual(
        {
          kind: "failed",
          failedAt: "read",
          reason: `variable "${STATUS}": the view's payload holds no source reading at "${STATUS}"`,
        },
      );
    }
  });

  test("a payload without it reads failed, naming the variable: the declaration did not take it", () => {
    expect(sourceDoc(() => ({ plugins: {} }))()).toEqual({
      kind: "failed",
      failedAt: "read",
      reason: `variable "${STATUS}": the view's payload has no "${STATUS}": its declaration did not take the source the config declares`,
    });
  });
});

// Session s1's statusline requests over `configFile`, answered as the daemon
// answers one (src/daemon/statusline-answer.ts): the session's config, then
// the request, through the main renderer over the rig's cache. Each answer is
// the frame its request's present carried, with the request's render event.
function statusline(r: Rig, configFile: string) {
  const presented: Frame[] = [];
  const renderer = mainRenderer(
    rendererParts({
      cache: r.cache,
      sessionState: r.sessionState,
      worldStates: r.worldStates,
    }),
    NOTHING_STORED,
  );
  const host = rendererHost(
    DEFAULT_RENDERER_NAME,
    systemTimekeeper,
    hostHeld(
      eventRenderer(async (input) => {
        const output = await renderer.answer(input);
        if (output.kind === "answered")
          for (const effect of output.effects)
            if (effect.kind === "present")
              presented.push(parseFrame(effect.frame));
        return output;
      }),
    ),
    () => {},
    unfollowedCollector(r.collector),
    { ...NO_ACTS, configs: r.configs.discovery },
  );
  r.route(host);
  cleanups.push(host.closeWake);
  let id = 0;
  return async (): Promise<{ text: string; facts: RequestFacts }> => {
    const hookData = viewHook(dir, "s1");
    const checked = checkRenderRequest(
      {
        v: PROTOCOL_VERSION,
        kind: "render",
        hookData,
        args: ["cc-candybar", "--config", configFile],
        cwd: dir,
        encoding: "frame",
        ...keyedEnvironment({
          ...TEST_ENV,
          CLAUDE_CONFIG_DIR: path.join(dir, "claude"),
        }),
      },
      { firstSightOfUnknownHookField: () => false },
      () => {},
      nothingHeard(dir),
    );
    if (!checked.ok) throw new Error(checked.problems.join("; "));
    const facts: RequestFacts = [];
    const answered = await answerStatusline(
      host,
      publishingFrames(TEST_SIGNER),
      r.collector,
      systemTimekeeper,
      new AbortController().signal,
      locatedOnDisk(checked.req),
      TEST_ENVIRONMENT,
      ++id as RequestId,
      { kind: "known" },
      { clientEndsAt: null, gone: () => false, site: { kind: "refused", reason: "this case reads no rows" },
      took: () => {} },
      facts,
      keepsHost,
    );
    answered.settled(TAKEN);
    expect(answered.outcome).toEqual({ kind: "ok" });
    return { text: textOf(presented.at(-1)!), facts };
  };
}

describe("a session's first bar", () => {
  // A request draws once from the world state, so the file's value must have
  // landed in it first: the view's source answers before the draw reads it.
  test("draws a source its session file already holds, not its pending cells", async () => {
    const r = rig();
    const file = config(["plugins.p.gated"]);
    programWrites(storageOf(), "s1", { home: "here" });
    const view = viewOf(r, file);
    await answered(view);
    expect(draw(view).text).toContain("home=here");
  });

  test("draws it again on the first request after the session was retired", async () => {
    const r = rig();
    const ask = statusline(r, config(["plugins.p.gated"]));
    programWrites(storageOf(), "s1", { home: "here" });
    await ask();
    // [LAW:no-ambient-temporal-coupling] A pending receipt can hold the
    // session across a sweep. Keep sweeping until the idle session retires.
    await eventually(() => {
      r.collector.sweep();
      return r.collector.stats().sessions === 0;
    }, "the session's retire answered");
    expect(r.cache.referenceView(S1)).toBeNull();
    expect((await ask()).text).toContain("home=here");
  });
});

describe("the session subscribes to every source the config declares", () => {
  test("a pick of a preset reading no source keeps its key held", async () => {
    const r = rig();
    const file = config(
      ["plugins.p.gated"],
      `, presets: { bare: { root: { h: ["mine"] } } }`,
    );
    const view = viewOf(r, file);
    await answered(view);
    expect(Object.keys(view.source.facts().sources)).toEqual([STATUS]);
    expect(r.providers.managedStorage.stats().referenced).toBe(1);
    r.sessionState.set(S1, "preset", "bare");
    expect(Object.keys(view.source.facts().sources)).toEqual([STATUS]);
    expect(r.providers.managedStorage.stats().referenced).toBe(1);
    expect(draw(view).text).toContain("mine");
  });

  test("the turn that opens the view draws a source its world state does not carry yet as pending, not missing", () => {
    const r = rig();
    const seen = r.inTurn(config(["mine"]), (view) => ({
      carried: Object.keys(view.source.facts().sources),
      reading: resolvePath(view.source.payload(), STATUS),
    }));
    expect(seen).toEqual({ carried: [], reading: PENDING });
  });

  test("a config placing no segment that reads the source still declares and holds it", async () => {
    const r = rig();
    const view = viewOf(r, config(["mine"]));
    expect(Object.keys(view.source.facts().sources)).toEqual([STATUS]);
    expect(r.providers.managedStorage.stats().referenced).toBe(1);
    expect(r.providers.managedStorage.stats().folders).toBe(1);
  });

  // [LAW:nothing-unseen] The render event's fields.
  test("the render event counts the declared sources and names the pending and failed ones", () => {
    const sourcesFactOf = (...args: Parameters<typeof sourceSummaryOf>) =>
      sourceFieldsOf(sourceSummaryOf(...args));
    expect(sourcesFactOf([], new Map(), { sources: {}, runs: {} })).toEqual({
      sources: "0",
      sourcesPending: "-",
      sourcesFailed: "-",
    });
    const at = instantOf(new Date(0));
    expect(
      sourcesFactOf(
        [
          "plugins.a.s",
          "plugins.b.s",
          "plugins.c.s",
          "plugins.d.s",
          "plugins.e.s",
        ],
        new Map(),
        {
          runs: {},
          sources: {
            "plugins.a.s": restamp(undefined, ok({}), at),
            "plugins.b.s": PENDING,
            "plugins.c.s": restamp(undefined, ABSENT, at),
            "plugins.d.s": PENDING,
            // Its config stopped declaring it: no longer counted.
            "plugins.gone.s": restamp(undefined, ok({}), at),
          },
        },
      ),
    ).toEqual({
      // plugins.e.s is declared and not yet in the world state: not read yet.
      sources: "5",
      sourcesPending: "plugins.b.s,plugins.d.s,plugins.e.s",
      sourcesFailed: "-",
    });
    // A shell source whose key has not answered names no run, and is counted
    // and pending all the same.
    expect(
      sourcesFactOf([], new Map([["probe", PENDING]]), {
        runs: {},
        sources: {},
      }),
    ).toEqual({
      sources: "1",
      sourcesPending: "probe",
      sourcesFailed: "-",
    });
    // One whose key failed before answering will not answer: it says so.
    expect(
      sourcesFactOf([], new Map([["probe", failed("cache key: x", "read")]]), {
        runs: {},
        sources: {},
      }),
    ).toEqual({ sources: "1", sourcesPending: "-", sourcesFailed: "probe" });
    // A plugin source or a run whose reading failed, a run whose declaration
    // threw among them, is named by its variable, which the host's line, keyed
    // by digest, cannot name.
    const run = ok({ digest: "d1" } as Run);
    expect(
      sourcesFactOf(["plugins.a.s"], new Map([["probe", run]]), {
        runs: {
          d1: {
            reading: restamp(
              undefined,
              failed("run d1: Error: boom", "read"),
              at,
            ),
            fault: null,
          },
        },
        sources: {
          "plugins.a.s": restamp(undefined, failed("bad", "read"), at),
        },
      }),
    ).toEqual({
      sources: "2",
      sourcesPending: "-",
      sourcesFailed: "plugins.a.s,probe",
    });
  });
});

// [LAW:behavior-not-structure] The world state a session's view draws
// (src/facts/world-state.ts), read from the view's source as the renderer
// does: total, restamped in the turn an owner's reading moves, and one daemon warning
// for every session.
describe("a session's world state", () => {
  const BUILTINS = [
    "activity",
    "autocompact",
    "cache",
    "context",
    "git",
    "hostName",
    "hostUser",
    "metrics",
    "pr",
    "session",
    "speed",
    "tmux",
    "today",
  ];
  test("is total as the view opens; a declared source no segment reads is pending until its first read lands, not missing", () => {
    const r = rig();
    const view = viewOf(r, config(["mine"]));
    const doc = view.source.facts();
    expect(Object.keys(doc.builtins).sort()).toEqual(BUILTINS);
    expect(doc.sources).toEqual({ [STATUS]: PENDING });
    expect(doc.session).toBe("s1");
  });

  test("a read source carries its reading, and the program's write moves it", async () => {
    const r = rig();
    const view = viewOf(r, config(["mine", "plugins.p.gated"]));
    await answered(view);
    await whenObserved(
      () => view.source.facts().sources[STATUS]?.kind === "absent",
      "the source's first answer in the document",
    );
    await writeAndShow(
      r,
      storageOf(),
      "s1",
      { home: "/h/one" },
      () => view.source.facts().sources[STATUS]?.kind === "ok",
      "the program's write in the document",
    );
    expect(view.source.facts().sources[STATUS]).toMatchObject({
      kind: "ok",
      value: { home: "/h/one" },
    });
  });

  test("a daemon warning reaches every open view's document and restamps nothing else", () => {
    const r = rig();
    const file = config(["mine"]);
    const a = viewOf(r, file, "s-a");
    const b = viewOf(r, file, "s-b");
    const before = [a.source.facts(), b.source.facts()];
    expect(before.map((d) => d.daemon.fileEvents)).toEqual([[], []]);

    runInAction(() => r.warnings.set(FILE_EVENTS_STALLED));

    const after = [a.source.facts(), b.source.facts()];
    for (const [i, doc] of after.entries()) {
      expect(doc.daemon.fileEvents).toBe(FILE_EVENTS_STALLED);
      for (const key of BUILTINS) {
        expect(doc.builtins[key as keyof typeof doc.builtins]).toBe(
          before[i]!.builtins[key as keyof typeof doc.builtins],
        );
      }
    }
  });

  test("an unchanged daemon warning leaves the document, and what watches it, alone", () => {
    const r = rig();
    const view = viewOf(r, config(["mine"]));
    runInAction(() => r.warnings.set(FILE_EVENTS_STALLED));
    const held = view.source.facts();
    let woken = 0;
    const stop = reaction(
      () => view.source.facts(),
      () => woken++,
    );
    runInAction(() => r.warnings.set(FILE_EVENTS_STALLED));
    stop();
    expect(view.source.facts()).toBe(held);
    expect(woken).toBe(0);
  });

  test("stops with the session: once its collector closed, its document hears no more", () => {
    const r = rig();
    const view = viewOf(r, config(["mine"]));
    runInAction(() => r.warnings.set(FILE_EVENTS_STALLED));
    expect(view.source.facts().daemon.fileEvents).toBe(FILE_EVENTS_STALLED);
    const held = view.source.facts();

    r.collector.close();
    runInAction(() => r.warnings.set([]));
    expect(view.source.facts()).toBe(held);
  });
});

describe("a storage folder's watch", () => {
  test("N sessions' views opening and closing on one plugin folder open exactly one watch", async () => {
    const r = rig();
    const file = config(["plugins.p.gated"]);
    viewOf(r, file, "s0");
    const opened = r.counters.watchersOpened;
    for (let i = 1; i <= 5; i++) {
      const reference = r.reference(file, `s${i}`);
      await answered(reference.view);
      reference[Symbol.dispose]();
    }
    // Two sweeps retire every session no request named since the first.
    r.collector.sweep();
    r.collector.sweep();
    expect(r.counters.watchersOpened).toBe(opened);
    expect(r.providers.managedStorage.stats().folders).toBe(1);
  });

  test("every session retiring, then a new one's request, opens and closes no watch: the build holds it", async () => {
    const r = rig();
    const file = config(["plugins.p.gated"]);
    const first = r.reference(file, "s0");
    await answered(first.view);
    first[Symbol.dispose]();
    const opened = r.counters.watchersOpened;
    const closed = r.counters.watchersClosed;
    r.collector.sweep();
    r.collector.sweep();
    const next = r.reference(file, "s1");
    await answered(next.view);
    next[Symbol.dispose]();
    expect(r.counters.watchersOpened).toBe(opened);
    expect(r.counters.watchersClosed).toBe(closed);
    expect(r.providers.managedStorage.stats().folders).toBe(1);
  });

  test("a replaced state's managed folder stays declared until its in-flight draw returns", async () => {
    const r = rig();
    const file = config(["plugins.p.gated"]);
    const origin = r.configs.at(dir, dir, file);
    const entry = r.cache.getOrCreate(origin);
    const folder = storageOf();
    const closed = () =>
      r.lines.filter((line) =>
        line.includes(`dir watch closed path=${valueOf(folder)} `),
      ).length;
    expect(r.cache.managedFolders()).toEqual([folder]);
    expect(fs.statSync(folder).isDirectory()).toBe(true);
    {
      using draw = r.cache.reference(origin);
      const edited = `{ segments: { mine: { template: "replaced" } }, root: { h: ["mine"] } }`;
      await r.reloads.after(entry, () => fs.writeFileSync(file, edited));
      expect(entry.state).not.toBe(draw.state);
      expect(r.cache.managedFolders()).toEqual([folder]);
      expect(closed()).toBe(0);
    }
    expect(r.cache.managedFolders()).toEqual([]);
    expect(closed()).toBe(1);
    expect(r.providers.managedStorage.stats().folders).toBe(0);
  });

  test("a refused watch's fault clears at the config's reload", async () => {
    const file = config(["plugins.p.gated"]);
    const storage = storageOf();
    fs.mkdirSync(storage, { recursive: true });
    const r = rig();
    r.directories.refused.add(storage);
    const view = viewOf(r, file);
    await answered(view);
    expect(r.providers.managedStorage.stats().faults.refused).toBe(1);
    r.directories.refused.clear();
    fs.appendFileSync(file, "\n// a comment keeps the state\n");
    r.configs.again();
    await writeAndShow(
      r,
      storage,
      "s1",
      { home: "/recovered" },
      () => draw(view).text.includes("home=/recovered"),
      "the write after the reload",
    );
  });

  test("a config observation retries only the managed folders it observed", () => {
    const roots = [path.join(dir, "left", "p"), path.join(dir, "right", "p")];
    const folders = roots.map((root) => path.join(root, "session"));
    const r = rig();
    for (const folder of folders) r.directories.refused.add(folder);
    const origins = roots.map((root, i) => {
      const definition = plugin("", root);
      const file = write(
        `selected-${i}.json5`,
        JSON.stringify({
          plugins: [definition],
          segments: { mine: { template: "mine" } },
          root: { h: ["mine"] },
        }),
      );
      return r.configs.at(dir, dir, file);
    });
    for (const origin of origins) r.cache.getOrCreate(origin);
    expect(r.cache.managedFolders()).toEqual(folders);
    expect(r.providers.managedStorage.stats().faults.refused).toBe(2);

    r.directories.refused.clear();
    const beforeRetry = r.directories.opened.length;
    fs.appendFileSync(
      path.join(dir, "selected-0.json5"),
      "\n// physical edit\n",
    );
    r.configs.again();
    expect(
      r.directories.opened.slice(beforeRetry).map((watch) => watch.path),
    ).toEqual([folders[0]]);
  });

  test("a reload keeps it open", async () => {
    const r = rig();
    const file = config(["plugins.p.gated"]);
    const view = viewOf(r, file);
    await answered(view);
    const entry = r.cache.getOrCreate(r.configs.at(dir, dir, file));
    const opened = r.counters.watchersOpened;
    const closed = r.counters.watchersClosed;
    // An edit that changes what the config loads, so the reload builds a
    // state: a reload of unchanged inputs keeps the one served.
    const edited = fs
      .readFileSync(file, "utf8")
      .replace(`template: "mine"`, `template: "mine, edited"`);
    expect(edited).toContain("mine, edited");
    const before = entry.state;
    await r.reloads.after(entry, () => fs.writeFileSync(file, edited));
    expect(entry.state).not.toBe(before);
    expect(r.counters.watchersOpened).toBe(opened);
    expect(r.counters.watchersClosed).toBe(closed);
    expect(r.providers.managedStorage.stats().folders).toBe(1);
  });

  // The owner of a folder a load still holds opens its next generation the
  // moment it finds the folder gone, so no config reload is what recovers it.
  test("removing the session folder, and nothing else, has its owner make it again at the next period with no reload, and the next write shows", async () => {
    const r = rig();
    const file = config(["plugins.p.gated"]);
    const reference = r.reference(file);
    await answered(reference.view);
    reference[Symbol.dispose]();
    const entry = r.cache.getOrCreate(r.configs.at(dir, dir, file));
    const state = entry.state;
    const storage = storageOf();
    const lost = r.providers.managedStorage.stats().lost;
    fs.rmSync(storage, { recursive: true });
    r.directories.change(storage, path.basename(storage));
    r.reloads.clock.sweep();
    await eventually(
      () => r.providers.managedStorage.stats().lost > lost,
      "the loss of the removed folder",
    );
    expect(fs.existsSync(storage)).toBe(false);
    r.fileEvents.notify({ kind: "period" });
    expect(fs.statSync(storage).isDirectory()).toBe(true);
    expect(entry.state).toBe(state);
    const view = viewOf(r, file);
    await answered(view);
    await writeAndShow(
      r,
      storage,
      "s1",
      { home: "/after" },
      () => draw(view).text.includes("home=/after"),
      "the write after the removal",
    );
  });

  // An attribute change reaches a watch as the same "change" event on every
  // platform, xattr included, so these two stand for all of them.
  test("a chmod and a utimes on the folder leave its source reading normally and open no watch", async () => {
    const r = rig();
    const file = config(["plugins.p.gated"]);
    const view = viewOf(r, file);
    await answered(view);
    const storage = storageOf();
    await writeAndShow(
      r,
      storage,
      "s1",
      { home: "/first" },
      () => draw(view).text.includes("home=/first"),
      "the first write",
    );
    const opened = r.counters.watchersOpened;
    const key = r.cache
      .getOrCreate(r.configs.at(dir, dir, file))
      .state.sources.get(STATUS);
    fs.chmodSync(storage, 0o700);
    fs.utimesSync(storage, new Date(), new Date());
    // Whatever the folder's watch and its plugin folder's made of them has
    // run once the next write lands.
    await writeAndShow(
      r,
      storage,
      "s1",
      { home: "/second" },
      () => draw(view).text.includes("home=/second"),
      "the write after the touches",
    );
    expect(r.counters.watchersOpened).toBe(opened);
    expect(
      r.cache
        .getOrCreate(r.configs.at(dir, dir, file))
        .state.sources.get(STATUS),
    ).toEqual(key);
    expect(r.providers.managedStorage.stats().lost).toBe(0);
    expect(draw(view).errors).toEqual([]);
  });
});

describe("an installed plugin's storage", () => {
  beforeEach(() => {
    host = hostOf({ ...HOST.env, XDG_DATA_HOME: path.join(dir, "data") });
    world = worldOf(host);
  });
  const root = (): string => path.join(dir, "data", "cc-candybar", "plugins");
  const placing = (): string =>
    write(
      "config.json5",
      `{ segments: { mine: { template: "mine" } }, root: { h: ["mine", "plugins.p.gated"] } }`,
    );

  test("uninstalling it closes its watch once its states are reclaimed, and does not recreate its folder", async () => {
    const r = rig();
    plugin("", path.join(root(), "p"));
    // Placing none of its segments: a config that placed one would fail to
    // load without it, and keep the state that holds the folder.
    const file = write(
      "config.json5",
      `{ segments: { mine: { template: "mine" } }, root: { h: ["mine"] } }`,
    );
    const reference = r.reference(file);
    reference[Symbol.dispose]();
    // The state holds the folder its config declares, read by a view or not.
    expect(r.providers.managedStorage.stats().folders).toBe(1);
    const entry = r.cache.getOrCreate(r.configs.at(dir, dir, file));
    const folder = path.join(root(), "p");
    await r.reloads.after(entry, () => {
      fs.rmSync(folder, { recursive: true, maxRetries: 3 });
      r.directories.change(fs.realpathSync(root()), "p");
    });
    expect(
      Object.keys(entry.state.config.variables).filter((n) =>
        n.startsWith("plugins.p."),
      ),
    ).toEqual([]);
    expect(r.providers.managedStorage.stats().folders).toBe(0);
    expect(fs.existsSync(folder)).toBe(false);
  });

  test("replacing a linked plugin folder by install, then writing the new folder's session file, shows the write", async () => {
    const r = rig();
    const dev = path.join(dir, "dev", "p");
    plugin("", dev);
    fs.mkdirSync(root(), { recursive: true });
    fs.symlinkSync(dev, path.join(root(), "p"));
    const file = placing();
    const view0 = viewOf(r, file);
    await answered(view0);
    await writeAndShow(
      r,
      path.join(dev, "session"),
      "s1",
      { home: "/linked" },
      () => draw(view0).text.includes("home=/linked"),
      "the linked folder's write",
    );
    // The repo the install copies from.
    const repo = path.join(dir, "repo");
    fs.mkdirSync(path.join(repo, REPO_PLUGIN_DIR, "p"), { recursive: true });
    fs.copyFileSync(
      path.join(dev, "plugin.json5"),
      path.join(repo, REPO_PLUGIN_DIR, "p", "plugin.json5"),
    );
    const entry = r.cache.getOrCreate(r.configs.at(dir, dir, file));
    const installed = path.join(fs.realpathSync(root()), "p", "session");
    expect(installFromRepo(repo, root(), "repo", host.home)).toEqual([
      { path: path.join(root(), "p", "plugin.json5"), placed: "replaced" },
    ]);
    r.directories.change(fs.realpathSync(root()), "p");
    r.reloads.clock.sweep();
    expect(entry.state.sources.get(STATUS)).toBe(installed);
    const view = viewOf(r, file);
    await answered(view);
    await writeAndShow(
      r,
      installed,
      "s1",
      { home: "/installed" },
      () => draw(view).text.includes("home=/installed"),
      "the installed folder's write",
    );
  });
});

// A repo's plugin and an installed one of its name each read their own
// sources, at their own scope: `.repo.lit.<source>` beside `.plugins.lit.<source>`.
test("sources nest by scope, each plugin's at its own namespace", () => {
  const payload = projectSources(
    ["plugins.lit.status", "repo.lit.status"],
    (name) => ({
      kind: "ok" as const,
      value: name,
    }),
  );
  expect(payload).toEqual({
    plugins: { lit: { status: { kind: "ok", value: "plugins.lit.status" } } },
    repo: { lit: { status: { kind: "ok", value: "repo.lit.status" } } },
  });
  expect(projectSources([], () => ({ kind: "ok" as const, value: 0 }))).toEqual(
    { plugins: {}, repo: {} },
  );
});
