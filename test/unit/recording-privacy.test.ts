import { NO_DISPLAY_ISSUES } from "../../scripts/lib/draw-fixtures/displays";
import {
  EDIT_MODE_KEY,
  PLACEMENT_DRAFT_NS,
} from "../../src/config/reserved-names";
import { EDIT_MODE_ARRANGE } from "../../src/config/loader/edit-mode";
import { placementSeedOf } from "../../src/config/layout-ops";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import type {
  ConfigSnapshot,
  PluginFile,
} from "../../src/config/config-snapshot";
import {
  CLICK_MODE_KEY,
  HOVER_KEY,
  NO_HOVER,
} from "../../src/config/click-mode";
import { DISCLOSURE_OPEN } from "../../src/config/disclosure";
import { SETTINGS_ANCHOR } from "../../src/config/door";
import {
  admitClick,
  encodeSegments,
  VERB_SET_STATE,
} from "../../src/click/wire";
import { linksOf } from "../../src/click/read";
import { parseClick } from "../../src/daemon/click-reading";
import { publishingFrames } from "../../src/daemon/foundations/frame-publication";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import { assembleFacts } from "../../src/daemon/facts-assembly";
import { environmentOutput } from "../../src/daemon/environment-output";
import {
  PROTOCOL_VERSION,
  type ReaderRenderRequest,
} from "../../src/daemon/foundations/protocol";
import {
  environmentKey,
  variableOf,
} from "../../src/daemon/foundations/session-env";
import {
  sessionIdOf,
  type SessionId,
} from "../../src/daemon/foundations/session-id";
import { sharedMenuStateKey } from "../../src/config/menu-keys";
import { checkRenderRequest } from "../../src/daemon/render-checkpoint";
import { SESSION_STATE_FILE } from "../../src/daemon/session-state-file";
import { documentOf } from "../../src/daemon/foundations/stored-file";
import type { RunReading } from "../../src/daemon/readings";
import {
  holdsNoText,
  recordingInputProblem,
  recordingOutputProblem,
  type FormRules,
  type Rules,
} from "../../src/daemon/recording-privacy";
import type { SlashLine } from "../../src/claude-input/slash-line";
import type { WorldState } from "../../src/facts/world-state";
import { parseFrame, textOf } from "../../src/render/frame";
import {
  type Effect,
  type EffectId,
  type EffectOutcome,
  type Event,
  type EventInput,
  type RendererBoot,
  type RendererOutput,
  type RequestId,
} from "../../src/renderer-interface/interface";
import type { StoreWrite } from "../../src/renderer-interface/stored-state";
import { heardContextOf } from "../../src/renderer-interface/request-context";
import { byteCountOf } from "../../src/daemon/foundations/memory-limit";
import { mainRendererOf } from "../../src/renderer/main";
import { instantOf, type Tick } from "../../src/utils/instant";
import { ABSENT, PENDING, failed, ok, type Reading } from "../../src/utils/outcome";
import { daemonFactsOf } from "../../scripts/lib/draw-fixtures/daemon-facts";
import { TEST_SIGNER } from "../helpers/link-signer";
import { viewHook } from "../../scripts/lib/draw-fixtures/view-facts";
import { handedOf, type StatedSession } from "../helpers/stored-state";
import { diffChanges } from "../../src/config/config-changes";
import { keyedEnvironment } from "../../src/daemon/foundations/session-env";
import { nothingHeard } from "../helpers/session-environment";

const SESSION = sessionIdOf("recording-privacy");
const ROOT = "/nowhere/project";
const HOOK = viewHook(ROOT, SESSION);
const AT = instantOf(new Date(1_700_000_000_000));
const BOOT: RendererBoot = {
  locations: {
    home: "/nowhere/home",
    configHome: "/nowhere/config",
    dataHome: "/nowhere/data",
    dataDirs: [],
  },
  region: SAMPLE_REGION,
  memoryLimitBytes: byteCountOf(1024 * 1024 * 1024),
};
const SELECTED = "CANDYBAR_CAPTURE_SELECTED";
const UNREQUESTED = "capture-private-unrequested-value";
const SECRET = "capture-private-selected-value";
const ACTION_SECRET = "capture-private-action-value";
const ACTION_CONFIG = `{
  actions: { task: { run: ["echo"], env: { EXAMPLE: "${ACTION_SECRET}" } } },
  segments: { task: { template: '{{ action "task" "run" }}' } },
  root: { h: ["task"] },
}`;
const ENV_CONFIG = `{
  variables: { selected: { kind: "env", name: "${SELECTED}" } },
  segments: { value: { template: "{{ .selected }}" } },
  root: { h: ["value"] },
}`;

function checked({
  env = {
    PATH: "/usr/bin",
    TERM: "xterm",
    OTHER_VARIABLE: UNREQUESTED,
    [SELECTED]: SECRET,
  },
  ...input
}: Partial<ReaderRenderRequest> = {}) {
  const result = checkRenderRequest(
    {
      v: PROTOCOL_VERSION,
      kind: "render",
      cwd: ROOT,
      args: ["cc-candybar"],
      hookData: HOOK,
      ...keyedEnvironment(env),
      ...input,
    },
    { firstSightOfUnknownHookField: () => false },
    () => {},
    nothingHeard(BOOT.locations.home),
  );
  if (!result.ok) throw new Error(result.problems.join("; "));
  return result;
}

