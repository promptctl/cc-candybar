import { noTmuxReads } from "../helpers/tmux-reads";
import { span, type Span } from "../../src/proc/launcher";
import { QUIET_OBSERVERS } from "../helpers/quiet-observers";
import { byteCountOf } from "../../src/daemon/foundations/memory-limit";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { manualDirectoryWatches, noCounters } from "../../scripts/lib/draw-fixtures/directory-watches";
// [LAW:behavior-not-structure] The `run` action through what a user and an
// operator see: the load errors a declaration earns, the link a draw makes,
// what a click does with a link (runs the program, or refuses it into the
// session's bar), what the program sees, the bar while it runs and after, and
// the run owner's events and counts. Every view is the daemon's own: a render
// cache over the payload providers, read by the host's collector, drawn from
// `sessionSource`.

import { holdClickError } from "../../src/daemon/foundations/click-error";
import { isEnvironmentOutput } from "../../src/daemon/environment-output";
import { linkUrls } from "../helpers/frame";
import { MAX_CAPTURED_BYTES } from "../../src/proc/launch";
import { HOST } from "../../scripts/lib/host";
import { WORLD, fixtureLauncher, locs, processLauncher } from "../helpers/host";
import { INHERIT_FROM_OWNER, type Launcher } from "../../src/proc/launcher.js";
import { RefreshLedger } from "../../src/utils/refresh-ledger";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPayloadProviders } from "../../src/daemon/payload-providers";
import { settledPrices } from "../helpers/prices";
import { FileEventDelivery } from "../../src/daemon/cache/file-events";
import { WatcherRegistry } from "../../src/daemon/cache/watchers";
import { RenderCache, type SessionView } from "../../src/renderer/render-cache";
import { renderOptionsOf } from "../../src/renderer/render-payload";
import { collected } from "../helpers/collected";
import {
  sessionSource,
  type SessionSource,
} from "../../src/renderer/session-source";
import { SessionState } from "../../src/renderer/session-state";
import { EMPTY_HISTORY_DEPTH } from "../../src/renderer/settings-history";
import { drawDsl } from "../../src/dsl/render";
import { segmentErrorsOf } from "../../scripts/lib/draw-fixtures/draw-payload";
import { LOADING_GLYPH } from "../../src/config/glyph-library";
import { UNFOLLOWED_FEEDS, type Drawing } from "../../src/config/lanes";
import { renderConfig, type ConfigDraw } from "../helpers/config-fixture";
import { parseDslConfig } from "../../src/config/dsl-loader";
import { ConfigError } from "../../src/config/loader/diagnostics";
import { instantOf } from "../../src/utils/instant";
import { Runs, type RunAct } from "../../src/daemon/runs";
import type { EffectId } from "../../src/renderer-interface/interface";
import {
  NOT_HEARD,
  sessionEnvironment,
  type SessionFacts,
} from "../../src/daemon/foundations/session-env";
import { TEST_ENV, TEST_ENVIRONMENT } from "../helpers/session-environment";
import { CLAUDE_CODE_AGENT } from "../../src/agents/claude-code";
import { ANTIGRAVITY_AGENT_DEF } from "../../src/agents/antigravity";
import type { AgentDefinition } from "../../src/agents/types";
import { lastClickError } from "../../src/daemon/foundations/click-error";
import { linkSigner, linkSignerOver } from "../../src/click/link-signer";
import { linkKeyFromFile } from "../../src/daemon/link-key";
import { runDeclaration, type RunAction } from "../../src/config/action";
import { effectsUrl, VERB_RUN, type EvaluatedRun } from "../../src/click/wire";
import type { VerbContext } from "../../src/renderer/verbs";
import {
  sessionIdOf,
  type SessionId,
} from "../../src/daemon/foundations/session-id";
import {
  clickActing,
  clickUrl,
  effectsOf,
  testVerbContext,
  verbContextWith,
  recordRender,
} from "../helpers/click";
import { TEST_LINK_KEY, TEST_SIGNER } from "../helpers/link-signer";
import { heardRequest } from "../helpers/click";
import { takenRequestOf } from "../../src/renderer/world-states";
import { whenObserved } from "../helpers/observed-value";
import { eventually, testAnswer } from "../helpers/test-end";
import { throughout } from "../../scripts/lib/until";
import { textOf } from "../../src/render/frame";
import { publishingFrames } from "../../src/daemon/foundations/frame-publication";
import { stateDir } from "../../src/daemon/paths";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { PENDING } from "../../src/utils/outcome";
import { SourceRuns } from "../../src/daemon/source-runs";
import {
  DiscoveringCache,
  followManagedStorage,
  loadDiscovered,
  originOf,
} from "../helpers/config-host";
import { inProcessParser } from "../../src/utils/transcript-parser";
import { inForceInputs } from "../../src/config/effective-globals";
import { drawnSelection } from "../../scripts/lib/draw-fixtures/selection";

const S2 = sessionIdOf("s2");
const S9 = sessionIdOf("s9");

const SOURCE = `{ scope: "session", refresh: { watch: true }, read: { file: { json: true } } }`;
const STATUS = "plugins.p.status";
// The second plugin's source, which only a run's environment reads.
const DOC = "plugins.q.doc";
const SID = sessionIdOf("s1");

let dir: string;
let cleanups: Array<() => void>;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccb-run-")));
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