function facts(
  env: ReadonlyMap<string, Reading<string>> = new Map(),
  runs: ReadonlyMap<string, RunReading> = new Map(),
  prior?: WorldState,
): WorldState {
  return assembleFacts(
    prior,
    SESSION,
    {
      lanes: {
        usage: ABSENT,
        speed: ABSENT,
        context: ABSENT,
        metrics: ABSENT,
        activity: ABSENT,
        cache: ABSENT,
        autoCompact: ABSENT,
        git: ABSENT,
        tmuxSession: ABSENT,
        hostName: ABSENT,
        hostUser: ABSENT,
        sources: new Map(),
        runs,
        env,
      },
      today: ABSENT,
      unknown: [],
    },
    daemonFactsOf(),
    AT,
    NO_DISPLAY_ISSUES,
  );
}

function snapshot(text: string): ConfigSnapshot {
  return {
    chain: [
      {
        role: "user",
        path: "/nowhere/config/candybar.json5",
        content: { kind: "text", text },
        listed: {},
      },
    ],
    repo: null,
    checkout: { root: ROOT, git: false },
    plugins: [],
    strays: [],
    notices: [],
    watch: null,
  };
}

const input = (event: Event): EventInput => ({
  kind: "event",
  event,
  released: [],
  handed: [],
  at: AT,
  tick: 0 as Tick,
});

// What a recording says of an input that hands each of `sessions` in, as
// its files hold it.
const handedProblem = (
  sessions: Readonly<Record<string, StatedSession>>,
): string | null =>
  recordingInputProblem({
    ...input({ kind: "due" }),
    released: [],
    handed: Object.entries(sessions).map(([session, stated]) =>
      handedOf(sessionIdOf(session), stated),
    ),
  });

async function draw(text: string, worldState = facts()) {
  const context = checked().req;
  const start = input({
    kind: "start",
    viewers: {},
    sessions: [{ context, worldState }],
    configs: [{ origin: context.requested, config: snapshot(text) }],
  });
  const built = mainRendererOf(BOOT);
  if (built.kind === "refused") throw new Error(built.failure.detail);
  const started = await built.renderer.answer(start);
  if (started.kind === "threw") throw new Error(started.failure.detail);
  const request = input({ kind: "request", id: 1 as RequestId, context });
  const output = await built.renderer.answer(request);
  if (output.kind === "threw") throw new Error(output.failure.detail);
  const present = output.effects.find((effect) => effect.kind === "present");
  if (present === undefined)
    throw new Error("the request did not draw a frame");
  return { start, request, output, present, context, renderer: built.renderer };
}

// The turn of a click on the link `text` draws over the word "run", taken by
// the renderer that drew it: the link as the host publishes it, and its click
// as the host admits it.
async function runClicked(text: string) {
  const { present, context, renderer } = await draw(text);
  const published = publishingFrames(TEST_SIGNER)(present.frame, {
    session: SESSION,
    renderer: DEFAULT_RENDERER_NAME,
  });
  const link = linksOf(published).find((drawn) => drawn.text === "run");
  if (link === undefined) throw new Error("the frame drew no run link");
  const read = parseClick(link.url, TEST_SIGNER);
  if (read.kind !== "link") throw new Error(read.problem);
  const output = await renderer.answer(
    input({
      kind: "click",
      placementSeed: placementSeedOf("test-click"),
      click: read.click,
      context: heardContextOf(context),
    }),
  );
  if (output.kind === "threw") throw new Error(output.failure.detail);
  return output;
}

test("the ordinary capture retains parsed client facts and drops all unrequested environment values", async () => {
  const { start, request, output, present } = await draw(
    '{ segments: { sent: { template: "ordinary capture" } }, root: { h: ["sent"] } }',
  );
  expect(textOf(parseFrame(present.frame))).toContain("ordinary capture");
  expect(recordingInputProblem(start)).toBeNull();
  expect(recordingInputProblem(request)).toBeNull();
  expect(recordingOutputProblem(output)).toBeNull();
  const bytes = JSON.stringify({ boot: BOOT, start, request, output });
  expect(bytes).toContain("xterm");
  expect(bytes).not.toContain(UNREQUESTED);
  expect(bytes).not.toContain(SECRET);
  expect(bytes).not.toContain('"OTHER_VARIABLE"');
});

test("a selected environment value that the real renderer echoes disqualifies its containing input", async () => {
  const { req, registration } = checked();
  const value = variableOf(registration.execution, SELECTED);
  const worldState = facts(new Map([[SELECTED, value]]));
  const { start, output, present } = await draw(ENV_CONFIG, worldState);
  expect(textOf(parseFrame(present.frame))).toContain(SECRET);
  expect(JSON.stringify(output)).toContain(SECRET);
  for (const event of [
    start,
    input({ kind: "context", context: req, worldState }),
    input({ kind: "world-state", worldState }),
  ]) {
    const problem = recordingInputProblem(event);
    expect(problem).toMatch(/environment source supplied a value/);
    expect(problem).not.toContain(SECRET);
  }
});

test("an environment declaration without a value is recordable, including absent, pending and failed facts", () => {
  const context = checked().req;
  for (const reading of [
    ABSENT,
    PENDING,
    failed("not reported", "read"),
  ]) {
    const worldState = facts(new Map([[SELECTED, reading]]));
    expect(
      recordingInputProblem(
        input({
          kind: "start",
          sessions: [{ context, worldState }],
          configs: [
            { origin: context.requested, config: snapshot(ENV_CONFIG) },
          ],
          viewers: {},
        }),
      ),
    ).toBeNull();
  }
  const blank = facts(
    new Map([[SELECTED, variableOf({ [SELECTED]: "" }, SELECTED)]]),
  );
  expect(
    recordingInputProblem(input({ kind: "world-state", worldState: blank })),
  ).toMatch(/environment source supplied a value/);
});

test("equal shell output keeps its wire bytes when newly bound environment makes it private", () => {
  const observation = { reading: ok("same output"), fault: null };
  const clean = facts(undefined, new Map([["run", observation]]));
  const inherited = environmentOutput(observation, true);
  const tainted = facts(undefined, new Map([["run", inherited]]), clean);
  expect(
    recordingInputProblem(input({ kind: "world-state", worldState: clean })),
  ).toBeNull();
  expect(
    recordingInputProblem(input({ kind: "world-state", worldState: tainted })),
  ).toMatch(/command returned data after receiving a session environment/);
  expect(JSON.stringify(tainted.runs)).toBe(JSON.stringify(clean.runs));
  expect(facts(undefined, new Map([["run", inherited]]), tainted)).toBe(
    tainted,
  );
});

test("a daemon task's throw refuses the capture while every bar holds it, and allows it once it has left", () => {
  const thrown = environmentOutput(
    {
      text: "session sweep threw: it broke",
      at: AT,
      revision: 1,
      answered: false,
    },
    true,
  );
  const clean = facts();
  const held = {
    ...clean,
    daemon: {
      ...clean.daemon,
      held: [
        { kind: "task-threw" as const, about: "session sweep", event: thrown },
      ],
    },
  };
  expect(
    recordingInputProblem(input({ kind: "world-state", worldState: held })),
  ).toMatch(/command returned data after receiving a session environment/);
  expect(
    recordingInputProblem(input({ kind: "world-state", worldState: clean })),
  ).toBeNull();
});

test("capture refuses a session whose $TMUX named no server: its hint was not parsed", () => {
  const env = {
    PATH: "/usr/bin",
    TMUX: "/tmp/tmux-1/default",
    TMUX_PANE: "%3",
  };
  const { req } = checked({ env, envKey: environmentKey(env) } as never);
  expect(req.hints.tmux).toEqual({ malformed: "/tmp/tmux-1/default" });
  expect(
    recordingInputProblem(
      input({ kind: "request", id: 1 as RequestId, context: req }),
    ),
  ).toMatch(/does not name a tmux server/);
});

test("capture refuses raw hook extensions and the raw hint payload the renderer receives for diagnostics", () => {
  const top = { ...HOOK, clientExtension: { EXAMPLE: UNREQUESTED } };
  const nested = {
    ...HOOK,
    workspace: { ...HOOK.workspace, environment: { EXAMPLE: UNREQUESTED } },
  };
  const malformed = JSON.parse(
    JSON.stringify({ kind: 13, EXAMPLE: UNREQUESTED }),
  );
  const click = admitClick(
    VERB_SET_STATE,
    encodeSegments([SESSION, "example", "value"]),
    TEST_SIGNER,
  ).click;
  for (const { req } of [
    checked({ hookData: top }),
    checked({ hookData: nested }),
    checked({ client: malformed }),
  ]) {
    const asRequest = input({
      kind: "request",
      id: 1 as RequestId,
      context: req,
    });
    const asClick = input({
      kind: "click",
      placementSeed: placementSeedOf("test-click"),
      click,
      context: heardContextOf(req),
    });
    expect(JSON.stringify(asRequest)).toContain(UNREQUESTED);
    for (const event of [asRequest, asClick]) {
      const problem = recordingInputProblem(event);
      expect(problem).toMatch(/client (hook|supplied unparsed hints)/);
      expect(problem).not.toContain(UNREQUESTED);
    }
  }
});