// The fixture program, in the plugin's folder: it writes the session's file
// whole, by rename, with what it saw — its directory and the session variables
// of its environment — and exits `EXIT`, saying `SAY` on stderr.
const PROGRAM = `#!/bin/sh
sid="$CLAUDE_CODE_SESSION_ID"
mkdir -p session
printf '{"home":"%s","cwd":"%s","sid":"%s","project":"%s","config":"%s","tmux":"%s","pane":"%s"}' \\
  "$HOME_VALUE" "$(pwd -P)" "$sid" "$CLAUDE_PROJECT_DIR" "\${CLAUDE_CONFIG_DIR-unset}" "\${TMUX-unset}" "\${TMUX_PANE-unset}" \\
  > "session/.$sid.tmp"
mv "session/.$sid.tmp" "session/$sid.json"
[ -n "$SAY" ] && echo "  $SAY  " >&2
exit "\${EXIT:-0}"
`;

// The fixture plugins. `p`: a session source, a segment drawing it, one
// binding `go` by its spelled name and one binding `go2` by a computed name.
// `q`: a second source, which no segment template reads — only the runs'
// environments do. (A plugin's sources share its session file, so the second
// source is another plugin's.)
function plugin(actions?: string): string {
  write("p/write.sh", PROGRAM);
  fs.chmodSync(path.join(dir, "p/write.sh"), 0o755);
  write(
    "q/plugin.json5",
    `{ sources: { doc: ${SOURCE} }, segments: { unplaced: { template: "q" } } }`,
  );
  return write(
    "p/plugin.json5",
    `{
      sources: { status: ${SOURCE} },
      segments: {
        shown: { when: '{{ hasKey .plugins.p "status" }}', template: 'home={{ .plugins.p.status.home }}' },
        go: { template: '{{ action "plugins.p.go" "[go]" }}' },
        computed: { template: '{{ $n := "plugins.p.go2" }}{{ action $n "[go2]" }}' },
      },
      actions: ${
        actions ??
        `{
        go: { run: ["./write.sh", "{{ .session.id }}"], env: { HOME_VALUE: "{{ .plugins.q.doc.home }}" }, refreshes: ["status"] },
        go2: { run: ["./write.sh"], env: { HOME_VALUE: "{{ .plugins.q.doc.home2 }}" }, refreshes: ["status"] },
      }`
      },
    }`,
  );
}

function config(placed: readonly string[], more = ""): string {
  plugin();
  return write(
    "config.json5",
    `{ plugins: ["./p/plugin.json5", "./q/plugin.json5"], segments: { mine: { template: "mine" } }, root: { h: ${JSON.stringify(placed)} } ${more} }`,
  );
}

const storage = (plugin = "p"): string => path.join(dir, plugin, "session");

function programWrites(sid: string, doc: unknown): void {
  fs.mkdirSync(storage(), { recursive: true });
  const tmp = path.join(storage(), `.${sid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(doc));
  fs.renameSync(tmp, path.join(storage(), `${sid}.json`));
}

interface Rig {
  readonly directoryEvents: ReturnType<typeof manualDirectoryWatches>;
  readonly cache: RenderCache<SessionSource>;
  readonly providers: ReturnType<typeof createPayloadProviders>;
  readonly sessionState: SessionState;
  readonly runs: Runs;
  readonly lines: string[];
  // A request's turn, as the main renderer takes one (test/helpers/collected.ts).
  reference(
    configFile: string,
    sid: string,
  ): ReturnType<RenderCache<SessionSource>["referenceSession"]>;
}

// A fake of the launch port: the program runs from the call until the test says
// it exited, so "still running" is a state the test holds, with no process
// behind it and no sleep standing in for it. A close aborts it, as it would a
// child.
function heldLaunch() {
  let exit!: () => void;
  const launch: Launcher["launch"] = (opts) =>
    new Promise((resolve) => {
      exit = () => resolve({ ok: true, stdout: "", stderr: "", exitCode: 0 });
      opts.signal?.addEventListener("abort", () =>
        resolve({
          ok: false,
          reason: "aborted",
          stdout: "",
          stderr: "",
          exitCode: null,
          signal: null,
        }),
      );
    });
  return { launch, exit: () => exit() };
}

// The daemon's own composition (src/daemon/daemon.ts): the render cache, the
// storage owner, and the run owner over the same storage and session state.
function rig(launch: Launcher["launch"] = processLauncher.launch): Rig {
  const lines: string[] = [];
  const log = (level: string, message: string): void => {
    lines.push(`${level} ${message}`);
  };
  const directoryEvents = manualDirectoryWatches();
  const watchers = new WatcherRegistry({
    counters: noCounters(),
    watchDirectory: directoryEvents.open,
    clock: systemTimekeeper,
    logger: log,
  });
  const ledger = new RefreshLedger(log);
  const providers = createPayloadProviders({ tmux: noTmuxReads,
    parser: inProcessParser(),
    timeZone: SAMPLE_REGION.timeZone,
    prices: settledPrices,
    clock: systemTimekeeper,
    launcher: processLauncher,
    host: HOST,
    watchers,
    fileEvents: new FileEventDelivery({
      clock: systemTimekeeper,
      watchers,
      logger: log,
    }),
    logger: log,
    ledger,
    sourceRuns: new SourceRuns({
      ledger,
      watchers,
      launcher: processLauncher,
      clock: systemTimekeeper,
    }),
  });
  const sessionState = new SessionState();
  const served = collected({ owners: providers, log }, cleanups);
  const cache = new DiscoveringCache<SessionSource>(
    {
      region: SAMPLE_REGION,
      editRevision: () => null,
      clock: systemTimekeeper,
      stateDir: stateDir(HOST),
      locations: locs(),
      sessionState,
      watchers,
      reloaded: (folders) => providers.managedStorage.recheck(folders),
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
    { observers: QUIET_OBSERVERS, budgetBytes: byteCountOf(1024 * 1024 * 1024) },
  );
  served.serve(cache);
  const stopFollowing = followManagedStorage(cache, providers.managedStorage);
  const runs = new Runs({
    clock: systemTimekeeper,
    supersede: (key, sid) => providers.managedStorage.supersede(key, sid),
    // The session's environment as the checkpoint makes it of what its client
    // reported: a shell's search path, under the session's own facts.
    environmentOf: () => ({
      kind: "ok",
      value: sessionEnvironment(
        TEST_ENV,
        {
          sessionId: SID,
          conversation: "started",
          projectDir: dir,
          dataDir: "/u/.claude-x",
        },
        CLAUDE_CODE_AGENT.sessionVariables,
      ),
    }),
    launch,
  });
  cleanups.push(() => {
    runs.close();
    cache.close();
    stopFollowing();
    for (const [, close] of providers.closes) close();
    watchers.closeAll();
  });
  return {
    directoryEvents,
    cache,
    providers,
    sessionState,
    runs,
    lines,
    reference: (configFile, sid) => {
      const facts = takenRequestOf(
        heardRequest(sid, dir, {
          env: { ...TEST_ENV, CLAUDE_CONFIG_DIR: path.join(dir, "claude") },
        }),
      );
      return served.config(facts, () =>
        cache.referenceSession(originOf(dir, dir, configFile), facts),
      );
    },
  };
}

function draw(view: SessionView<SessionSource>): {
  readonly text: string;
  readonly links: readonly string[];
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
  return {
    text: textOf(frame),
    links: linkUrls(publishingFrames(TEST_SIGNER)(frame)),
    errors,
  };
}

function viewOf(
  r: Rig,
  configFile: string,
  sid = SID,
): SessionView<SessionSource> {
  const reference = r.reference(configFile, sid);
  cleanups.push(() => reference[Symbol.dispose]());
  return reference.view;
}

async function answered(
  view: SessionView<SessionSource>,
  name: string,
): Promise<void> {
  await whenObserved(
    () => view.source.facts().sources[name]?.kind !== "pending",
    `${name}'s first read`,
  );
}