test("action overlays are refused before raw layer, plugin or retained config bytes can be exported", () => {
  const origin = checked().req.requested;
  const safe = snapshot("{}");
  const plugin: PluginFile = {
    scope: "plugins",
    path: "/nowhere/plugin/plugin.json5",
    definition: {
      kind: "text",
      text: `{ actions: { task: { run: ["echo"], env: { EXAMPLE: "${ACTION_SECRET}" } } } }`,
      dir: "/nowhere/plugin",
      storage: "/nowhere/data/plugin",
    },
  };
  for (const event of [
    input({ kind: "config", origin, config: snapshot(ACTION_CONFIG) }),
    // An environment is in the source whether or not its action runs.
    input({
      kind: "config",
      origin,
      config: snapshot(ACTION_CONFIG.replace(`run: ["echo"], `, "")),
    }),
    input({
      kind: "click",
      placementSeed: placementSeedOf("test-click"),
      click: admitClick(
        VERB_SET_STATE,
        encodeSegments([SESSION, "example", "value"]),
        TEST_SIGNER,
      ).click,
      context: heardContextOf(checked().req),
      coldConfig: snapshot(ACTION_CONFIG),
    }),
    input({ kind: "config", origin, config: { ...safe, plugins: [plugin] } }),
    input({
      kind: "config",
      origin,
      config: {
        ...safe,
        chain: safe.chain.map((layer) => ({
          ...layer,
          listed: { "../plugin": plugin },
        })),
      },
    }),
    input({
      kind: "start",
      sessions: [],
      viewers: {},
      configs: [{ origin, config: safe, retained: snapshot(ACTION_CONFIG) }],
    }),
  ]) {
    const problem = recordingInputProblem(event);
    expect(problem).toMatch(/an action supplies environment/);
    expect(problem).not.toContain(ACTION_SECRET);
  }
  expect(
    recordingInputProblem(
      input({
        kind: "config",
        origin,
        config: snapshot(
          ACTION_CONFIG.replace(`EXAMPLE: "${ACTION_SECRET}"`, ""),
        ),
      }),
    ),
  ).toBeNull();
});

test("raw malformed and duplicate-key config bytes have unknown eligibility", () => {
  const origin = checked().req.requested;
  for (const text of [
    `{ actions: { task: { run: ["echo"], env: { EXAMPLE: "${ACTION_SECRET}"`,
    `{ actions: { task: { run: ["echo"], env: { EXAMPLE: "${ACTION_SECRET}" }, env: {} } } }`,
  ]) {
    const event = input({ kind: "config", origin, config: snapshot(text) });
    const problem = recordingInputProblem(event);
    expect(problem).toMatch(/could not be inspected/);
    expect(problem).not.toContain(ACTION_SECRET);
  }
});

test("the output check sees the evaluated run environment in ordinary and pane frame data", async () => {
  const { output, present } = await draw(ACTION_CONFIG);
  expect(textOf(parseFrame(present.frame))).toContain("run");
  expect(JSON.stringify(output)).toContain(ACTION_SECRET);
  expect(recordingOutputProblem(output)).toMatch(
    /an action supplies environment/,
  );
  const pane = {
    session: SESSION,
    frame: {
      kind: "drawn" as const,
      receipt: 1 as EffectId,
      bar: present.frame,
      handoff: null,
    },
  };
  const plain = { ...present.frame, rows: [] };
  for (const pushed of [
    pane,
    { ...pane, frame: { ...pane.frame, bar: plain, handoff: present.frame } },
  ]) {
    const problem = recordingOutputProblem({
      ...output,
      effects: [],
      frames: [pushed],
    });
    expect(problem).toMatch(/an action supplies environment/);
    expect(problem).not.toContain(ACTION_SECRET);
  }
});

// [LAW:single-enforcer] A run's declaration is its action's program and
// environment as the config declares them, so the effect that carries it is
// held to the rule an action's environment has wherever it is exported.
test("a click on a run action returns its declaration, which is refused as the action environment it spells", async () => {
  const output = await runClicked(ACTION_CONFIG);
  const run = output.effects.find((effect) => effect.kind === "run");
  if (run?.kind !== "run") throw new Error("the click asked no run");
  expect(run.declaration).toContain(ACTION_SECRET);
  const problem = recordingOutputProblem(output);
  expect(problem).toMatch(/an action supplies environment/);
  expect(problem).not.toContain(ACTION_SECRET);

  const plain = await runClicked(
    ACTION_CONFIG.replace(`, env: { EXAMPLE: "${ACTION_SECRET}" }`, ""),
  );
  expect(plain.effects.map((effect) => effect.kind)).toEqual(["run"]);
  expect(recordingOutputProblem(plain)).toBeNull();
  // A declaration this build did not spell cannot be read for an environment.
  expect(
    recordingOutputProblem({
      ...plain,
      effects: plain.effects.map((effect) =>
        effect.kind === "run"
          ? { ...effect, declaration: `["echo", "${ACTION_SECRET}"]` }
          : effect,
      ),
    }),
  ).toMatch(/declaration could not be inspected/);
});

// [LAW:single-enforcer] A debug command answers with the config as a file
// writes it, its actions and their environments among it: config text by
// what it is, held to the rule a config text has.
test("a debug command's reply is refused when the config it spells holds an action environment", async () => {
  const debugged = async (text: string, what: "config" | "vars" | "segments") => {
    const { renderer } = await draw(text);
    const output = await renderer.answer(input({ kind: "debug", what }));
    if (output.kind === "threw") throw new Error(output.failure.detail);
    return output;
  };
  const carrying = await debugged(ACTION_CONFIG, "config");
  expect(carrying.reply).toMatchObject({
    kind: "debug",
    snapshot: { what: "config" },
  });
  expect(JSON.stringify(carrying.reply)).toContain(ACTION_SECRET);
  const problem = recordingOutputProblem(carrying);
  expect(problem).toMatch(/an action supplies environment/);
  expect(problem).not.toContain(ACTION_SECRET);

  const plain = ACTION_CONFIG.replace(
    `, env: { EXAMPLE: "${ACTION_SECRET}" }`,
    "",
  );
  for (const what of ["config", "vars", "segments"] as const) {
    const output = await debugged(plain, what);
    expect(output.reply).toMatchObject({ kind: "debug", snapshot: { what } });
    expect([what, recordingOutputProblem(output)]).toEqual([what, null]);
  }
});

test("recording can start from picks saved under menu keys since retired, and toggles menus open", () => {
  // The keys on disk in the release that offered these two menu members.
  const tab = "candybar.tab";
  const picker = "menus._candybarZ00002epickers";
  // Each session's picks as the load of its own file parses them.
  const fromDisk = (sessions: Record<string, unknown>) => {
    const parsed = Object.entries(sessions).map(
      ([session, value]) =>
        [
          session,
          documentOf(JSON.stringify(value), SESSION_STATE_FILE.parse),
        ] as const,
    );
    // Each session that kept picks, handed in as its file holds it.
    const picks: Record<string, Readonly<Record<string, string>>> =
      Object.fromEntries(
        parsed.flatMap(([session, entry]) =>
          entry.kind === "ok" ? [[session, entry.value.value]] : [],
        ),
      );
    const problem = handedProblem(
      Object.fromEntries(
        Object.entries(picks).map(([session, kept]) => [
          session,
          { picks: kept },
        ]),
      ),
    );
    const dropped = parsed.flatMap(([session, entry]) =>
      entry.kind === "ok"
        ? entry.value.dropped.map((part) => ({ session, ...part }))
        : [{ session, part: null, why: entry.reason }],
    );
    return { picks, problem, dropped };
  };
  // Captured by clicking the drawn controls of v1.238.6. Every door open
  // disarms both confirm buttons before a user can reach either old member.
  const door = {
    "candybar.menu": "open",
    "candybar.resetAll.armed": "disarmed",
    "candybar.commands.clear.armed": "disarmed",
  };
  const old = {
    layout: { ...door, [tab]: "layout" },
    toggles: { ...door, [tab]: "config", [picker]: "toggles" },
    retiredOnly: { [tab]: "layout" },
    rendererMenu: { ...door, [tab]: "config", [picker]: "renderer" },
    switched: { experimentalWindow: "true", padding: "2" },
    current: { [tab]: "config", padding: "2" },
  };
  const { picks, problem, dropped } = fromDisk(old);
  expect(dropped).toEqual([
    { session: "layout", part: tab, why: expect.stringContaining('"layout"') },
    {
      session: "toggles",
      part: picker,
      why: expect.stringContaining('"toggles"'),
    },
    {
      session: "retiredOnly",
      part: null,
      why: expect.stringContaining('"layout"'),
    },
    {
      session: "rendererMenu",
      part: picker,
      why: expect.stringContaining('"renderer"'),
    },
    {
      session: "switched",
      part: "experimentalWindow",
      why: expect.stringContaining("renderer setting"),
    },
  ]);
  expect(problem).toBeNull();
  expect(picks).toEqual({
    layout: door,
    toggles: { ...door, [tab]: "config" },
    rendererMenu: { ...door, [tab]: "config" },
    switched: { padding: "2" },
    current: old.current,
  });
  expect(
    fromDisk({
      picking: {
        [picker]: "candybar.apply.theme",
        [`menupages.${picker}`]: "-1",
        "candybar.resetAll.armed": "armed",
        "candybar.diagnostics": "0",
        style: "vivid",
        preset: "compact",
      },
    }).problem,
  ).toBeNull();
  for (const privatePick of [
    { [tab]: SECRET },
    { [picker]: SECRET },
    { [tab]: "toggles" },
    { [picker]: "layout" },
    { authored: "layout" },
    { authored: "toggles" },
    { [tab]: "renderer" },
    { "candybar.resetAll.armed": SECRET },
    { [`${SECRET}.armed`]: "disarmed" },
    { [sharedMenuStateKey(SECRET)]: "closed" },
    { [`menupages.${picker}`]: "146832902767011" },
    { style: SECRET },
    { preset: SECRET },
  ]) {
    expect(fromDisk({ ...old, private: privatePick }).problem).toMatch(
      /saved state contains values of unknown origin/,
    );
  }
  expect(
    handedProblem({
      [SESSION]: {
        history: {
          past: [
            [{ kind: "session", key: "padding", before: SECRET, after: "2" }],
          ],
          future: [],
        },
      },
    }),
  ).toMatch(/saved state contains values of unknown origin/);
  // A step cleared on both sides still publishes its key.
  const cleared = (key: string) =>
    handedProblem({
      [SESSION]: {
        history: {
          past: [],
          future: [[{ kind: "session", key, before: null, after: null }]],
        },
      },
    });
  expect(cleared("padding")).toBeNull();
  expect(cleared(SECRET)).toMatch(
    /saved state contains values of unknown origin/,
  );
});

test("a hand-off admits the click mode and refuses a hovered region's name", () => {
  expect(
    handedProblem({
      [SESSION]: { picks: { [CLICK_MODE_KEY]: "alt", [HOVER_KEY]: NO_HOVER } },
    }),
  ).toBeNull();
  // A region's name is config text, which a recording must not carry.
  expect(
    handedProblem({ [SESSION]: { picks: { [HOVER_KEY]: SECRET } } }),
  ).toMatch(/saved state contains values of unknown origin/);
});