async function writeUntilRead(
  rig: Rig,
  view: SessionView<SessionSource>,
  name: string,
  sid: string,
  doc: Record<string, string>,
): Promise<void> {
  const folder = storage(name.split(".")[1]);
  const read = (): boolean => {
    const r = view.source.facts().sources[name];
    return r?.kind === "ok" && JSON.stringify(r.value) === JSON.stringify(doc);
  };
  fs.mkdirSync(folder, { recursive: true });
  const tmp = path.join(folder, `.${sid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(doc));
  fs.renameSync(tmp, path.join(folder, `${sid}.json`));
  rig.directoryEvents.change(folder, `${sid}.json`);
  await eventually(read, `${name}'s write being read`);
}

// The run link a draw made: its URL and what it carries.
function runLink(links: readonly string[], action: string) {
  const found = links
    .map((url) => ({ url, effects: effectsOf(url) }))
    .find(({ effects }) =>
      effects.some((e) => e.verb === VERB_RUN && e.args[1] === action),
    );
  if (found === undefined)
    throw new Error(`no run link for ${action} in ${JSON.stringify(links)}`);
  const [sid, name, evaluated, mac] = found.effects.find(
    (e) => e.verb === VERB_RUN,
  )!.args as [string, string, string, string];
  return {
    url: found.url,
    sid,
    name,
    evaluated,
    mac,
    drawn: JSON.parse(evaluated) as EvaluatedRun,
  };
}

// What a click on a session's link is handed: the session's recorded render
// and client facts, the config and sources its render state holds, and the
// run owner.
// The declaration a view's config holds for a run, as its link signs it.
const declarationOf = (
  view: SessionView<SessionSource>,
  name: string,
): string => runDeclaration(view.state.config.actions[name] as RunAction);

function clickContext(
  r: Rig,
  view: SessionView<SessionSource>,
  over: Partial<VerbContext> = {},
): VerbContext {
  recordRender(r.sessionState, SID, dir, {
    claudeConfigDir: "/u/.claude-x",
  });
  return verbContextWith(
    testVerbContext(r.sessionState, undefined, view.state.config),
    {
      sourcesFor: () => view.state.sources,
      ...over,
    },
  );
}

// The session's variables as whichever shell spawned the daemon set them.
function daemonSessionEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    CLAUDE_CODE_SESSION_ID: "daemon-sid",
    CLAUDE_PROJECT_DIR: "/daemon/project",
    CLAUDE_CONFIG_DIR: "/daemon/.claude",
    TMUX: "/tmp/daemon-tmux,1,0",
    TMUX_PANE: "%99",
  };
}