test("a hand-off preserves built-in state and layer history and refuses unsupported historical text", () => {
  const stated: StatedSession = {
    picks: { [SETTINGS_ANCHOR]: DISCLOSURE_OPEN, padding: "2" },
    history: {
      past: [[{ kind: "session", key: "padding", before: null, after: "2" }]],
      future: [[layerChange("{}", "{ globals: { padding: 2 } }")]],
    },
  };
  const bytes = JSON.stringify(stated);
  expect(handedProblem({ [SESSION]: stated })).toBeNull();
  expect(JSON.stringify(stated)).toBe(bytes);
  expect(
    handedProblem({
      [SESSION]: { ...stated, picks: { "click.error": SECRET } },
    }),
  ).toMatch(/saved state contains values of unknown origin/);
  const oldLayer = handedProblem({
    [SESSION]: {
      history: { past: [], future: [[layerChange(ACTION_CONFIG, "{}")]] },
    },
  });
  expect(oldLayer).toMatch(/an action supplies environment/);
  expect(oldLayer).not.toContain(ACTION_SECRET);
  // A step that changed only the environment holds no word of the action's
  // run, and is refused: an action's environment is refused whether or not
  // it runs.
  const envOnly = layerChange(
    ACTION_CONFIG,
    ACTION_CONFIG.replace(ACTION_SECRET, "another-private-value"),
  );
  expect(envOnly.changes.map(({ at }) => at)).toEqual([
    ["actions", "task", "env", "EXAMPLE"],
  ]);
  const changedEnv = handedProblem({
    [SESSION]: { history: { past: [[envOnly]], future: [] } },
  });
  expect(changedEnv).toMatch(/an action supplies environment/);
  expect(changedEnv).not.toContain(ACTION_SECRET);
});

// [LAW:effects-at-boundaries] A session's config layer is config text: it
// crosses with the session's hand-off and is held to the same refusal as
// any config the renderer is handed.
test("a hand-off's config layer is refused as config text is", () => {
  expect(
    handedProblem({ [SESSION]: { config: `{ globals: { padding: 2 } }` } }),
  ).toBeNull();
  const layer = handedProblem({ [SESSION]: { config: ACTION_CONFIG } });
  expect(layer).toMatch(/an action supplies environment/);
  expect(layer).not.toContain(ACTION_SECRET);
});

// [LAW:single-enforcer] What a session has open crosses with its hand-off
// too, and each value in it is held to the one rule its kind has: a menu
// value's as a pick's, a pinned config's and a file's as config text's.
test("a hand-off's menu visits and open edit are refused as their values are", () => {
  const visitTo = (value: string) => ({
    visits: [{ from: [], to: [{ key: SETTINGS_ANCHOR, value }] }],
    cursor: 1,
  });
  expect(
    handedProblem({ [SESSION]: { navigation: visitTo(DISCLOSURE_OPEN) } }),
  ).toBeNull();
  expect(
    handedProblem({ [SESSION]: { navigation: visitTo(SECRET) } }),
  ).toMatch(/saved state contains values of unknown origin/);

  const base = (text: string) => ({
    chain: [
      {
        role: "user" as const,
        path: "/home/config.json5",
        content: { kind: "text" as const, text },
        listed: {},
      },
    ],
    repo: null,
    plugins: [],
    strays: [],
    checkout: null,
    notices: [],
    watch: null,
  });
  const edit = {
    origin: { projectDir: "/p", cwd: "/p", target: { source: "search" as const } },
    base: base("{}"),
    // As the click that opens an edit hands it its first writes: edit
    // mode's own keys, then what the session wrote inside it.
    writes: [
      { key: EDIT_MODE_KEY, value: EDIT_MODE_ARRANGE },
      { key: "padding", value: "2" },
    ],
    files: [{ path: "/home/config.json5", text: "{ globals: { padding: 2 } }" }],
    history: { past: [], future: [] },
    navigation: visitTo(DISCLOSURE_OPEN),
  };
  expect(handedProblem({ [SESSION]: { edit } })).toBeNull();
  for (const [key, before, value, allowed] of [
    ["style", null, "vivid", true],
    ["style", "vivid", null, true],
    ["style", SECRET, "vivid", false],
    ["style", "vivid", SECRET, false],
    ["style", SECRET, null, false],
    ["style", null, null, true],
    [SECRET, null, null, false],
  ] as const) {
    const guarded = { ...edit, writes: [{ key, before, value }] };
    const problem = handedProblem({ [SESSION]: { edit: guarded } });
    expect(
      recordingOutputProblem(
        answered({
          stored: [
            { kind: "put", store: "edit", key: SESSION, value: guarded },
          ],
        }),
      ),
    ).toBe(problem);
    if (allowed) expect(problem).toBeNull();
    else {
      expect(problem).toMatch(/saved state contains values of unknown origin/);
      expect(problem).not.toContain(SECRET);
    }
  }
  const refusals: ReadonlyArray<readonly [string, typeof edit, RegExp]> = [
    [
      "a pinned config",
      { ...edit, base: base(ACTION_CONFIG) },
      /an action supplies environment/,
    ],
    [
      "a file it wrote",
      { ...edit, files: [{ path: "/home/config.json5", text: ACTION_CONFIG }] },
      /an action supplies environment/,
    ],
    [
      "a key it wrote",
      { ...edit, writes: [{ key: HOVER_KEY, value: SECRET }] },
      /saved state contains values of unknown origin/,
    ],
    [
      "its own Back steps",
      { ...edit, navigation: visitTo(SECRET) },
      /saved state contains values of unknown origin/,
    ],
    // A draft's value comes from the session's own config.
    [
      "a placement's draft",
      {
        ...edit,
        writes: [
          ...edit.writes,
          { key: `${PLACEMENT_DRAFT_NS}default.clock.clock.label`, value: SECRET },
        ],
      },
      /saved state contains values of unknown origin/,
    ],
  ];
  for (const [what, held, refusal] of refusals) {
    const problem = handedProblem({ [SESSION]: { edit: held } });
    expect([what, problem]).toEqual([what, expect.stringMatching(refusal)]);
    expect(problem).not.toContain(ACTION_SECRET);
  }
});

// A step's change to the user's file, as the history records it.
function layerChange(before: string, after: string) {
  return {
    kind: "layer" as const,
    role: "user" as const,
    digest: "same-layer",
    changes: diffChanges(before, after),
  };
}

// An answered turn that did nothing but `made`.
function answered(made: {
  readonly stored?: readonly StoreWrite[];
  readonly effects?: readonly Effect[];
}): RendererOutput {
  return {
    kind: "answered",
    record: [],
    effects: [],
    stored: [],
    frames: [],
    wake: null,
    subscriptions: {
      sources: {},
      managedFolders: [],
      lanes: {},
      configs: [],
      configSelections: [],
    },
    ...made,
  };
}

// A pick of a setting, made on the real renderer of a session handed in with
// `layer` as its config layer. `BOOT` is a host's that makes no settings
// transactions, so the renderer writes the pick straight into the layer and
// its turn returns the layer's two texts as a `session-config` write.
async function pickedOver(layer: string) {
  const context = checked().req;
  const start: EventInput = {
    ...input({
      kind: "start",
      viewers: {},
      sessions: [{ context, worldState: facts() }],
      configs: [{ origin: context.requested, config: snapshot("{}") }],
    }),
    handed: [handedOf(SESSION, { config: layer })],
  };
  const built = mainRendererOf(BOOT);
  if (built.kind === "refused") throw new Error(built.failure.detail);
  const started = await built.renderer.answer(start);
  if (started.kind === "threw") throw new Error(started.failure.detail);
  const output = await built.renderer.answer(
    input({
      kind: "click",
      placementSeed: placementSeedOf("test-click"),
      click: admitClick(
        VERB_SET_STATE,
        encodeSegments([SESSION, "padding", "4"]),
        TEST_SIGNER,
      ).click,
      context: heardContextOf(context),
    }),
  );
  if (output.kind === "threw") throw new Error(output.failure.detail);
  const write = output.stored.find((w) => w.store === "session-config");
  if (write?.store !== "session-config")
    throw new Error(`the pick wrote no layer: ${JSON.stringify(output.stored)}`);
  return { start, output, write };
}

// [LAW:effects-at-boundaries] A turn's write of a session's config layer is
// exported whole, the text it wrote and the text it wrote from, so both are
// held to the rule the layer is held to as it is handed in.
test("a turn's write of a session's config layer is refused as config text is", async () => {
  const withEnvironment = `{ actions: { task: { env: { EXAMPLE: "${ACTION_SECRET}" } } } }\n`;
  const { start, output, write } = await pickedOver(withEnvironment);
  expect(write.was).toBe(withEnvironment);
  expect(write.value).toContain(ACTION_SECRET);
  expect(write.value).toContain("padding: 4");
  const problem = recordingOutputProblem(output);
  expect(problem).toMatch(/an action supplies environment/);
  expect(problem).not.toContain(ACTION_SECRET);
  // Each text alone refuses the write: a layer written to nothing, and one
  // written from nothing.
  for (const text of [
    { value: null, was: withEnvironment },
    { value: withEnvironment, was: null },
  ])
    expect(
      recordingOutputProblem({ ...output, stored: [{ ...write, ...text }] }),
    ).toMatch(/an action supplies environment/);
  // The renderer holds a layer's text only as an input handed it, and that
  // input is refused first.
  expect(recordingInputProblem(start)).toMatch(
    /an action supplies environment/,
  );

  const plain = await pickedOver(`{\n  // mine\n  actions: { task: {} },\n}\n`);
  expect(plain.write.value).toContain("// mine");
  expect(recordingInputProblem(plain.start)).toBeNull();
  expect(recordingOutputProblem(plain.output)).toBeNull();
});