describe("a run's declaration", () => {
  function fatal(o: ConfigDraw): string {
    if (o.kind !== "fatal")
      throw new Error(`expected fatal, got ${JSON.stringify(o)}`);
    return [o.message, ...o.warnings].join("\n");
  }

  test("a plugin's run loads: its refreshes under its namespace, its folder the directory it runs in", () => {
    const r = rig();
    const loaded = loadDiscovered(dir, dir, config(["mine"]), {
      region: SAMPLE_REGION,
      clock: systemTimekeeper,
      stateDir: stateDir(HOST),
      locations: locs(),
      sessionState: r.sessionState,
    });
    try {
      expect(loaded.error).toBeNull();
      expect(loaded.state!.config.actions["plugins.p.go"]).toEqual({
        run: ["./write.sh", "{{ .session.id }}"],
        env: { HOME_VALUE: "{{ .plugins.q.doc.home }}" },
        refreshes: [STATUS],
        cwd: path.join(dir, "p"),
      });
    } finally {
      loaded.state?.registry.dispose();
    }
  });

  test("a user config's run names a source by its full name and runs in the config file's directory", () => {
    const r = rig();
    plugin();
    const file = write(
      "conf/config.json5",
      `{ plugins: ["../p/plugin.json5"], actions: { mine: { run: ["true"], refreshes: ["${STATUS}"] } }, segments: { mine: { template: '{{ action "mine" "m" }}' } }, root: { h: ["mine"] } }`,
    );
    const loaded = loadDiscovered(dir, dir, file, {
      region: SAMPLE_REGION,
      clock: systemTimekeeper,
      stateDir: stateDir(HOST),
      locations: locs(),
      sessionState: r.sessionState,
    });
    try {
      expect(loaded.error).toBeNull();
      expect(loaded.state!.config.actions["mine"]).toEqual({
        run: ["true"],
        env: {},
        refreshes: [STATUS],
        cwd: path.join(dir, "conf"),
      });
    } finally {
      loaded.state?.registry.dispose();
    }
  });

  test.each([
    [
      "an undeclared name",
      `["nope"]`,
      `refreshes "plugins.p.nope", which is not declared`,
    ],
    [
      "a variable that is not a source",
      `["v"]`,
      `refreshes "plugins.p.v", which is a literal variable`,
    ],
  ])(
    "refreshing %s drops the plugin, naming it",
    async (_what, refreshes, said) => {
      plugin(
        `{ go: { run: ["./write.sh"], refreshes: ${refreshes} } }, variables: { v: { kind: "literal", value: 1 } }`,
      );
      const file = write(
        "config.json5",
        `{ plugins: ["./p/plugin.json5"], segments: { mine: { template: "mine" } }, root: { h: ["mine"] } }`,
      );
      const message = fatal(await renderConfig(WORLD, file, dir));
      expect(message).toContain(
        `plugin ${path.join(dir, "p/plugin.json5")} was not loaded`,
      );
      expect(message).toContain(said);
      expect(message).toContain("a run refreshes only a declared source");
    },
  );

  test("a user config refreshing a name that is no source is its load error", async () => {
    const file = write(
      "config.json5",
      `{ actions: { mine: { run: ["true"], refreshes: ["status"] } }, segments: { mine: { template: '{{ action "mine" "m" }}' } }, root: { h: ["mine"] } }`,
    );
    const message = fatal(await renderConfig(WORLD, file, dir));
    expect(message).toContain(
      `actions.mine refreshes "status", which is not declared`,
    );
  });

  test.each([
    [
      "an item that is not a template",
      `{ run: ["./write.sh", 3] }`,
      "actions.mine.run",
      "each a template string",
    ],
    [
      "no program",
      `{ run: [] }`,
      "actions.mine.run",
      "the program first and not empty",
    ],
    [
      "an env value that is not a template",
      `{ run: ["x"], env: { A: 1 } }`,
      "actions.mine.env",
      "to template strings",
    ],
    [
      "an env name no shell spells",
      `{ run: ["x"], env: { "A-B": "1" } }`,
      "actions.mine.env",
      "variable names",
    ],
    [
      "a key a run has no such thing as",
      `{ run: ["x"], cwd: "/" }`,
      "actions.mine.cwd",
      "Expected only: run, env, refreshes",
    ],
  ])(
    "%s is a load error naming the field",
    async (_what, decl, field, said) => {
      const file = write(
        "config.json5",
        `{ actions: { mine: ${decl} }, segments: { mine: { template: '{{ action "mine" "m" }}' } }, root: { h: ["mine"] } }`,
      );
      const message = fatal(await renderConfig(WORLD, file, dir));
      expect(message).toContain(field);
      expect(message).toContain(said);
    },
  );

  // The bundled default declares no run: a text no file holds has no
  // directory for one to run in, so a run there is refused, naming the text.
  test("a run in a text no file holds is refused: it has no directory to run in", () => {
    let thrown: unknown;
    try {
      parseDslConfig("<text>", `{ actions: { mine: { run: ["true"] } } }`);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(ConfigError);
    expect(String((thrown as Error).message)).toContain(
      "a run action runs in the directory of the file that declares it, and <text> is no file",
    );
  });
});

describe("a run link", () => {
  // [LAW:single-enforcer] One fold: what the draw evaluates is what the view
  // declared, so a source only a run's environment reads is held and drawn.
  test("the draw evaluates the run into a signed link; a source only its env reads is held and its value carried", async () => {
    const r = rig();
    const view = viewOf(r, config(["plugins.p.shown", "plugins.p.go"]));
    await answered(view, DOC);
    // q's source: no segment placed or unplaced reads it, only `go`'s env.
    expect(Object.keys(view.source.facts().sources)).toEqual(
      expect.arrayContaining([STATUS, DOC]),
    );
    await writeUntilRead(r, view, DOC, SID, { home: "/h/other" });
    const { links, errors } = draw(view);
    expect(errors).toEqual([]);
    const link = runLink(links, "plugins.p.go");
    expect(link.sid).toBe(SID);
    expect(link.drawn).toEqual({
      run: ["./write.sh", SID],
      env: { HOME_VALUE: "/h/other" },
    });
    const declaration = declarationOf(view, link.name);
    expect(
      TEST_SIGNER.verify(
        {
          sessionId: link.sid,
          action: link.name,
          declaration,
          evaluated: link.evaluated,
        },
        link.mac,
      ),
    ).toBe(true);
  });

  test("a run bound by a computed name draws with the value of a source only its env reads", async () => {
    const r = rig();
    const view = viewOf(r, config(["plugins.p.computed"]));
    await answered(view, DOC);
    await writeUntilRead(r, view, DOC, SID, { home2: "/h/third" });
    const { links, errors } = draw(view);
    expect(errors).toEqual([]);
    expect(runLink(links, "plugins.p.go2").drawn.env).toEqual({
      HOME_VALUE: "/h/third",
    });
  });
});

describe("a click on a run link", () => {
  async function drawnLink(r: Rig) {
    const view = viewOf(r, config(["plugins.p.shown", "plugins.p.go"]));
    await answered(view, DOC);
    await writeUntilRead(r, view, DOC, SID, { home: "/h/new" });
    return { view, link: runLink(draw(view).links, "plugins.p.go") };
  }

  // A link with one of its fields changed after it was signed.
  const relink = (l: {
    sid: string;
    name: string;
    evaluated: string;
    mac: string;
  }) =>
    effectsUrl([{ verb: VERB_RUN, args: [l.sid, l.name, l.evaluated, l.mac] }]);

  test.each([
    ["the session", (l: ReturnType<typeof runLink>) => ({ ...l, sid: "s2" })],
    [
      "the action",
      (l: ReturnType<typeof runLink>) => ({ ...l, name: "plugins.p.go2" }),
    ],
    [
      "what was evaluated",
      (l: ReturnType<typeof runLink>) => ({
        ...l,
        evaluated: l.evaluated.replace("./write.sh", "/bin/rm"),
      }),
    ],
    [
      "the mac",
      (l: ReturnType<typeof runLink>) => ({
        ...l,
        mac: `${l.mac.slice(0, -1)}${l.mac.endsWith("0") ? "1" : "0"}`,
      }),
    ],
    [
      "the mac, with text after it",
      (l: ReturnType<typeof runLink>) => ({ ...l, mac: `${l.mac}00` }),
    ],
  ])(
    "tampering with %s is refused into the session's bar, and nothing runs",
    async (_what, tamper) => {
      const r = rig();
      const { view, link } = await drawnLink(r);
      const tampered = tamper(link);
      const ctx = clickContext(r, view);
      // Another session that has rendered: what its link must prove is the
      // signature.
      recordRender(r.sessionState, S2, dir);
      await expect(
        clickActing(relink(tampered), ctx, running(r)),
      ).resolves.toEqual([
        {
          kind: "refused",
          reason: expect.stringContaining("signature does not match"),
        },
      ]);
      expect(r.runs.stats()).toMatchObject({ started: 0 });
      // The refusal is in the bar of the session the link names.
      expect(
        lastClickError(r.sessionState, sessionIdOf(tampered.sid))?.text,
      ).toContain("signature does not match");
      expect(fs.existsSync(path.join(storage(), `${SID}.json`))).toBe(false);
    },
  );

  test("a link naming a session that has never rendered is refused, and nothing runs", async () => {
    const r = rig();
    const { view, link } = await drawnLink(r);
    await expect(
      clickUrl(relink({ ...link, sid: "s3" }), clickContext(r, view)),
    ).rejects.toThrow("session s3 has not rendered yet — no config to act on");
    expect(r.runs.stats()).toMatchObject({ started: 0 });
  });

  test("a link drawn before its action was edited is refused, and nothing runs", async () => {
    const r = rig();
    const { view, link } = await drawnLink(r);
    const { config: drawnUnder } = view.state;
    const decl = drawnUnder.actions[link.name] as RunAction;
    const edited = {
      ...drawnUnder,
      actions: {
        ...drawnUnder.actions,
        [link.name]: { ...decl, run: ["./other.sh", ...decl.run.slice(1)] },
      },
    } as typeof drawnUnder;
    const ctx = clickContext(r, view, { configFor: () => edited });
    await expect(clickActing(link.url, ctx, running(r))).resolves.toEqual([
      {
        kind: "refused",
        reason: expect.stringContaining(
          "its action has been edited since it was drawn",
        ),
      },
    ]);
    expect(r.runs.stats()).toMatchObject({ started: 0 });
    // The same link under the declaration it was drawn from runs.
    await clickActing(link.url, clickContext(r, view), running(r));
    expect(r.runs.stats()).toMatchObject({ started: 1 });
  });

  test("a link signed with another key is refused", async () => {
    const r = rig();
    const { view, link } = await drawnLink(r);
    const ctx = clickContext(r, view);
    await expect(
      clickActing(link.url, ctx, running(r), linkSigner(Buffer.alloc(32, 9))),
    ).resolves.toEqual([
      {
        kind: "refused",
        reason: expect.stringContaining("signature does not match"),
      },
    ]);
    expect(r.runs.stats()).toMatchObject({ started: 0 });
  });

  test("a signed link naming no run the config declares is refused", async () => {
    const r = rig();
    const { view, link } = await drawnLink(r);
    for (const action of ["plugins.p.nope", "mine"]) {
      const forged = {
        ...link,
        name: action,
        mac: TEST_SIGNER.sign({
          sessionId: SID,
          action,
          declaration: "[]",
          evaluated: link.evaluated,
        }),
      };
      await expect(
        clickUrl(relink(forged), clickContext(r, view)),
      ).rejects.toThrow(
        `"${action}" is not a run action this session's config declares`,
      );
    }
    expect(r.runs.stats()).toMatchObject({ started: 0 });
  });

  test("the click returns with the program still running: the source draws its loading cell until the program exits, then its write", async () => {
    const program = heldLaunch();
    const r = rig(program.launch);
    const { view, link } = await drawnLink(r);
    await writeUntilRead(r, view, STATUS, SID, { home: "/h/old" });
    expect(draw(view).text).toContain("home=/h/old");

    await clickActing(link.url, clickContext(r, view), running(r));
    expect(r.runs.stats()).toMatchObject({ started: 1, running: 1 });
    expect(view.source.facts().sources[STATUS]).toEqual(PENDING);
    const during = draw(view).text;
    expect(during).toContain(LOADING_GLYPH);
    expect(during).not.toContain("home=/h/old");

    // Through real turns with its write on disk, so a source resumed before the
    // exit would draw it. A slow machine shortens this hold and cannot fail it.
    programWrites(SID, { home: "/h/new" });
    r.directoryEvents.change(storage(), `${SID}.json`);
    await throughout(
      () => draw(view).text.includes(LOADING_GLYPH),
      "the loading cell while the program runs",
      200,
    );

    program.exit();
    await eventually(
      () => draw(view).text.includes("home=/h/new"),
      "the program's write",
    );
    expect(r.runs.stats()).toMatchObject({ started: 1, running: 0 });
  });

  test("the program runs in its declaring file's directory and sees the session, never the daemon", async () => {
    const r = rig(fixtureLauncher({ inherited: daemonSessionEnv() }).launch);
    const { view, link } = await drawnLink(r);

    await clickActing(
      link.url,
      clickContext(r, view, {
        log: (level, message) => r.lines.push(`${level} ${message}`),
      }),
      running(r),
    );
    await eventually(
      () => draw(view).text.includes("home=/h/new"),
      "the program's write",
    );
    expect(r.runs.stats()).toMatchObject({ started: 1, running: 0, failed: 0 });
    expect(lastClickError(r.sessionState, SID)).toBeNull();
    const read = view.source.facts().sources[STATUS]!;
    if (read.kind !== "ok") throw new Error(JSON.stringify(read));
    expect(read.value).toEqual({
      home: "/h/new",
      // The declaring file's directory, and the relative program resolved
      // there.
      cwd: path.join(dir, "p"),
      sid: SID,
      project: dir,
      config: "/u/.claude-x",
      tmux: "unset",
      pane: "unset",
    });
    // The run's one line comes once it has ended, its sources resumed.
    const line =
      /^info act kind=run sid=s1 id=\d+ outcome=ok — run plugins\.p\.go: program=\.\/write\.sh ended=ok exit=0 took=\d+ refreshed=plugins\.p\.status$/;
    await eventually(() => r.lines.some((l) => line.test(l)), "the run's line");
  });
});

// The host's run performer, over the rig's run owner.
const running = (r: Pick<Rig, "runs">) => ({
  run: (act: RunAct) => r.runs.start(act),
});

describe("the run owner", () => {
  const SESSION: SessionId = sessionIdOf(SID);
  const FOLDER = "/s";

  // A run of `script` under /bin/sh, refreshing one source whose supersedes
  // and resumes are recorded.
  function owner(
    timeoutMs?: Span,
    launch: Launcher["launch"] = processLauncher.launch,
  ) {
    const held: string[] = [];
    const runs = new Runs({
      clock: systemTimekeeper,
      supersede: (folder, sid) => {
        held.push(`supersede ${folder} ${sid}`);
        return () => held.push(`resume ${folder} ${sid}`);
      },
      launch,
      timeoutMs,
      environmentOf: (session) =>
        session === SESSION ? TEST_ENVIRONMENT : NOT_HEARD,
    });
    cleanups.push(() => runs.close());
    const run = (script: string, session: SessionId = SESSION): RunAct => ({
      kind: "run",
      id: 1 as EffectId,
      session,
      action: "act",
      program: "/bin/sh",
      args: ["-c", script],
      env: {},
      cwd: dir,
      refreshes: [{ name: STATUS, folder: FOLDER }],
    });
    return { runs, held, run };
  }

  test("a session whose environment the host does not hold runs nothing, and says why", async () => {
    const o = owner();
    const ended = await o.runs.start(o.run("true", sessionIdOf("unheard")));
    expect(ended.outcome).toEqual({
      kind: "failed",
      reason: expect.stringMatching(
        /^not run: the daemon holds no request from this session/,
      ),
    });
    expect(o.held).toEqual([]);
    expect(o.runs.stats()).toMatchObject({
      started: 0,
      failed: 0,
      refused: 1,
      running: 0,
    });
  });

  test("a non-zero exit fails with the trimmed stderr, and counts as failed", async () => {
    const o = owner();
    const ended = o.runs.start(o.run(`echo "  it broke  " >&2; exit 3`));
    expect(o.held).toEqual([`supersede /s ${SID}`]);
    const result = await testAnswer(ended, "the run's end");
    expect(o.runs.stats().running).toBe(0);
    const { outcome } = result;
    expect(outcome).toMatchObject({
      kind: "failed",
      reason: "exited with code 3: it broke",
    });
    expect(isEnvironmentOutput(outcome)).toBe(true);
    expect(o.held).toEqual([`supersede /s ${SID}`, `resume /s ${SID}`]);
    expect(o.runs.stats()).toMatchObject({
      started: 1,
      failed: 1,
      timedOut: 0,
    });
    expect(result.said).toMatch(
      /^program=\/bin\/sh ended=exit exit=3 took=\d+ refreshed=plugins\.p\.status — exited with code 3: it broke$/,
    );
  });

  test("a non-zero exit that says nothing fails with the reason", async () => {
    const o = owner();
    const ended = o.runs.start(o.run("exit 4"));
    const result = await testAnswer(ended, "the run's end");
    expect(o.runs.stats().running).toBe(0);
    expect(result.outcome).toEqual({
      kind: "failed",
      reason: "exited with code 4",
    });
  });

  test("a timeout fails with the reason, resumes its sources, and counts as timed out", async () => {
    const o = owner(span(200));
    const ended = o.runs.start(o.run("sleep 5"));
    const result = await testAnswer(ended, "the timeout");
    expect(o.runs.stats().running).toBe(0);
    expect(result.outcome).toEqual({
      kind: "failed",
      reason: "timed out after 0.2 s",
    });
    expect(o.held).toContain(`resume /s ${SID}`);
    expect(o.runs.stats()).toMatchObject({
      started: 1,
      failed: 0,
      timedOut: 1,
    });
    expect(result.said).toContain("ended=timeout");
  });

  test("a program that floods its output fails with the limit, not the flood, and counts as failed", async () => {
    const o = owner();
    const ended = o.runs.start(o.run("yes >&2"));
    const result = await testAnswer(ended, "the flood's end");
    expect(o.runs.stats().running).toBe(0);
    expect(result.outcome).toEqual({
      kind: "failed",
      reason: `output exceeded ${MAX_CAPTURED_BYTES} bytes`,
    });
    expect(o.held).toContain(`resume /s ${SID}`);
    expect(o.runs.stats()).toMatchObject({ failed: 1, timedOut: 0 });
    expect(result.said).toContain("ended=output-limit");
  });

  test("a run its launcher ended for a failed pipe fails with the pipe's error, not its cut-short words", async () => {
    const o = owner(undefined, async () => ({
      ok: false,
      reason: "pipe-error",
      stdout: "",
      stderr: "partial warn",
      exitCode: null,
      signal: "SIGTERM",
      error: "a pipe failed to read: EIO",
    }));
    const ended = o.runs.start(o.run(""));
    const result = await testAnswer(ended, "the run's end");
    expect(o.runs.stats().running).toBe(0);
    expect(result.outcome).toEqual({
      kind: "failed",
      reason: "a pipe failed to read: EIO",
    });
    expect(o.runs.stats()).toMatchObject({ failed: 1 });
    expect(result.said).toContain("ended=pipe");
  });

  test("a program that cannot start fails saying why, and counts as failed", async () => {
    const o = owner();
    const ended = o.runs.start({
      ...o.run(""),
      program: "./no-such-program",
      args: [],
    });
    const result = await testAnswer(ended, "the failed launch");
    expect(o.runs.stats().running).toBe(0);
    expect(result.outcome).toEqual({
      kind: "failed",
      reason: expect.stringMatching(/no-such-program does not exist$/),
    });
    expect(o.held).toContain(`resume /s ${SID}`);
    expect(o.runs.stats()).toMatchObject({ failed: 1 });
    expect(result.said).toContain(
      "program=./no-such-program ended=launch exit=-",
    );
  });

  test("closing the owner aborts the run in flight and resumes its sources; the run ends closing, not failed", async () => {
    const o = owner();
    const ended = o.runs.start(o.run("sleep 30"));
    expect(o.runs.stats().running).toBe(1);
    o.runs.close();
    const result = await testAnswer(ended, "the aborted run's end");
    expect(o.runs.stats().running).toBe(0);
    expect(o.held).toEqual([`supersede /s ${SID}`, `resume /s ${SID}`]);
    expect(result.said).toContain("ended=aborted");
    expect(result.outcome).toEqual({
      kind: "closing",
      reason: "the daemon closed under it",
    });
    expect(() => o.runs.start(o.run("true"))).toThrow(
      "run owner used after close",
    );
  });
});

describe("the session's process environment", () => {
  test("a child starts from the environment the session reported, never the daemon's, with the session's facts over it", async () => {
    const daemon = {
      PATH: "/daemon/bin",
      DAEMON_ONLY: "1",
      TMUX: "/tmp/tmux-501/default,1,0",
      TMUX_PANE: "%3",
    };
    const reported = {
      PATH: "/usr/bin",
      API_HOST: "prod",
      CLAUDE_CODE_SESSION_ID: "stale-sid",
      CLAUDE_CONFIG_DIR: "/reported/.claude",
      TMUX: "/tmp/tmux-501/session,2,0",
      TMUX_PANE: "%5",
    };
    // What a child gets, asked of a real one: `env` prints it.
    const launcher = fixtureLauncher({ inherited: daemon });
    const childSees = async (
      facts: SessionFacts,
      agent: AgentDefinition = CLAUDE_CODE_AGENT,
      from: Record<string, string> = reported,
    ): Promise<Record<string, string>> => {
      const ran = await launcher.launch({ cwd: INHERIT_FROM_OWNER,
        bin: "/usr/bin/env", args: [],
        environment: sessionEnvironment(from, facts, agent.sessionVariables),
        category: "click.run",
      });
      if (!ran.ok) throw new Error(`env failed: ${JSON.stringify(ran)}`);
      return Object.fromEntries(
        ran.stdout
          .trim()
          .split("\n")
          .map((line) => [
            line.slice(0, line.indexOf("=")),
            line.slice(line.indexOf("=") + 1),
          ]),
      );
    };
    const seen = await childSees({
      sessionId: S9,
      conversation: "started",
      projectDir: "/p",
      dataDir: "/u/.claude-z",
    });
    expect(seen).toMatchObject({
      PATH: "/usr/bin",
      API_HOST: "prod",
      CLAUDE_CODE_SESSION_ID: "s9",
      CLAUDE_PROJECT_DIR: "/p",
      CLAUDE_CONFIG_DIR: "/u/.claude-z",
      // The session's own pane, never the daemon's.
      TMUX: "/tmp/tmux-501/session,2,0",
      TMUX_PANE: "%5",
    });
    expect(seen).not.toHaveProperty("DAEMON_ONLY");
    // The default directory: the variable unset, as Claude Code reads it,
    // whatever the client's own environment said.
    const defaulted = await childSees({
      sessionId: S9,
      conversation: "started",
      projectDir: "/p",
      dataDir: undefined,
    });
    expect(defaulted).not.toHaveProperty("CLAUDE_CONFIG_DIR");
    // Another agent's session is named by that agent's own variables: an
    // Antigravity CLI session's programs see its conversation and app data
    // directory, and the host writes none of Claude Code's. What its client
    // reported of an outer Claude Code session is left as it was.
    const agy = await childSees(
      {
        sessionId: S9,
        conversation: "started",
        projectDir: "/p",
        dataDir: "/u/.agy",
      },
      ANTIGRAVITY_AGENT_DEF,
    );
    expect(agy).toMatchObject({
      ANTIGRAVITY_CONVERSATION_ID: "s9",
      ANTIGRAVITY_APP_DATA_DIR: "/u/.agy",
      CLAUDE_CODE_SESSION_ID: "stale-sid",
      CLAUDE_CONFIG_DIR: "/reported/.claude",
    });
    expect(agy).not.toHaveProperty("CLAUDE_PROJECT_DIR");
    // Before its first prompt the session has no conversation Antigravity
    // CLI issued, so its programs are given no id to resume or key on, not
    // even one an outer Antigravity session left in its environment.
    const pending = await childSees(
      {
        sessionId: S9,
        conversation: "pending",
        projectDir: "/p",
        dataDir: "/u/.agy",
      },
      ANTIGRAVITY_AGENT_DEF,
      { ...reported, ANTIGRAVITY_CONVERSATION_ID: "outer-conversation" },
    );
    expect(pending).not.toHaveProperty("ANTIGRAVITY_CONVERSATION_ID");
    expect(pending).toMatchObject({ ANTIGRAVITY_APP_DATA_DIR: "/u/.agy" });
  });
});

describe("the link key", () => {
  test("is made once, 32 bytes readable by this user alone, and the same key across restarts", () => {
    const file = path.join(dir, "state", "link.key");
    const fields = {
      sessionId: SID,
      action: "a",
      declaration: "[]",
      evaluated: "{}",
    };
    const mac = linkSignerOver(linkKeyFromFile(file)).sign(fields);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(file)).toHaveLength(32);
    // Another process over the same file verifies the first one's links.
    expect(linkSignerOver(linkKeyFromFile(file)).verify(fields, mac)).toBe(
      true,
    );
    expect(linkSigner(TEST_LINK_KEY).verify(fields, mac)).toBe(false);
    // Each maker's own file is gone once the key landed.
    expect(fs.readdirSync(path.dirname(file))).toEqual(["link.key"]);
  });

  test("a maker that dies writing leaves no key, and the next one makes it whole", () => {
    const file = path.join(dir, "state", "link.key");
    const fields = {
      sessionId: SID,
      action: "a",
      declaration: "[]",
      evaluated: "{}",
    };
    const write = fs.writeFileSync;
    jest
      .spyOn(fs, "writeFileSync")
      .mockImplementationOnce((target, data, opts) => {
        write(
          target,
          (data as Buffer).subarray(0, 3),
          opts as fs.WriteFileOptions,
        );
        throw new Error("killed mid-write");
      });
    expect(() => linkSignerOver(linkKeyFromFile(file)).sign(fields)).toThrow(
      "killed mid-write",
    );
    expect(fs.existsSync(file)).toBe(false);
    jest.restoreAllMocks();
    linkSignerOver(linkKeyFromFile(file)).sign(fields);
    expect(fs.readFileSync(file)).toHaveLength(32);
  });

  test("a key already made is served from a state directory that cannot be written", () => {
    const file = path.join(dir, "state", "link.key");
    const fields = {
      sessionId: SID,
      action: "a",
      declaration: "[]",
      evaluated: "{}",
    };
    const mac = linkSignerOver(linkKeyFromFile(file)).sign(fields);
    fs.chmodSync(path.dirname(file), 0o500);
    try {
      expect(linkSignerOver(linkKeyFromFile(file)).verify(fields, mac)).toBe(
        true,
      );
    } finally {
      fs.chmodSync(path.dirname(file), 0o700);
    }
  });

  test("a key file of the wrong length is refused, naming it", () => {
    const file = write("state/link.key", "short");
    expect(() =>
      linkSignerOver(linkKeyFromFile(file)).sign({
        sessionId: SID,
        action: "a",
        declaration: "[]",
        evaluated: "{}",
      }),
    ).toThrow(`link key ${file} holds 5 bytes, not 32`);
  });

  // The error's own remedy, removing the file, works with no restart: the
  // key is read again at the next publication or admission.
  test("a broken key refuses a click with its reason and removing it recovers publication", () => {
    const file = write("state/link.key", "short");
    const key = linkKeyFromFile(file);
    const host = linkSignerOver(key);
    const why = `link key ${file} holds 5 bytes, not 32`;
    expect(
      host.openLink("cc-candybar://copy/x#AAAAAAAAAAAAAAAAAAAAAA"),
    ).toEqual({ kind: "failed", reason: expect.stringContaining(why) });
    expect(key()).toEqual({
      kind: "failed",
      reason: expect.stringContaining(why),
    });
    fs.rmSync(file);
    const started = key();
    if (started.kind !== "ok") throw new Error(started.reason);
    const drawn = linkSigner(started.value).signLink("cc-candybar://copy/x");
    expect(host.openLink(drawn)).toEqual({
      kind: "ok",
      value: { href: "cc-candybar://copy/x" },
    });
  });

  // The host keeps publishing and admitting with the first key it read.
  test("publication and admission hold the one key the host read", () => {
    const file = path.join(dir, "state", "link.key");
    const key = linkKeyFromFile(file);
    const host = linkSignerOver(key);
    host.signLink("cc-candybar://copy/x");
    fs.rmSync(file);
    fs.writeFileSync(file, Buffer.alloc(32, 3));
    const started = key();
    if (started.kind !== "ok") throw new Error(started.reason);
    const drawn = linkSigner(started.value).signLink("cc-candybar://copy/x");
    expect(host.openLink(drawn)).toEqual({
      kind: "ok",
      value: { href: "cc-candybar://copy/x" },
    });
  });
});