// [LAW:single-enforcer] A config change is held to one rule wherever a turn
// returns it: as an effect to land, as a settings commit's layer, and as a
// step of the history it writes.
test("config changes a turn makes are refused as a handed history's are", () => {
  const origin = checked().req.requested;
  const target = { kind: "layer" as const, origin, role: "user" as const };
  const made = (step: ReturnType<typeof layerChange>): RendererOutput[] => [
    answered({
      effects: [
        {
          kind: "change",
          id: 1 as EffectId,
          session: SESSION,
          target,
          changes: step.changes,
        },
      ],
    }),
    answered({
      effects: [
        {
          kind: "settings-commit",
          id: 1 as EffectId,
          session: SESSION,
          picks: [],
          layers: [{ target, changes: step.changes }],
        },
      ],
    }),
    answered({
      stored: [
        {
          kind: "put",
          store: "settings-history",
          key: SESSION,
          value: { past: [[step]], future: [] },
        },
      ],
    }),
  ];
  for (const output of made(
    layerChange(
      ACTION_CONFIG,
      ACTION_CONFIG.replace(ACTION_SECRET, "another-private-value"),
    ),
  )) {
    expect(JSON.stringify(output)).toContain(ACTION_SECRET);
    const problem = recordingOutputProblem(output);
    expect(problem).toMatch(/an action supplies environment/);
    expect(problem).not.toContain(ACTION_SECRET);
  }
  for (const output of made(layerChange("{}", "{ globals: { padding: 2 } }")))
    expect(recordingOutputProblem(output)).toBeNull();
  // A pick a turn's history holds is the turn's own: its origin is judged
  // only where a session is handed in.
  expect(
    recordingOutputProblem(
      answered({
        stored: [
          { kind: "put", store: "session-state", key: SESSION, value: null },
          {
            kind: "put",
            store: "settings-history",
            key: SESSION,
            value: {
              past: [
                [{ kind: "session", key: "padding", before: SECRET, after: "2" }],
              ],
              future: [],
            },
          },
        ],
      }),
    ),
  ).toBeNull();
});

// [LAW:no-silent-failure] The types say every field has a rule and every form
// a table. What reaches the gate at run time is held to the same: a record
// holding a field with no rule, or a form with no table, is refused by that
// field's or form's name, whatever it holds.
test("a field with no rule and a form with no table refuse the capture by name", async () => {
  const { request, output } = await draw(
    '{ segments: { sent: { template: "plain" } }, root: { h: ["sent"] } }',
  );
  const BUILD = "; record with a daemon of the renderer's build";
  expect(recordingInputProblem(request)).toBeNull();
  expect(recordingOutputProblem(output)).toBeNull();
  // No type holds these shapes, so no real path makes them.
  const unruled: ReadonlyArray<readonly [string | null, string]> = [
    [
      recordingInputProblem({ ...request, carried: ACTION_CONFIG } as EventInput),
      'this daemon has no field "carried"',
    ],
    [
      recordingInputProblem({
        ...request,
        event: { ...request.event, carried: ACTION_CONFIG } as unknown as Event,
      }),
      'this daemon has no field "carried"',
    ],
    [
      recordingOutputProblem({
        ...output,
        carried: ACTION_CONFIG,
      } as RendererOutput),
      'this daemon has no field "carried"',
    ],
    [
      recordingInputProblem(
        input({ kind: "replayed", text: ACTION_CONFIG } as unknown as Event),
      ),
      'this daemon has no kind "replayed"',
    ],
    [
      recordingOutputProblem({
        ...output,
        stored: [
          { kind: "put", store: "drafts", key: SESSION, value: ACTION_CONFIG },
        ] as unknown as readonly StoreWrite[],
      }),
      'this daemon has no store "drafts"',
    ],
  ];
  expect(unruled.map(([problem]) => problem)).toEqual(
    unruled.map(([, said]) => said + BUILD),
  );
});

// [LAW:types-are-the-program] The gate's coverage of a record is the type
// checker's: typecheck covers test/, and an `@ts-expect-error` that stops
// erroring fails it.
type Landed = Extract<EffectOutcome, { readonly kind: "ok" }>;
type Ruled<T, Table extends Rules<T>> = Table;
type UnruledField = Ruled<
  Landed & { readonly carrier: string },
  // @ts-expect-error a field a record gains has no rule in the table it had
  Rules<Landed>
>;
// The rule that admits a field without a look fits a field whose type can
// hold no text, and no other: a tag, a number, an id a checkpoint made.
interface Sampled {
  readonly kind: "sampled";
  readonly at: Tick;
  readonly session: SessionId | null;
  readonly released: readonly SessionId[];
  readonly said: string;
  readonly maybeSaid: string | null;
  readonly line: SlashLine;
  readonly words: readonly string[];
  readonly held: { readonly count: number };
}
test("the rule that admits a field without a look fits only a field whose type holds no text", () => {
  const sampled: Rules<Sampled> = {
    kind: holdsNoText,
    at: holdsNoText,
    session: holdsNoText,
    released: holdsNoText,
    // @ts-expect-error a string is text
    said: holdsNoText,
    // @ts-expect-error a string or nothing is text
    maybeSaid: holdsNoText,
    // @ts-expect-error a branded string that is no id is text
    line: holdsNoText,
    // @ts-expect-error a list of strings is text
    words: holdsNoText,
    // @ts-expect-error a record is not read for what it holds
    held: holdsNoText,
  };
  expect(Object.keys(sampled)).toHaveLength(9);
  expect(holdsNoText(SESSION)).toBeNull();
});
type Formed<
  U,
  Tag extends keyof U & string,
  Table extends FormRules<U, Tag>,
> = Table;
type UnruledForm = Formed<
  EffectOutcome | { readonly kind: "partial"; readonly text: string },
  "kind",
  // @ts-expect-error a form a union gains has no table among the ones it had
  FormRules<EffectOutcome, "kind">
>;
