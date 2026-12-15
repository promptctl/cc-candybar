import { QUIET_OBSERVERS } from "../helpers/quiet-observers";
import { RefreshLedger } from "../../src/utils/refresh-ledger";
import { wholeBar } from "../../src/config/view-level";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { manualDirectoryWatches } from "../../scripts/lib/draw-fixtures/directory-watches";
// [LAW:behavior-not-structure] A plugin, end to end, as the two programs that
// meet it see it: the load and render diagnostics
// and the loaded config's live variable store (what the daemon renders from).
// brandon-plugins-ktag.8fv.

import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { HOST, hostOf } from "../../scripts/lib/host";
import { WORLD, worldOf, processLauncher } from "../helpers/host";
import type { Host, World } from "../../src/host";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderConfig, type ConfigDraw } from "../helpers/config-fixture";
import { prepareConfig } from "../../scripts/lib/draw-fixtures/prepared-config";
import { homeLayer } from "../../src/config/dsl-loader";
import { addableSegmentDomains } from "../../src/config/edit-chrome";
import { whenObserved } from "../helpers/observed-value";
import { watchClock } from "../helpers/watch-clock";
import { instantOf } from "../../src/utils/instant";
import { memoryLimitBytes } from "../../src/daemon/limits";
import { revisionOf } from "../../src/config/config-snapshot";
import {
  loadOrigin,
  LoadTable,
  openView,
  pluginLoadLine,
  RenderCache,
  renderCacheBudget,
  SOURCES_NOTHING,
} from "../../src/renderer/render-cache";
import { WatcherRegistry } from "../../src/daemon/cache/watchers";
import { installedPluginDirs } from "../../src/daemon/config-discovery/plugin-folders";
import { hasCacheField } from "../../src/config/dsl-types";
import { SessionState } from "../../src/renderer/session-state";
import { textOf } from "../../src/render/frame";
import { viewFacts } from "../../scripts/lib/draw-fixtures/view-facts";
import { answerRepo } from "../helpers/repo-approval";
import { installFromRepo } from "../../src/plugin-install";
import { bindSelf } from "../../src/config/loader/refs";
import { SETTINGS_ANCHOR } from "../../src/config/settings-menu";
import { locations, stateDir } from "../../src/daemon/paths";
import { bareGates } from "../helpers/gates";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { SourceRuns } from "../../src/daemon/source-runs";
import { collectedRuns } from "../../scripts/lib/draw-fixtures/referenced-runs";
import { TEST_ENV, TEST_ENVIRONMENT } from "../helpers/session-environment";
import {
  DiscoveringCache,
  loadDiscovered,
  originOf,
} from "../helpers/config-host";
import { ReloadSignal } from "../helpers/reload-signal";

let dir: string;
// The machine a test runs on: this worker's own unless its describe states another.
let host: Host = HOST;
let world: World = WORLD;
beforeEach(() => {
  host = HOST;
  world = WORLD;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plugins-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

// This worker's environment with `set` laid over it, as the machine the test
// that follows runs on. Nothing is written to `process.env`.
function runOn(set: Record<string, string>): void {
  host = hostOf({ ...HOST.env, ...set });
  world = worldOf(host);
}

function write(rel: string, contents: string): string {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, contents);
  return p;
}

// [LAW:one-source-of-truth] One definition for every scope: it names itself
// `self`, so it loads alike as `plugins.deploy` and as `repo.deploy`.
const DEFINITION = `{
  data: "./state.json",
  segments: {
    status: {
      when: '{{ hasKey .self.data "env" }}',
      template: '⇪ {{ .self.data.env }} {{ template "self.state" .self.data }}',
    },
  },
  helpers: { state: '{{ .state }}' },
}`;

// The config lists the plugin from a subdirectory, so the definition's path
// resolves against the listing file and the data path against the definition;
// the folder names the plugin.
function config(definition = DEFINITION): string {
  write("deploy/plugin.json5", definition);
  return write(
    "config.json5",
    `{ plugins: ["./deploy/plugin.json5"], root: { h: ["plugins.deploy.status"] } }`,
  );
}

function clean(o: ConfigDraw): {
  rendered: string;
  warnings: readonly string[];
} {
  if (o.kind !== "clean")
    throw new Error(`expected clean, got ${JSON.stringify(o)}`);
  return { rendered: textOf(o.rendered), warnings: o.warnings };
}

function fatal(o: ConfigDraw): string {
  if (o.kind !== "fatal")
    throw new Error(`expected fatal, got ${JSON.stringify(o)}`);
  return [o.message, ...o.warnings].join("\n");
}

describe("a listed plugin", () => {
  test("renders its segment from its data file", async () => {
    const p = config();
    write("deploy/state.json", `{ "env": "prod", "state": "live" }`);
    const { rendered, warnings } = clean(await renderConfig(world, p, dir));
    expect(rendered).toContain("⇪ prod live");
    expect(warnings).toEqual([]);
  });

  test("a missing data file reads as no fields, so a `when` hides the segment", async () => {
    const { rendered } = clean(await renderConfig(world, config(), dir));
    expect(rendered).not.toContain("⇪");
  });

  test("malformed data is the segment's ⚠ and identifies the error", async () => {
    const p = config();
    write("deploy/state.json", `{ "env": `);
    const message = fatal(await renderConfig(world, p, dir));
    expect(message).toContain('segment "plugins.deploy.status"');
    expect(message).toContain("JSON parse failed");
  });

  test("its segments join the add-segment library", async () => {
    const warnings: string[] = [];
    const prepared = await prepareConfig(
      world,
      [homeLayer(config())],
      dir,
      warnings,
      instantOf(new Date()),
    );
    try {
      const members = [...addableSegmentDomains(prepared.config).values()][0]!
        .members;
      expect(members).toContain("plugins.deploy.status");
    } finally {
      prepared[Symbol.dispose]();
    }
  });

  test("a data rewrite changes what the bar reads, without a reload", async () => {
    const p = config();
    const data = write(
      "deploy/state.json",
      `{ "env": "prod", "state": "rolling" }`,
    );
    const clock = watchClock();
    const prepared = await prepareConfig(
      { ...world, clock },
      [homeLayer(p)],
      dir,
      [],
      instantOf(new Date()),
    );
    try {
      const read = () => prepared.store.readDocument("plugins.deploy.data");
      expect(read()).toEqual({
        kind: "ok",
        value: { env: "prod", state: "rolling" },
      });
      fs.writeFileSync(data, `{ "env": "prod", "state": "live" }`);
      clock.sweep();
      await whenObserved(
        () => (read() as { value?: { state?: string } }).value?.state === "live",
        "the rewrite's arrival in the store",
      );
      expect(read()).toEqual({
        kind: "ok",
        value: { env: "prod", state: "live" },
      });
    } finally {
      prepared[Symbol.dispose]();
    }
  });
});

// [LAW:verifiable-goals] candybar-templates-zh8b.53s: a plugin's segment
// `partials` is a template surface exactly like template/bg/fg/when — `self`
// rewrites inside one the same way, and a bare helper call inside one binds
// against the plugin's own namespace, not the scope it loads under.
describe("a plugin segment's partials", () => {
  // A partial's own name is never namespaced (candybar-templates-zh8b.53s) —
  // it is called bare ("line"), unlike a helper ("self.state"), which IS.
  const PARTIAL_DEFINITION = `{
    data: "./state.json",
    segments: {
      status: {
        when: '{{ hasKey .self.data "env" }}',
        template: '{{ template "line" .self.data }}',
        partials: { line: '⇪ {{ .env }} {{ template "self.state" . }}' },
      },
    },
    helpers: { state: '{{ .state }}' },
  }`;

  test("self rewrites inside a partial, and its bare helper call binds to the plugin's own namespace", async () => {
    const p = config(PARTIAL_DEFINITION);
    write("deploy/state.json", `{ "env": "prod", "state": "live" }`);
    const { rendered, warnings } = clean(await renderConfig(world, p, dir));
    expect(rendered).toContain("⇪ prod live");
    expect(warnings).toEqual([]);
  });
});

describe("a plugin that does not load is dropped alone", () => {
  // The rest of the config still renders, the drop is a warning on the strip,
  // and check fails naming the definition.
  async function dropped(
    definition: string,
    expected: string,
    folder = "x",
  ): Promise<void> {
    write(`${folder}/plugin.json5`, definition);
    const p = write(
      "config.json5",
      `{ plugins: ["./${folder}/plugin.json5"], segments: { mine: { template: "mine" } }, root: { h: ["mine"] } }`,
    );
    const message = fatal(await renderConfig(world, p, dir));
    expect(message).toContain(
      `plugin ${path.join(dir, folder, "plugin.json5")} was not loaded`,
    );
    expect(message).toContain(expected);
  }

  test("a variable named data, the data file's name", () =>
    dropped(
      `{ variables: { data: { kind: "literal", value: "x" } } }`,
      `"data" names the plugin's data file (.plugins.x.data)`,
    ));

  test("a variable the shared validator refuses", () =>
    dropped(
      `{ variables: { y: { kind: "shell", command: "true" } } }`,
      "variables.y",
    ));

  test("a variable template that does not parse", () =>
    dropped(
      `{ variables: { y: { kind: "template", template: "{{ if .z }}" } } }`,
      "Template parse error in variables.plugins.x.y.template",
    ));

  test("a definition editing root", () =>
    dropped(
      `{ data: "./d.json", segments: {}, root: { h: [] } }`,
      `may not declare "root"`,
    ));

  test("a folder whose name is not one identifier", () =>
    dropped(
      `{ data: "./d.json", segments: {} }`,
      `its folder "a.b" is not a plugin name`,
      "a.b",
    ));

  test("a definition naming itself: the folder is the name", () =>
    dropped(
      `{ plugin: "x", data: "./d.json", segments: {} }`,
      `its name is its folder's ("x") — remove "plugin"`,
    ));

  test("a template naming something nothing declares", () =>
    dropped(
      `{ data: "./d.json", segments: { s: { template: "{{ .nope.y }}" } } }`,
      "nope",
    ));

  test("an action whose do names an action nothing declares", () =>
    dropped(
      `{ data: "./d.json", actions: { a: { set: "k", to: "1" }, go: { do: ["plugins.x.a", "nope"] } }, segments: { s: { template: "x" } } }`,
      `references unknown action "nope"`,
    ));

  test("a segment var template that does not parse", () =>
    dropped(
      `{ segments: { s: { template: "x", vars: { p: { kind: "template", template: "{{ end }}" } } } } }`,
      "Template parse error in segments.plugins.x.s.vars.p.template",
    ));

  test("a template that does not parse", () =>
    dropped(
      `{ data: "./d.json", segments: { s: { template: "{{ if .x.data }}x" } } }`,
      "Template parse error in segments.plugins.x.s.template",
    ));

  test("a variable declared under another of its own, naming both", () =>
    dropped(
      `{ variables: { status: { kind: "literal", value: "x" }, "status.home": { kind: "literal", value: "y" } } }`,
      `variable "plugins.x.status.home" is declared under the variable "plugins.x.status"`,
    ));

  // A field read of a document lands on the document: each key re-runs the
  // other's source, so neither has a first value.
  test("two JSON shells whose cache keys read each other's fields", () =>
    dropped(
      `{ variables: {
        a: { kind: "shell", command: "echo {}", parse: { json: true }, cache: { key: "{{ .plugins.x.b.f }}" } },
        b: { kind: "shell", command: "echo {}", parse: { json: true }, cache: { key: "{{ .plugins.x.a.f }}" } },
      } }`,
      "Dependency cycle: plugins.x.a → plugins.x.b → plugins.x.a",
    ));

  // A plugin's `{{ menu }}` keys are authored as a file's are, and refused by
  // the same check.
  test("a menu joining the settings menu's own accordion", () =>
    dropped(
      `{ actions: { pick: { set: "k", from: "themes" } }, segments: { s: { template: '{{ menu "plugins.x.pick" "▸" "▾" (dict "key" "candybar.pickers") }}' } } }`,
      `session key "candybar.pickers" names the settings menu's own accordion, in the "candybar." namespace`,
    ));

  test("a menu keyed in edit mode's namespace", () =>
    dropped(
      `{ actions: { pick: { set: "k", from: "themes" } }, segments: { s: { template: '{{ menu "plugins.x.pick" "▸" "▾" (dict "key" "edit.live") }}' } } }`,
      `session key "edit.live" names an accordion in the "edit." namespace`,
    ));

  test("a definition that is not there", () =>
    dropped(
      `{ data: "./d.json", segments: {} }`.replace(/.*/s, "{ "),
      "JSON5",
    ));
});

test("the user's config still renders beside a dropped plugin", async () => {
  write("x/plugin.json5", `{ root: {} }`);
  const p = write(
    "config.json5",
    `{ plugins: ["./x/plugin.json5"], segments: { mine: { template: "mine-here" } }, root: { h: ["mine"] } }`,
  );
  const warnings: string[] = [];
  const prepared = await prepareConfig(
    world,
    [homeLayer(p)],
    dir,
    warnings,
    instantOf(new Date()),
  );
  try {
    expect(prepared.config.segments.mine).toBeDefined();
    expect(prepared.droppedPlugins).toHaveLength(1);
    expect(warnings.join("\n")).toContain("was not loaded");
  } finally {
    prepared[Symbol.dispose]();
  }
});

test("a plugin named like the bar's own namespaces lives under plugins., beside them", async () => {
  write(
    "candybar/plugin.json5",
    `{ data: "./d.json", segments: { s: { template: "mine" } } }`,
  );
  const p = write(
    "config.json5",
    `{ plugins: ["./candybar/plugin.json5"], root: { h: ["plugins.candybar.s"] } }`,
  );
  expect(clean(await renderConfig(world, p, dir)).rendered).toContain("mine");
});

describe("a placed segment of a dropped plugin stands in as a cell, not a broken config", () => {
  async function placed(definition: string | null): Promise<string> {
    if (definition !== null) write("deploy/plugin.json5", definition);
    const p = write(
      "config.json5",
      `{ plugins: ["./deploy/plugin.json5"], segments: { mine: { template: "mine-here" } }, root: { h: ["mine", "plugins.deploy.status"] } }`,
    );
    const warnings: string[] = [];
    const prepared = await prepareConfig(
      world,
      [homeLayer(p)],
      dir,
      warnings,
      instantOf(new Date()),
    );
    try {
      expect(prepared.droppedPlugins).toHaveLength(1);
      return prepared.config.segments["plugins.deploy.status"]!.template!;
    } finally {
      prepared[Symbol.dispose]();
    }
  }

  const notice = () =>
    `plugins.deploy.status: plugin ${path.join(dir, "deploy/plugin.json5")} was not loaded`;

  test("when the definition does not load", async () => {
    expect(
      await placed(
        `{ data: "./d.json", segments: { status: { template: "{{ if }}" } } }`,
      ),
    ).toContain(notice());
  });

  test("when the definition could not be read at all", async () => {
    expect(await placed(null)).toContain(notice());
  });

  test("the diagnostic identifies the missing definition", async () => {
    const p = write(
      "config.json5",
      `{ plugins: ["./deploy/plugin.json5"], root: { h: ["plugins.deploy.status"] } }`,
    );
    const message = fatal(await renderConfig(world, p, dir));
    expect(message).toContain(
      `plugin ${path.join(dir, "deploy/plugin.json5")} was not loaded`,
    );
  });

  test("a by-field retune and placement settings still load", async () => {
    const p = write(
      "config.json5",
      `{ plugins: ["./deploy/plugin.json5"],
         segments: { "plugins.deploy.status": { palette: "nord" } },
         root: { h: [{ seg: "plugins.deploy.status", settings: { compact: true } }, { seg: "plugins.deploy.status", id: "two", settings: { compact: false } }] } }`,
    );
    const prepared = await prepareConfig(
      world,
      [homeLayer(p)],
      dir,
      [],
      instantOf(new Date()),
    );
    try {
      expect(
        prepared.config.segments["plugins.deploy.status"]!.template,
      ).toContain("was not loaded");
    } finally {
      prepared[Symbol.dispose]();
    }
  });

  test("the user's own dotted names and groups are never blamed on a drop", async () => {
    const p = write(
      "config.json5",
      `{ plugins: ["./deploy/plugin.json5"],
         segments: { "my.clock": { template: "tick" } },
         root: { h: [{ kind: "group", name: "extra", label: "x", children: ["my.clock"] }] } }`,
    );
    const prepared = await prepareConfig(
      world,
      [homeLayer(p)],
      dir,
      [],
      instantOf(new Date()),
    );
    try {
      expect(prepared.config.segments["my.clock"]!.template).toBe("tick");
      expect(prepared.config.segments["groups.extra"]!.template).not.toContain(
        "plugin not loaded",
      );
    } finally {
      prepared[Symbol.dispose]();
    }
  });

  test("a misspelt name under a plugin that loaded is still a load error", async () => {
    write("deploy/plugin.json5", DEFINITION);
    const p = write(
      "config.json5",
      `{ plugins: ["./deploy/plugin.json5"], root: { h: ["plugins.deploy.statsu"] } }`,
    );
    expect(fatal(await renderConfig(world, p, dir))).toContain(
      `"plugins.deploy.statsu" does not match any segment plugin "plugins.deploy" declares — the plugin loaded from ${path.join(dir, "deploy", "plugin.json5")} declares: plugins.deploy.status (no settings)`,
    );
  });
});

test("the user's file retunes a plugin segment by field", async () => {
  write("deploy/plugin.json5", DEFINITION);
  write("deploy/state.json", `{ "env": "prod", "state": "live" }`);
  const p = write(
    "config.json5",
    `{ plugins: ["./deploy/plugin.json5"], segments: { "plugins.deploy.status": { bg: "error" } }, root: { h: ["plugins.deploy.status"] } }`,
  );
  const prepared = await prepareConfig(
    world,
    [homeLayer(p)],
    dir,
    [],
    instantOf(new Date()),
  );
  try {
    expect(prepared.config.segments["plugins.deploy.status"]).toMatchObject({
      bg: "error",
    });
    expect(
      prepared.config.segments["plugins.deploy.status"]!.template,
    ).toContain("⇪");
  } finally {
    prepared[Symbol.dispose]();
  }
});

test("a data file written after load, and replaced by rename, is read", async () => {
  const p = config();
  const clock = watchClock();
  const prepared = await prepareConfig(
    { ...world, clock },
    [homeLayer(p)],
    dir,
    [],
    instantOf(new Date()),
  );
  try {
    const read = () =>
      (
        prepared.store.readDocument("plugins.deploy.data") as {
          value?: { state?: string };
        }
      ).value?.state;
    const delivered = async (state: string) => {
      clock.sweep();
      await whenObserved(() => read() === state, `the store reading "${state}"`);
    };
    const data = path.join(dir, "deploy/state.json");
    fs.writeFileSync(data, `{ "state": "first" }`);
    await delivered("first");
    for (const state of ["second", "third"]) {
      fs.writeFileSync(`${data}.tmp`, `{ "state": "${state}" }`);
      fs.renameSync(`${data}.tmp`, data);
      await delivered(state);
    }
  } finally {
    prepared[Symbol.dispose]();
  }
});

test("a plugin whose names another layer already declares is dropped; the first copy stays", async () => {
  const p = config();
  write("deploy/state.json", `{ "env": "prod", "state": "live" }`);
  fs.writeFileSync(
    p,
    `{ plugins: ["./deploy/plugin.json5", "./deploy/plugin.json5"], root: { h: ["plugins.deploy.status"] } }`,
  );
  const prepared = await prepareConfig(
    world,
    [homeLayer(p)],
    dir,
    [],
    instantOf(new Date()),
  );
  try {
    expect(prepared.droppedPlugins.map((d) => d.reason).join()).toContain(
      `plugin "deploy" is already listed`,
    );
    expect(prepared.config.segments["plugins.deploy.status"]).toBeDefined();
  } finally {
    prepared[Symbol.dispose]();
  }
});

test("plugins must be a list of paths", async () => {
  const p = write("config.json5", `{ plugins: "./p.json5" }`);
  expect(fatal(await renderConfig(world, p, dir))).toContain(
    `"plugins" must be a list`,
  );
});

// [LAW:nothing-unseen] The daemon's load carries which plugins merged and which
// dropped — the record the daemon logs on every load.
test("the daemon's load records the plugins it merged and dropped", () => {
  const good = config();
  write("q/plugin.json5", `{ root: {} }`);
  fs.writeFileSync(
    good,
    `{ plugins: ["./deploy/plugin.json5", "./q/plugin.json5"], root: { h: ["plugins.deploy.status"] } }`,
  );
  const loaded = loadDiscovered(dir, dir, good, {
    region: SAMPLE_REGION,
    clock: systemTimekeeper,
    stateDir: stateDir(host),
    locations: locations(host),
    gates: bareGates(),
    sessionState: new SessionState(),
  });
  try {
    expect(loaded.state?.plugins.loaded).toEqual([
      {
        path: path.join(dir, "deploy/plugin.json5"),
        scope: "plugins",
        name: "deploy",
      },
    ]);
    expect(loaded.state?.plugins.dropped.map((d) => d.path)).toEqual([
      path.join(dir, "q/plugin.json5"),
    ]);
    expect(loaded.warnings.map(({ message }) => message).join("\n")).toContain("was not loaded");
  } finally {
    loaded.state?.registry.dispose();
  }
});

// Every key of a definition is optional, `data` included, and a definition may
// declare variables in a config's own vocabulary, named under the plugin.
describe("a plugin's own variables", () => {
  const HELLO = `{
    variables: {
      who: { kind: "literal", value: "world" },
      greeting: { kind: "template", template: "hello, {{ .plugins.hello.who }}" },
      open: { kind: "state", key: "open", default: "no" },
    },
    segments: {
      s: {
        template: "{{ .plugins.hello.greeting }} {{ .plugins.hello.s.n }} {{ .plugins.hello.s.out }} open={{ .plugins.hello.open }}",
        vars: {
          n: { kind: "literal", value: 7 },
          out: { kind: "shell", command: "printf ran", cache: { never: true } },
        },
      },
    },
  }`;
  const listing = (definition: string): string => {
    write("hello/plugin.json5", definition);
    return write(
      "config.json5",
      `{ plugins: ["./hello/plugin.json5"], root: { h: ["plugins.hello.s"] } }`,
    );
  };

  test("a definition without data loads, and declares no data variable", async () => {
    const p = listing(`{ segments: { s: { template: "no data here" } } }`);
    const { rendered, warnings } = clean(await renderConfig(world, p, dir));
    expect(rendered).toContain("no data here");
    expect(warnings).toEqual([]);
    const loaded = loadDiscovered(dir, dir, p, {
      region: SAMPLE_REGION,
      clock: systemTimekeeper,
      stateDir: stateDir(host),
      locations: locations(host),
      gates: bareGates(),
      sessionState: new SessionState(),
    });
    try {
      expect(loaded.state?.plugins.loaded).toEqual([
        {
          path: path.join(dir, "hello/plugin.json5"),
          scope: "plugins",
          name: "hello",
        },
      ]);
      expect(
        Object.keys(loaded.state!.config.variables).filter((v) =>
          v.startsWith("plugins.hello."),
        ),
      ).toEqual([]);
      expect(pluginLoadLine(loaded.layers, loaded.state!)).toContain(
        ` +${path.join(dir, "hello/plugin.json5")} data=none`,
      );
    } finally {
      loaded.state?.registry.dispose();
    }
  });

  test("an empty definition loads", async () => {
    write("hello/plugin.json5", `{}`);
    const p = write(
      "config.json5",
      `{ plugins: ["./hello/plugin.json5"], root: { h: ["model"] } }`,
    );
    expect(clean(await renderConfig(world, p, dir)).warnings).toEqual([]);
  });

  test("are named under the plugin, and its segment's vars of any kind load and draw", async () => {
    const p = listing(HELLO);
    const { rendered, warnings } = clean(await renderConfig(world, p, dir));
    expect(warnings).toEqual([]);
    expect(rendered).toContain("hello, world 7 ran open=no");
    const loaded = loadDiscovered(dir, dir, p, {
      region: SAMPLE_REGION,
      clock: systemTimekeeper,
      stateDir: stateDir(host),
      locations: locations(host),
      gates: bareGates(),
      sessionState: new SessionState(),
    });
    try {
      const vars = loaded.state!.config.variables;
      expect(
        Object.keys(vars).filter((v) => v.startsWith("plugins.hello.")),
      ).toEqual([
        "plugins.hello.who",
        "plugins.hello.greeting",
        "plugins.hello.open",
      ]);
      expect(vars.who).toBeUndefined();
      expect(vars.greeting).toBeUndefined();
      // A state variable's session key lives under the plugin as its name does.
      expect(vars["plugins.hello.open"]).toMatchObject({
        kind: "state",
        key: "plugins.hello.open",
      });
    } finally {
      loaded.state?.registry.dispose();
    }
  });

  test("a template reading one by its bare name is a drop", async () => {
    const p = listing(`{
      variables: { who: { kind: "literal", value: "world" } },
      segments: { s: { template: "{{ .who }}" } },
    }`);
    const message = fatal(await renderConfig(world, p, dir));
    expect(message).toContain(
      `plugin ${path.join(dir, "hello/plugin.json5")} was not loaded`,
    );
    expect(message).toContain("who");
  });

  // [LAW:nothing-unseen] The config-load event counts the variables the loaded
  // plugins declared: the data file is not one, a dropped plugin's are not.
  test("the daemon's load line counts them", () => {
    const p = listing(HELLO);
    write(
      "d/plugin.json5",
      `{ data: "./d.json", variables: { a: { kind: "literal", value: 1 } } }`,
    );
    write(
      "q/plugin.json5",
      `{ root: {}, variables: { b: { kind: "literal", value: 1 } } }`,
    );
    fs.writeFileSync(
      p,
      `{ plugins: ["./hello/plugin.json5", "./d/plugin.json5", "./q/plugin.json5"], root: { h: ["plugins.hello.s"] } }`,
    );
    const loaded = loadDiscovered(dir, dir, p, {
      region: SAMPLE_REGION,
      clock: systemTimekeeper,
      stateDir: stateDir(host),
      locations: locations(host),
      gates: bareGates(),
      sessionState: new SessionState(),
    });
    try {
      expect(pluginLoadLine(loaded.layers, loaded.state!)).toContain(
        " plugins loaded=2 sources=0 pluginVariables=4 dropped=1 ",
      );
    } finally {
      loaded.state?.registry.dispose();
    }
  });

  test("none declared counts zero", () => {
    const loaded = loadDiscovered(dir, dir, config(), {
      region: SAMPLE_REGION,
      clock: systemTimekeeper,
      stateDir: stateDir(host),
      locations: locations(host),
      gates: bareGates(),
      sessionState: new SessionState(),
    });
    try {
      expect(pluginLoadLine(loaded.layers, loaded.state!)).toContain(
        " pluginVariables=0 ",
      );
    } finally {
      loaded.state?.registry.dispose();
    }
  });
});

// brandon-plugins-ktag.5zv: a plugin an app installs by dropping a folder,
// with no config edit, under $XDG_DATA_HOME, an $XDG_DATA_DIRS entry, or a
// repo's own .cc-candybar/plugins.
describe("an installed plugin", () => {
  beforeEach(() => {
    runOn({
      XDG_DATA_HOME: path.join(dir, "data"),
      XDG_DATA_DIRS: path.join(dir, "share"),
    });
  });

  const install = (root: string, name: string, definition: string): string =>
    write(`${root}/cc-candybar/plugins/${name}/plugin.json5`, definition);
  // A repository's own plugin, in a repository the user approved.
  const repoInstall = (
    repo: string,
    name: string,
    definition: string,
  ): string => {
    const file = write(
      `${repo}/.cc-candybar/plugins/${name}/plugin.json5`,
      definition,
    );
    answerRepo(path.join(dir, repo));
    return file;
  };
  const placing = (seg: string) =>
    write("config.json5", `{ root: { h: ["${seg}"] } }`);

  function segmentsIn(projectDir: string): string[] {
    const loaded = loadDiscovered(projectDir, projectDir, undefined, {
      region: SAMPLE_REGION,
      clock: systemTimekeeper,
      stateDir: stateDir(host),
      locations: locations(host),
      gates: bareGates(),
      sessionState: new SessionState(),
    });
    try {
      if (loaded.state === null) throw new Error(loaded.error);
      return Object.keys(loaded.state.config.segments).filter((n) =>
        /^(plugins|repo)\./.test(n),
      );
    } finally {
      loaded.state?.registry.dispose();
    }
  }

  test("renders once a config places it, named by its folder", async () => {
    install("data", "deploy", DEFINITION);
    write(
      "data/cc-candybar/plugins/deploy/state.json",
      `{ "env": "prod", "state": "live" }`,
    );
    const { rendered, warnings } = clean(
      await renderConfig(world, placing("plugins.deploy.status"), dir),
    );
    expect(rendered).toContain("⇪ prod live");
    expect(warnings).toEqual([]);
  });

  test("an unplaced one is in the add-segment library and draws nothing", async () => {
    install("share", "deploy", DEFINITION);
    const prepared = await prepareConfig(
      world,
      [],
      dir,
      [],
      instantOf(new Date()),
    );
    try {
      const members = [...addableSegmentDomains(prepared.config).values()][0]!
        .members;
      expect(members).toContain("plugins.deploy.status");
    } finally {
      prepared[Symbol.dispose]();
    }
  });

  test("a repo-shipped plugin is there only in sessions rooted in that repo", async () => {
    repoInstall("a", "deploy", DEFINITION);
    fs.mkdirSync(path.join(dir, "b"));
    expect(segmentsIn(path.join(dir, "a"))).toEqual(["repo.deploy.status"]);
    expect(segmentsIn(path.join(dir, "b"))).toEqual([]);
  });

  const CHECKOUT_DEFINITION = `{ data: { checkout: ".lit/state.json" }, segments: { ticket: { template: '#{{ .plugins.lit.data.id }}' } } }`;

  test("one installed definition reads each checkout's own data, from its root", async () => {
    install("data", "lit", CHECKOUT_DEFINITION);
    fs.mkdirSync(path.join(dir, "a/.git"), { recursive: true });
    fs.mkdirSync(path.join(dir, "b/.git"), { recursive: true });
    write("a/.lit/state.json", `{ "id": "a-1" }`);
    write("b/.lit/state.json", `{ "id": "b-2" }`);
    fs.mkdirSync(path.join(dir, "a/deep/sub"), { recursive: true });
    const p = placing("plugins.lit.ticket");
    expect(
      clean(await renderConfig(world, p, path.join(dir, "a/deep/sub")))
        .rendered,
    ).toContain("#a-1");
    expect(
      clean(await renderConfig(world, p, path.join(dir, "b"))).rendered,
    ).toContain("#b-2");
  });

  // A worktree session's project is the main checkout it was opened from; its
  // working directory is the worktree, whose `.git` is a file. The data is the
  // worktree's own.
  test("a worktree session reads the worktree's data, not its project's", () => {
    install("data", "lit", CHECKOUT_DEFINITION);
    fs.mkdirSync(path.join(dir, "main/.git"), { recursive: true });
    write(
      "main/.claude/worktrees/w/.git",
      "gitdir: ../../../.git/worktrees/w\n",
    );
    const loaded = loadDiscovered(
      path.join(dir, "main"),
      path.join(dir, "main/.claude/worktrees/w"),
      placing("plugins.lit.ticket"),
      {
        region: SAMPLE_REGION,
        clock: systemTimekeeper,
        stateDir: stateDir(host),
        locations: locations(host),
        gates: bareGates(),
        sessionState: new SessionState(),
      },
    );
    try {
      expect(loaded.error).toBeNull();
      const data = path.join(dir, "main/.claude/worktrees/w/.lit/state.json");
      // The definition loads alike in every directory: the path stays relative
      // in the config and is joined to the state's checkout.
      expect(loaded.state?.config.variables["plugins.lit.data"]).toMatchObject({
        path: { checkout: ".lit/state.json" },
      });
      expect(loaded.state?.at.checkout).toEqual({
        root: path.join(dir, "main/.claude/worktrees/w"),
        git: true,
      });
      // [LAW:nothing-unseen] The daemon's load line names the file it read,
      // and the checkout it resolved against.
      const line = pluginLoadLine(loaded.layers, loaded.state!);
      expect(line).toMatch(/ checkout=git:\S+ /);
      expect(line).toContain(
        ` +${path.join(dir, "data/cc-candybar/plugins/lit/plugin.json5")} data=${data}`,
      );
      expect(line).toContain(
        ` checkout=git:${path.join(dir, "main/.claude/worktrees/w")} `,
      );
    } finally {
      loaded.state?.registry.dispose();
    }
  });

  // [LAW:one-source-of-truth] A state is kept across a reload only where it
  // would be built alike: the same load in the same place. The same files in a
  // checkout that moved build anew, and that build joins the new root.
  test("a reload keeps the state for the same checkout and rebuilds it for a moved one", () => {
    install("data", "lit", CHECKOUT_DEFINITION);
    fs.mkdirSync(path.join(dir, "main/.git"), { recursive: true });
    const main = path.join(dir, "main");
    const deps = {
      region: SAMPLE_REGION,
      clock: systemTimekeeper,
      locations: locations(host),
      gates: bareGates(),
      sessionState: new SessionState(),
    };
    const loaded = loadDiscovered(main, main, placing("plugins.lit.ticket"), {
      ...deps,
      stateDir: stateDir(host),
    });
    const served = loaded.state!;
    const loads = new LoadTable(deps);
    const again = loadOrigin(
      main,
      revisionOf(loaded.snapshot),
      deps,
      served,
      loads,
    );
    const moved = loadOrigin(
      main,
      revisionOf({
        ...loaded.snapshot,
        checkout: { root: path.join(dir, "elsewhere"), git: true },
      }),
      deps,
      served,
      loads,
    );
    try {
      expect(again).toMatchObject({ kind: "kept", state: served });
      expect(moved.kind).toBe("built");
      expect(moved.state?.at.checkout?.root).toBe(path.join(dir, "elsewhere"));
      expect(pluginLoadLine(moved.layers, moved.state!)).toContain(
        ` data=${path.join(dir, "elsewhere/.lit/state.json")}`,
      );
    } finally {
      served.registry.dispose();
      moved.state?.registry.dispose();
    }
  });

  // [LAW:no-silent-failure] Where discovery could not read the checkout (its
  // notice is on the bar), a checkout-relative path names no file: its
  // variable fails to declare, saying why, and no other file is read in its
  // place.
  test("with no checkout root, a { checkout } data variable fails to declare, naming why, and its segment draws the error", () => {
    install("data", "lit", CHECKOUT_DEFINITION);
    fs.mkdirSync(path.join(dir, "main/.git"), { recursive: true });
    const main = path.join(dir, "main");
    const deps = {
      region: SAMPLE_REGION,
      clock: systemTimekeeper,
      locations: locations(host),
      gates: bareGates(),
      sessionState: new SessionState(),
    };
    const { snapshot } = loadDiscovered(
      main,
      main,
      placing("plugins.lit.ticket"),
      { ...deps, stateDir: stateDir(host) },
    );
    const unread = loadOrigin(
      main,
      revisionOf({ ...snapshot, checkout: null }),
      deps,
      null,
      new LoadTable(deps),
    );
    try {
      expect(unread.error).toBeNull();
      expect(unread.warnings).toContainEqual(
        expect.objectContaining({
          message: expect.stringMatching(
            /^Variable "plugins\.lit\.data": .*has no usable checkout root/,
          ),
        }),
      );
      expect(pluginLoadLine(unread.layers, unread.state!)).toContain(
        " checkout=- ",
      );
      // The plugin stays placed, and its segment draws as any segment over a
      // variable that failed to declare.
      const view = openView(unread.state!, viewFacts(main, "s"), {
        source: SOURCES_NOTHING,
        changed: () => {},
        log: () => {},
        whole: () => ({
          config: wholeBar(unread.state!.config),
          authoredRoots: unread.state!.authoredRoots,
        }),
      });
      try {
        const s = unread.state!;
        expect(textOf(
          drawPayload(
            s.config,
            s.compiled,
            view.store,
            view.registry,
            { session_id: "s", project_dir: main },
            instantOf(new Date()),
            {
              endcaps: "powerline",
              colorCompatibility: "truecolor",
              wrap: true,
              padding: 1,
              width: 200,
            },
          ).frame,
        )).toContain(
          `⚠ plugins.lit.ticket: field "plugins.lit.data.id" not found`,
        );
      } finally {
        view.dispose();
      }
    } finally {
      unread.state?.registry.dispose();
    }
  });

  // A `{ checkout }` data path is joined where its variable is declared, so
  // one set of config files loads once for every directory of a repo: every
  // worktree shares one load and one compile, and each still renders its own
  // checkout's data.
  test("worktrees share one load and one compile, and each renders its own checkout's data", async () => {
    install("data", "lit", CHECKOUT_DEFINITION);
    fs.mkdirSync(path.join(dir, "main/.git"), { recursive: true });
    write(
      "main/.claude/worktrees/w/.git",
      "gitdir: ../../../.git/worktrees/w\n",
    );
    write("main/.lit/state.json", `{ "id": "main-1" }`);
    write("main/.claude/worktrees/w/.lit/state.json", `{ "id": "w-2" }`);
    fs.mkdirSync(path.join(dir, "main/src"), { recursive: true });
    const p = placing("plugins.lit.ticket");
    const watchers = new WatcherRegistry({
      watchDirectory: manualDirectoryWatches().open,
      clock: systemTimekeeper,
      counters: {
        watchersOpened: 0,
        watchersClosed: 0,
        watchRefusals: 0,
        watchErrors: 0,
        dirWatchesOpened: 0,
        dirWatchesClosed: 0,
      },
      logger: () => {},
    });
    const cache = new DiscoveringCache(
      {
        region: SAMPLE_REGION,
        editRevision: () => null,
        clock: systemTimekeeper,
        stateDir: stateDir(host),
        locations: locations(host),
        gates: bareGates(),
        sessionState: new SessionState(),
        watchers,
        source: SOURCES_NOTHING,
      },
      { observers: QUIET_OBSERVERS, budgetBytes: renderCacheBudget(memoryLimitBytes({})) },
    );
    // The runs each view's sources name, held as the host holds a session's.
    const ledger = new RefreshLedger();
    const sourceRuns = new SourceRuns({
      ledger,
      watchers,
      launcher: processLauncher,
      clock: systemTimekeeper,
    });
    try {
      const main = path.join(dir, "main");
      const cwds = [
        main,
        path.join(main, ".claude/worktrees/w"),
        path.join(main, "src"),
      ];
      const states = cwds.map(
        (cwd) => cache.getOrCreate(originOf(main, cwd, p)).state,
      );
      expect(states.map((s) => s.at.checkout?.root)).toEqual([
        main,
        path.join(main, ".claude/worktrees/w"),
        main,
      ]);
      expect(states[1]!.load).toBe(states[0]!.load);
      expect(states[2]!.config).toBe(states[0]!.config);
      expect(cache.stats).toMatchObject({ size: 3, compiles: 1, loads: 1 });
      const drawn = await Promise.all(
        cwds.map(async (cwd, i) => {
          // Each through a session's view of its entry, as the daemon draws.
          using reference = cache.referenceSession(
            originOf(main, cwd, p),
            viewFacts(cwd, `s${i}`),
          );
          const s = reference.state;
          expect(s).toBe(states[i]);
          const runs = collectedRuns(
            { sourceRuns, ledger },
            reference.view.registry,
            TEST_ENVIRONMENT,
          );
          try {
            expect(await runs.settled(AbortSignal.timeout(5000))).toEqual([]);
            return textOf(
              drawPayload(
                s.config,
                s.compiled,
                reference.view.store,
                reference.view.registry,
                { session_id: `s${i}`, project_dir: main },
                instantOf(new Date()),
                {
                  endcaps: "powerline",
                  colorCompatibility: "truecolor",
                  wrap: true,
                  padding: 1,
                  width: 200,
                },
                undefined,
                runs.readings,
              ).frame,
            );
          } finally {
            runs.close();
          }
        }),
      );
      expect(drawn[0]).toContain("#main-1");
      expect(drawn[1]).toContain("#w-2");
      expect(drawn[2]).toContain("#main-1");
    } finally {
      cache.close();
      sourceRuns.close();
      watchers.closeAll();
    }
  });

  test("a working directory in no checkout is its own root", async () => {
    install("data", "lit", CHECKOUT_DEFINITION);
    write("loose/.lit/state.json", `{ "id": "l-3" }`);
    const p = placing("plugins.lit.ticket");
    expect(
      clean(await renderConfig(world, p, path.join(dir, "loose"))).rendered,
    ).toContain("#l-3");
  });

  // A `.git` appearing above a directory moves the checkout its data
  // resolves against, and the next load reads the new one.
  test("a checkout created above a directory moves its data on the next load", () => {
    install("data", "lit", CHECKOUT_DEFINITION);
    fs.mkdirSync(path.join(dir, "outer/inner"), { recursive: true });
    const p = placing("plugins.lit.ticket");
    const load = (): string => {
      const loaded = loadDiscovered(dir, path.join(dir, "outer/inner"), p, {
        region: SAMPLE_REGION,
        clock: systemTimekeeper,
        stateDir: stateDir(host),
        locations: locations(host),
        gates: bareGates(),
        sessionState: new SessionState(),
      });
      loaded.state?.registry.dispose();
      return pluginLoadLine(loaded.layers, loaded.state!);
    };
    const before = load();
    expect(before).toContain(` checkout=dir:${path.join(dir, "outer/inner")} `);
    expect(before).toContain(
      ` data=${path.join(dir, "outer/inner/.lit/state.json")}`,
    );
    fs.mkdirSync(path.join(dir, "outer/.git"));
    const after = load();
    expect(after).toContain(` checkout=git:${path.join(dir, "outer")} `);
    expect(after).toContain(` data=${path.join(dir, "outer/.lit/state.json")}`);
  });

  test("a nearer root replaces a farther one's plugin of the same name, whole", async () => {
    install(
      "share",
      "deploy",
      `{ data: "./d.json", segments: { status: { template: "machine" }, extra: { template: "x" } } }`,
    );
    install(
      "data",
      "deploy",
      `{ data: "./d.json", segments: { status: { template: "user" } } }`,
    );
    expect(
      clean(await renderConfig(world, placing("plugins.deploy.status"), dir))
        .rendered,
    ).toContain("user");
    expect(segmentsIn(dir)).toEqual(["plugins.deploy.status"]);
  });

  test("a repo's plugin of an installed one's name loads beside it, under repo.", async () => {
    install(
      "data",
      "deploy",
      `{ data: "./d.json", segments: { status: { template: "user" } } }`,
    );
    repoInstall(
      "repo",
      "deploy",
      `{ data: "./d.json", segments: { status: { template: "mine-repo" } } }`,
    );
    const repo = path.join(dir, "repo");
    expect(segmentsIn(repo)).toEqual([
      "plugins.deploy.status",
      "repo.deploy.status",
    ]);
    expect(
      clean(await renderConfig(world, placing("plugins.deploy.status"), repo))
        .rendered,
    ).toContain("user");
    expect(
      clean(await renderConfig(world, placing("repo.deploy.status"), repo))
        .rendered,
    ).toContain("mine-repo");
  });

  // A home config used in every session: a placement under a plugin this
  // session lacks draws nothing and is no error; one under a plugin it has
  // names the file that won and what it declares.
  const home = (...segs: string[]) =>
    write(
      "config.json5",
      `{ segments: { mine: { template: "MINE" } }, root: { h: ["mine", ${segs.map((s) => JSON.stringify(s)).join(", ")}] } }`,
    );

  test("a repo's cell placed by a home config draws nothing outside that repo, and is no error", async () => {
    repoInstall(
      "repo",
      "lit",
      `{ segments: { ticket: { template: "TICKET" } } }`,
    );
    fs.mkdirSync(path.join(dir, "elsewhere"));
    const p = home("repo.lit.ticket");
    expect(
      clean(await renderConfig(world, p, path.join(dir, "repo"))).rendered,
    ).toContain("TICKET");
    const outside = clean(
      await renderConfig(world, p, path.join(dir, "elsewhere")),
    );
    expect(outside.rendered).toContain("MINE");
    expect(outside.rendered).not.toContain("TICKET");
    expect(outside.warnings).toEqual([]);
  });

  test("a repo's cell in a repo the user has not approved draws nothing, and is no error", async () => {
    write(
      "unasked/.cc-candybar/plugins/lit/plugin.json5",
      `{ segments: { ticket: { template: "TICKET" } } }`,
    );
    const { rendered } = clean(
      await renderConfig(
        world,
        home("repo.lit.ticket"),
        path.join(dir, "unasked"),
      ),
    );
    expect(rendered).toContain("MINE");
    expect(rendered).not.toContain("TICKET");
  });

  test("a cell of a plugin that is not installed draws nothing, and is no error", async () => {
    const { rendered, warnings } = clean(
      await renderConfig(world, home("plugins.deploy.ticket"), dir),
    );
    expect(rendered).toContain("MINE");
    expect(warnings).toEqual([]);
  });

  test("an insert cell of an absent plugin is neither drawn nor reported", async () => {
    const p = write(
      "config.json5",
      `{ segments: { mine: { template: "MINE" } }, root: { h: ["mine"] }, insert: [{ seg: "repo.lit.ticket", after: "mine" }] }`,
    );
    const { rendered, warnings } = clean(await renderConfig(world, p, dir));
    expect(rendered).toContain("MINE");
    expect(warnings).toEqual([]);
  });

  test("a name a present plugin does not declare names the file that won, and what it declares", async () => {
    install("share", "deploy", `{ segments: { status: { template: "far" } } }`);
    const won = install(
      "data",
      "deploy",
      `{ segments: { status: { template: "s", settings: { compact: { label: "c", domain: "bool", default: false }, wide: { label: "w", domain: "bool", default: true } } }, phase: { template: "p" } } }`,
    );
    const message = fatal(
      await renderConfig(world, home("plugins.deploy.statsu"), dir),
    );
    expect(message).toContain(
      `root entry "plugins.deploy.statsu" does not match any segment plugin "plugins.deploy" declares — the plugin loaded from ${won} declares: plugins.deploy.phase (no settings), plugins.deploy.status (settings: compact, wide)`,
    );
    expect(message).not.toContain(path.join(dir, "share"));
  });

  test("an action resetting an installed theme's default loads, one naming a theme nothing installs drops", async () => {
    const reset = (theme: string) =>
      `{ actions: { shade: { reset: "themeDefaults.${theme}.shade" } }, segments: { status: { template: '{{ action "self.shade" "[reset]" }}' } } }`;
    install("data", "good", reset("nord"));
    install("data", "bad", reset("no-such-theme"));
    const p = write(
      "config.json5",
      `{ root: { h: ["plugins.good.status", "plugins.bad.status"] } }`,
    );
    const shown = fatal(await renderConfig(world, p, dir));
    expect(shown).toContain(
      `plugin ${path.join(dir, "data/cc-candybar/plugins/bad/plugin.json5")} was not loaded`,
    );
    expect(shown).toContain(
      'names theme "no-such-theme" which is not installed',
    );
    expect(shown).not.toContain(
      `plugin ${path.join(dir, "data/cc-candybar/plugins/good/plugin.json5")} was not loaded`,
    );
  });

  test("a plugin the config lists replaces an installed one of its name", async () => {
    install(
      "data",
      "deploy",
      `{ data: "./d.json", segments: { status: { template: "installed" } } }`,
    );
    write(
      "deploy/plugin.json5",
      `{ data: "./d.json", segments: { status: { template: "listed" } } }`,
    );
    const p = write(
      "config.json5",
      `{ plugins: ["./deploy/plugin.json5"], root: { h: ["plugins.deploy.status"] } }`,
    );
    const { rendered } = clean(await renderConfig(world, p, dir));
    expect(rendered).toContain("listed");
    expect(rendered).not.toContain("installed");
  });

  test("a replacement that breaks a lower layer's reference into the name it replaces drops alone", async () => {
    install(
      "data",
      "deploy",
      `{ data: "./d.json", actions: { go: { set: "k", to: "1" } }, segments: { status: { template: "installed" } } }`,
    );
    const user = write(
      "user.json5",
      `{ segments: { mine: { template: '{{ action "plugins.deploy.go" "go" }}' } } }`,
    );
    write(
      "repo/deploy/plugin.json5",
      `{ data: "./d.json", segments: { status: { template: "listed" } } }`,
    );
    const project = write(
      "repo/config.json5",
      `{ plugins: ["./deploy/plugin.json5"], root: { h: ["mine", "plugins.deploy.status"] } }`,
    );
    const warnings: string[] = [];
    const prepared = await prepareConfig(
      world,
      [user, project].map(homeLayer),
      dir,
      warnings,
      instantOf(new Date()),
    );
    try {
      expect(warnings.join("\n")).toContain(
        `references unknown action "plugins.deploy.go"`,
      );
    } finally {
      prepared[Symbol.dispose]();
    }
  });

  test("a lower layer's undeclared placement is not blamed on a replacement joining it", async () => {
    install(
      "data",
      "deploy",
      `{ data: "./d.json", segments: { status: { template: "installed" } } }`,
    );
    const user = write("user.json5", `{ root: { h: ["gti"] } }`);
    write(
      "repo/deploy/plugin.json5",
      `{ data: "./d.json", segments: { status: { template: "listed" } } }`,
    );
    const project = write(
      "repo/config.json5",
      `{ plugins: ["./deploy/plugin.json5"] }`,
    );
    const warnings: string[] = [];
    using prepared = await prepareConfig(
      world,
      [user, project].map(homeLayer),
      dir,
      warnings,
      instantOf(new Date()),
    );
    expect(prepared.droppedPlacements).toEqual([
      expect.stringMatching(
        /user\.json5[\s\S]*"gti" does not match any declared segment/,
      ),
    ]);
    expect(prepared.droppedPlugins).toEqual([]);
    expect(warnings.join("\n")).not.toContain("was not loaded");
  });

  test("a cycle the layer already held is not blamed on a plugin joining it", async () => {
    const user = write(
      "user.json5",
      `{ variables: { a: { kind: "template", template: "{{ .b }}" }, b: { kind: "template", template: "{{ .a }}" } } }`,
    );
    write(
      "repo/deploy/plugin.json5",
      `{ data: "./d.json", segments: { status: { template: "x" } } }`,
    );
    const project = write(
      "repo/config.json5",
      `{ plugins: ["./deploy/plugin.json5"] }`,
    );
    const warnings: string[] = [];
    await expect(
      prepareConfig(
        world,
        [user, project].map(homeLayer),
        dir,
        warnings,
        instantOf(new Date()),
      ),
    ).rejects.toThrow("Dependency cycle");
    expect(warnings.join("\n")).not.toContain("was not loaded");
  });

  test("a broken one leaves the config rendering; every reference into it is ⚠ naming the drop", async () => {
    install(
      "data",
      "lit",
      `{ data: "./d.json", segments: { ticket: { template: "{{ if }}" } } }`,
    );
    const p = write(
      "config.json5",
      `{
        segments: {
          mine: { template: "mine-here" },
          reads: { template: '{{ .plugins.lit.data.id }}' },
          binds: { template: '{{ action "plugins.lit.open" "go" }}' },
        },
        root: { h: ["mine", "reads", "binds", "plugins.lit.ticket"] },
      }`,
    );
    const message = fatal(await renderConfig(world, p, dir));
    const notice = `plugin ${path.join(dir, "data/cc-candybar/plugins/lit/plugin.json5")} was not loaded`;
    expect(message).toContain(`segment "reads"`);
    expect(message).toContain(`segment "binds"`);
    expect(message).not.toContain(`segment "mine"`);
    for (const line of message
      .split("\n")
      .filter((l) => /segment "(reads|binds)"/.test(l))) {
      expect(line).toContain(notice);
    }
    const prepared = await prepareConfig(
      world,
      [homeLayer(p)],
      dir,
      [],
      instantOf(new Date()),
    );
    try {
      expect(
        prepared.config.segments["plugins.lit.ticket"]!.template,
      ).toContain(notice);
    } finally {
      prepared[Symbol.dispose]();
    }
  });

  test("a folder holding no definition is a drop naming its path, once a config reaches it", async () => {
    fs.mkdirSync(path.join(dir, "data/cc-candybar/plugins/empty"), {
      recursive: true,
    });
    const notice = `plugin ${path.join(dir, "data/cc-candybar/plugins/empty/plugin.json5")} was not loaded`;
    const message = fatal(
      await renderConfig(world, placing("plugins.empty.s"), dir),
    );
    expect(message).toContain(notice);
  });

  test("an insert cell placing a broken one's segment reaches the drop as a tree placement does: ⚠ naming it", async () => {
    install(
      "data",
      "lit",
      `{ data: "./d.json", segments: { ticket: { template: "{{ if }}" } } }`,
    );
    const p = write(
      "config.json5",
      `{ segments: { mine: { template: "mine-here" } }, root: { h: ["mine"] }, insert: [{ seg: "plugins.lit.ticket", after: "mine" }] }`,
    );
    const notice = `plugin ${path.join(dir, "data/cc-candybar/plugins/lit/plugin.json5")} was not loaded`;
    const message = fatal(await renderConfig(world, p, dir));
    expect(message).toContain(notice);
    const prepared = await prepareConfig(
      world,
      [homeLayer(p)],
      dir,
      [],
      instantOf(new Date()),
    );
    try {
      expect(prepared.droppedPlugins).toHaveLength(1);
      expect(
        prepared.config.segments["plugins.lit.ticket"]!.template,
      ).toContain(notice);
    } finally {
      prepared[Symbol.dispose]();
    }
  });

  test("an insert cell anchored on an absent plugin's cell is absent with it: not drawn, no ⚠", async () => {
    const p = write(
      "config.json5",
      `{ segments: { mine: { template: "MINE" }, two: { template: "TWO" } }, root: { h: ["mine", "repo.lit.ticket"] }, insert: [{ seg: "two", after: "repo.lit.ticket" }] }`,
    );
    const { rendered, warnings } = clean(await renderConfig(world, p, dir));
    expect(rendered).toContain("MINE");
    expect(rendered).not.toContain("TWO");
    expect(rendered).not.toContain("⚠");
    expect(warnings).toEqual([]);
  });

  test("an insert cell anchored on an absent plugin's placement by its id is absent with it", async () => {
    const p = write(
      "config.json5",
      `{ segments: { mine: { template: "MINE" }, two: { template: "TWO" } }, root: { h: ["mine", { seg: "repo.lit.ticket", id: "ticket" }] }, insert: [{ seg: "two", after: "ticket" }] }`,
    );
    const { rendered, warnings } = clean(await renderConfig(world, p, dir));
    expect(rendered).toContain("MINE");
    expect(rendered).not.toContain("TWO");
    expect(rendered).not.toContain("⚠");
    expect(warnings).toEqual([]);
  });

  test("an insert cell anchored on a cell that is itself absent is absent with it", async () => {
    const p = write(
      "config.json5",
      `{ segments: { mine: { template: "MINE" }, two: { template: "TWO" }, three: { template: "THREE" } }, root: { h: ["mine", "repo.lit.ticket"] }, insert: [{ seg: "two", after: "repo.lit.ticket" }, { seg: "three", after: "two" }] }`,
    );
    const { rendered, warnings } = clean(await renderConfig(world, p, dir));
    expect(rendered).toContain("MINE");
    expect(rendered).not.toContain("THREE");
    expect(rendered).not.toContain("⚠");
    expect(warnings).toEqual([]);
  });

  test("an insert cell naming nothing is reported though its anchor's plugin is absent", async () => {
    const p = write(
      "config.json5",
      `{ segments: { mine: { template: "MINE" } }, root: { h: ["mine", "repo.lit.ticket"] }, insert: [{ seg: "nope", after: "repo.lit.ticket" }] }`,
    );
    expect(fatal(await renderConfig(world, p, dir))).toContain(
      `"nope" does not match any declared segment`,
    );
  });

  test("the settings menu's anchor is refused as an insert cell", async () => {
    const p = write(
      "config.json5",
      `{ segments: { mine: { template: "MINE" } }, root: { h: ["mine"] }, insert: [{ seg: "${SETTINGS_ANCHOR}", after: "mine" }] }`,
    );
    expect(fatal(await renderConfig(world, p, dir))).toContain(
      `an insert cell places a segment, and "${SETTINGS_ANCHOR}" is the bar's own chrome`,
    );
  });

  // Nobody asked for a plugin nothing places: a broken one a package manager
  // dropped is no config's problem.
  test("a broken one nothing reaches is no warning and passes check", async () => {
    install(
      "share",
      "foo",
      `{ data: "./d.json", segments: { s: { template: "{{ if }}" } } }`,
    );
    const warnings: string[] = [];
    const prepared = await prepareConfig(
      world,
      [],
      dir,
      warnings,
      instantOf(new Date()),
    );
    try {
      expect(prepared.droppedPlugins).toEqual([]);
      expect(warnings).toEqual([]);
    } finally {
      prepared[Symbol.dispose]();
    }
    const p = write(
      "config.json5",
      `{ segments: { mine: { template: "mine" } }, root: { h: ["mine"] } }`,
    );
    expect(clean(await renderConfig(world, p, dir)).warnings).toEqual([]);
  });

  test("a call to a dropped plugin's helper is ⚠ naming the drop", async () => {
    install(
      "data",
      "deploy",
      `{ data: "./d.json", segments: { s: { template: "{{ if }}" } }, helpers: { state: "x" } }`,
    );
    const p = write(
      "config.json5",
      `{ segments: { calls: { template: '{{ template "plugins.deploy.state" .session }}' } }, root: { h: ["calls"] } }`,
    );
    const message = fatal(await renderConfig(world, p, dir));
    const line = message.split("\n").find((l) => l.includes(`segment "calls"`));
    expect(line).toContain(
      `plugin ${path.join(dir, "data/cc-candybar/plugins/deploy/plugin.json5")} was not loaded`,
    );
  });

  test("a dot-folder is never a plugin", async () => {
    fs.mkdirSync(path.join(dir, "repo/.cc-candybar/plugins/.git"), {
      recursive: true,
    });
    const warnings: string[] = [];
    const prepared = await prepareConfig(
      world,
      [],
      path.join(dir, "repo"),
      warnings,
      instantOf(new Date()),
    );
    try {
      expect(prepared.droppedPlugins).toEqual([]);
      expect(warnings).toEqual([]);
    } finally {
      prepared[Symbol.dispose]();
    }
  });

  test("a folder whose name is no plugin's stands in for the names nothing owns", async () => {
    install(
      "data",
      "my-plugin",
      `{ data: "./d.json", segments: { s: { template: "x" } } }`,
    );
    const message = fatal(
      await renderConfig(world, placing("plugins.myplugin.s"), dir),
    );
    expect(message).toContain(`its folder "my-plugin" is not a plugin name`);
    expect(message).not.toContain("unknown segment");
  });

  test("the daemon's load reports only the definition that renders of a replaced name", () => {
    install(
      "data",
      "deploy",
      `{ data: "./d.json", segments: { status: { template: "installed" } } }`,
    );
    write(
      "deploy/plugin.json5",
      `{ data: "./d.json", segments: { status: { template: "listed" } } }`,
    );
    const p = write(
      "config.json5",
      `{ plugins: ["./deploy/plugin.json5"], root: { h: ["plugins.deploy.status"] } }`,
    );
    const loaded = loadDiscovered(dir, dir, p, {
      region: SAMPLE_REGION,
      clock: systemTimekeeper,
      stateDir: stateDir(host),
      locations: locations(host),
      gates: bareGates(),
      sessionState: new SessionState(),
    });
    try {
      expect(loaded.state?.plugins.loaded).toEqual([
        {
          path: path.join(dir, "deploy/plugin.json5"),
          scope: "plugins",
          name: "deploy",
        },
      ]);
    } finally {
      loaded.state?.registry.dispose();
    }
  });

  // A config that fails its first load still renders the seeded default; the
  // seed searches the entry's repo, so the plugin that would fix it reloads.
  test("a failed first load still watches the repo's plugin root", async () => {
    const reloads = new ReloadSignal();
    const watchers = new WatcherRegistry({
      watchDirectory: manualDirectoryWatches().open,
      clock: reloads.clock,
      counters: {
        watchersOpened: 0,
        watchersClosed: 0,
        watchRefusals: 0,
        watchErrors: 0,
        dirWatchesOpened: 0,
        dirWatchesClosed: 0,
      },
      logger: () => {},
    });
    const cache = new DiscoveringCache(
      {
        region: SAMPLE_REGION,
        editRevision: () => null,
        clock: systemTimekeeper,
        stateDir: stateDir(host),
        locations: locations(host),
        gates: bareGates(),
        sessionState: new SessionState(),
        watchers,
        source: SOURCES_NOTHING,
      },
      {
        budgetBytes: renderCacheBudget(memoryLimitBytes({})),
        observers: reloads.observers,
      },
    );
    try {
      const repo = path.join(dir, "repo");
      fs.mkdirSync(repo);
      answerRepo(repo);
      const p = write(
        "config.json5",
        `{ segments: { s: { template: "{{ .plugins.lit.nope }}" } }, root: { h: ["s"] } }`,
      );
      const entry = cache.getOrCreate(originOf(repo, repo, p));
      expect(entry.lastError).not.toBeNull();
      // A plugin dropped in the repo's root moves the origin's config.
      const dropped = path.join(repo, ".cc-candybar/plugins/lit/plugin.json5");
      await reloads.after(entry, () => {
        fs.mkdirSync(path.dirname(dropped), { recursive: true });
        fs.writeFileSync(dropped, `{ segments: { nope: { template: "x" } } }`);
      });
      expect(
        cache
          .getOrCreate(originOf(repo, repo, p))
          .revision.snapshot.plugins.map((d) => d.path),
      ).toContain(dropped);
    } finally {
      cache.close();
      watchers.closeAll();
    }
  });
  test("a `do` member naming a dropped plugin's action stands in", async () => {
    install(
      "data",
      "lit",
      `{ data: "./d.json", segments: { s: { template: "{{ if }}" } }, actions: { open: { copy: "x" } } }`,
    );
    const p = write(
      "config.json5",
      `{ actions: { mark: { set: "m", to: "1" }, both: { do: ["mark", "plugins.lit.open"] } }, variables: { m: { kind: "state", key: "m", default: "0" } }, segments: { b: { template: '{{ action "both" "go" }}' } }, root: { h: ["b"] } }`,
    );
    const prepared = await prepareConfig(
      world,
      [homeLayer(p)],
      dir,
      [],
      instantOf(new Date()),
    );
    try {
      expect(prepared.config.actions["plugins.lit.open"]).toBeDefined();
      expect(prepared.droppedPlugins.map((d) => [d.scope, d.name])).toEqual([
        ["plugins", "lit"],
      ]);
    } finally {
      prepared[Symbol.dispose]();
    }
  });

  test("a nearer layer's placement widens the stand-in's settings", async () => {
    install(
      "data",
      "lit",
      `{ data: "./d.json", segments: { s: { template: "{{ if }}" } } }`,
    );
    const user = write(
      "user.json5",
      `{ root: { h: [{ seg: "plugins.lit.s", settings: { a: true } }] } }`,
    );
    const project = write(
      "project.json5",
      `{ root: { h: [{ seg: "plugins.lit.s", settings: { b: 3 } }] } }`,
    );
    const prepared = await prepareConfig(
      world,
      [user, project].map(homeLayer),
      dir,
      [],
      instantOf(new Date()),
    );
    try {
      expect(
        Object.keys(prepared.config.segments["plugins.lit.s"]!.settings ?? {}),
      ).toContain("b");
    } finally {
      prepared[Symbol.dispose]();
    }
  });

  test("a listed plugin that drops reports nothing rendering in place of the installed one it replaced", () => {
    install(
      "data",
      "deploy",
      `{ data: "./d.json", segments: { status: { template: "installed" } } }`,
    );
    write(
      "deploy/plugin.json5",
      `{ data: "./d.json", segments: { status: { template: "{{ if }}" } } }`,
    );
    const p = write(
      "config.json5",
      `{ plugins: ["./deploy/plugin.json5"], root: { h: ["plugins.deploy.status"] } }`,
    );
    const loaded = loadDiscovered(dir, dir, p, {
      region: SAMPLE_REGION,
      clock: systemTimekeeper,
      stateDir: stateDir(host),
      locations: locations(host),
      gates: bareGates(),
      sessionState: new SessionState(),
    });
    try {
      expect(loaded.state?.plugins.loaded).toEqual([]);
    } finally {
      loaded.state?.registry.dispose();
    }
  });

  test("an unnamed drop listed by a lower layer stands in for an upper layer's placement", async () => {
    write("a.b/plugin.json5", `{ data: "./d.json", segments: {} }`);
    const user = write("user.json5", `{ plugins: ["./a.b/plugin.json5"] }`);
    const project = write(
      "project.json5",
      `{ root: { h: ["plugins.zzz.s"] } }`,
    );
    const prepared = await prepareConfig(
      world,
      [user, project].map(homeLayer),
      dir,
      [],
      instantOf(new Date()),
    );
    try {
      expect(prepared.config.segments["plugins.zzz.s"]!.template).toContain(
        `its folder \\"a.b\\" is not a plugin name`,
      );
    } finally {
      prepared[Symbol.dispose]();
    }
  });

  test.each(["../escape.json", "/abs/data.json", "~/data.json", ".", "a/.."])(
    "data.checkout %s is refused, naming the fix",
    async (rel) => {
      write("x/plugin.json5", `{ data: { checkout: "${rel}" }, segments: {} }`);
      const p = write("config.json5", `{ plugins: ["./x/plugin.json5"] }`);
      expect(fatal(await renderConfig(world, p, dir))).toContain(
        "must be a path inside the checkout",
      );
    },
  );

  test("data: { project }, the field's spelling before { checkout }, is refused pointing at checkout", async () => {
    write(
      "x/plugin.json5",
      `{ data: { project: ".lit/candybar.json" }, segments: {} }`,
    );
    const p = write("config.json5", `{ plugins: ["./x/plugin.json5"] }`);
    expect(fatal(await renderConfig(world, p, dir))).toContain(
      "data: { project } is now data: { checkout }",
    );
  });

  test("a file directly in a root is a drop naming where it belongs; a dot-file is nothing", async () => {
    write("data/cc-candybar/plugins/deploy.json5", "{}");
    write("data/cc-candybar/plugins/.DS_Store", "");
    const message = fatal(
      await renderConfig(world, placing("plugins.deploy.s"), dir),
    );
    expect(message).toContain(
      `move this file to ${path.join(dir, "data/cc-candybar/plugins/<name>/plugin.json5")}`,
    );
    expect(message).not.toContain(".DS_Store");
  });

  test("a drop is reached by its definition, not by its notice", () => {
    const def = install(
      "data",
      "lit",
      `{ data: "./d.json", segments: { s: { template: "{{ if }}" } } }`,
    );
    const p = placing("plugins.lit.s");
    const loaded = loadDiscovered(dir, dir, p, {
      region: SAMPLE_REGION,
      clock: systemTimekeeper,
      stateDir: stateDir(host),
      locations: locations(host),
      gates: bareGates(),
      sessionState: new SessionState(),
    });
    try {
      expect([...(loaded.state?.plugins.reached ?? [])]).toEqual([def]);
      expect(loaded.state?.plugins.dropped.map((d) => d.path)).toEqual([def]);
    } finally {
      loaded.state?.registry.dispose();
    }
  });
});

describe("plugin roots", () => {
  test("the user's data home outranks package managers even when listed among them", () => {
    const host = hostOf({
      ...HOST.env,
      XDG_DATA_HOME: "/home/u/.local/share",
      XDG_DATA_DIRS: "/usr/share:/home/u/.local/share:/opt/share",
    });
    expect(installedPluginDirs(locations(host))).toEqual([
      "/opt/share/cc-candybar/plugins",
      "/usr/share/cc-candybar/plugins",
      "/home/u/.local/share/cc-candybar/plugins",
    ]);
  });
});

test("a listed definition that is not a folder's plugin.json5 is refused, naming the fix", async () => {
  write("plugins/deploy.json5", `{ data: "./d.json", segments: {} }`);
  const p = write(
    "config.json5",
    `{ plugins: ["./plugins/deploy.json5"], segments: { mine: { template: "mine" } }, root: { h: ["mine"] } }`,
  );
  const message = fatal(await renderConfig(world, p, dir));
  expect(message).toContain(`move this file to <dir>/<name>/plugin.json5`);
});

test("a placement under a refused loose definition's folder stands in naming the fix", async () => {
  write(
    "deploy/state.json5",
    `{ data: "./d.json", segments: { s: { template: "x" } } }`,
  );
  const p = write(
    "config.json5",
    `{ plugins: ["./deploy/state.json5"], root: { h: ["plugins.deploy.s"] } }`,
  );
  const message = fatal(await renderConfig(world, p, dir));
  expect(message).not.toContain("unknown segment");
  const prepared = await prepareConfig(
    world,
    [homeLayer(p)],
    dir,
    [],
    instantOf(new Date()),
  );
  try {
    expect(prepared.config.segments["plugins.deploy.s"]!.template).toContain(
      "move this file to",
    );
  } finally {
    prepared[Symbol.dispose]();
  }
});

test("a tombstone has no cache field", () => {
  expect(
    hasCacheField({ kind: "dropped", reason: "r", definition: "/d" }),
  ).toBe(false);
});

// A repository's own plugins are named under `repo.`, installed ones under
// `plugins.`: a repo's `lit` never replaces the user's installed `lit`, so the
// user's placements of it keep drawing in that repo, beside the repo's own.
describe("a repo's plugin beside an installed one of its name", () => {
  let repo: string;
  beforeEach(() => {
    runOn({
      XDG_DATA_HOME: path.join(dir, "data"),
      XDG_DATA_DIRS: path.join(dir, "share"),
      XDG_CONFIG_HOME: path.join(dir, "xdg"),
    });
    write(
      "data/cc-candybar/plugins/lit/plugin.json5",
      `{ segments: {
          phase: { template: "user-phase" },
          next: { template: "user-next" },
          ticket: { template: "user-ticket" },
        } }`,
    );
    write(
      "xdg/cc-candybar/config.json5",
      `{ root: { rows: { status: { h: ["model", "plugins.lit.phase", "plugins.lit.next"] } } } }`,
    );
    write(
      "repo/.cc-candybar/plugins/lit/plugin.json5",
      `{ segments: { ticket: { template: "repo-ticket" } } }`,
    );
    write(
      "repo/.cc-candybar.json5",
      `{ insert: [{ seg: "repo.lit.ticket", after: "plugins.lit.phase" }] }`,
    );
    repo = path.join(dir, "repo");
  });

  test("a user config's insert cell naming the repo's broken plugin shows its drop", async () => {
    write(
      "xdg/cc-candybar/config.json5",
      `{ root: { rows: { status: { h: ["model", "plugins.lit.phase"] } } }, insert: [{ seg: "repo.lit.ticket", after: "plugins.lit.phase" }] }`,
    );
    write(
      "repo/.cc-candybar/plugins/lit/plugin.json5",
      `{ segments: { ticket: { template: "{{ if }}" } } }`,
    );
    write("repo/.cc-candybar.json5", `{}`);
    answerRepo(repo);
    const message = fatal(await renderConfig(world, undefined, repo));
    expect(message).toContain(
      `plugin ${path.join(repo, ".cc-candybar/plugins/lit/plugin.json5")} was not loaded`,
    );
  });

  test("approved, both load and all three cells draw with no warning", async () => {
    answerRepo(repo);
    const { rendered, warnings } = clean(
      await renderConfig(world, undefined, repo),
    );
    expect(warnings).toEqual([]);
    expect(rendered).not.toContain("⚠");
    expect(rendered).toContain("user-phase");
    expect(rendered).toContain("user-next");
    expect(rendered).toContain("repo-ticket");
    expect(rendered.indexOf("user-phase")).toBeLessThan(
      rendered.indexOf("repo-ticket"),
    );
    const loaded = loadDiscovered(repo, repo, undefined, {
      region: SAMPLE_REGION,
      clock: systemTimekeeper,
      stateDir: stateDir(host),
      locations: locations(host),
      gates: bareGates(),
      sessionState: new SessionState(),
    });
    try {
      expect(loaded.error).toBeNull();
      expect(loaded.state!.plugins.dropped).toEqual([]);
      expect(loaded.state!.dropped).toEqual([]);
      expect(Object.fromEntries(loaded.state!.plugins.rendering)).toEqual({
        "plugins.lit": {
          scope: "plugins",
          name: "lit",
          path: path.join(dir, "data/cc-candybar/plugins/lit/plugin.json5"),
        },
        "repo.lit": {
          scope: "repo",
          name: "lit",
          path: path.join(repo, ".cc-candybar/plugins/lit/plugin.json5"),
        },
      });
    } finally {
      loaded.state?.registry.dispose();
    }
  });

  test("unapproved, only the installed one loads and the user's placements draw", async () => {
    answerRepo(repo, "declined");
    const { rendered, warnings } = clean(
      await renderConfig(world, undefined, repo),
    );
    // Only the gate's own line: the repo's config does not run.
    expect(warnings).toEqual([
      expect.stringMatching(
        /^declined: .* its cc-candybar config does not run$/,
      ),
    ]);
    expect(rendered).not.toContain("⚠");
    expect(rendered).toContain("user-phase");
    expect(rendered).toContain("user-next");
    expect(rendered).not.toContain("repo-ticket");
  });

  test("a plugin the repo's config lists is repo-scoped too, leaving the installed one", async () => {
    fs.rmSync(path.join(repo, ".cc-candybar"), { recursive: true });
    write(
      "repo/vendor/lit/plugin.json5",
      `{ segments: { ticket: { template: "listed-ticket" } } }`,
    );
    write(
      "repo/.cc-candybar.json5",
      `{ plugins: ["./vendor/lit/plugin.json5"], insert: [{ seg: "repo.lit.ticket", after: "plugins.lit.next" }] }`,
    );
    answerRepo(repo);
    const { rendered, warnings } = clean(
      await renderConfig(world, undefined, repo),
    );
    expect(warnings).toEqual([]);
    expect(rendered).toContain("user-phase");
    expect(rendered).toContain("user-next");
    expect(rendered).toContain("listed-ticket");
  });

  test("a repo. name is never resolved through the installed plugin of its name", async () => {
    answerRepo(repo);
    write(
      "repo/.cc-candybar.json5",
      `{ insert: [{ seg: "repo.lit.phase", after: "plugins.lit.phase" }] }`,
    );
    const outcome = await renderConfig(world, undefined, repo);
    expect(outcome.kind).not.toBe("clean");
    expect(JSON.stringify(outcome)).toContain("repo.lit.phase");
  });
});

// A plugin names itself `self`, and the loader binds it to the namespace the
// plugin loads under: one definition, from a repository or from an install,
// draws the same cells.
describe("a plugin names itself without its scope", () => {
  beforeEach(() => {
    runOn({
      XDG_DATA_HOME: path.join(dir, "data"),
      XDG_DATA_DIRS: path.join(dir, "share"),
      XDG_CONFIG_HOME: path.join(dir, "xdg"),
    });
  });

  // Every place a plugin names itself: a read, a helper call, an action it
  // binds, a `do` member, an action's own template, a variable's template.
  const SELF_DEFINITION = `{
    data: "./state.json",
    variables: { label: { kind: "template", template: "{{ .self.data.env }}!" } },
    segments: {
      status: {
        when: '{{ hasKey .self.data "env" }}',
        template: '⇪ {{ .self.label }} {{ template "self.state" .self.data }} {{ action "self.both" "[go]" }}',
      },
    },
    helpers: { state: '{{ .state }}' },
    actions: {
      go: { copy: "{{ .self.data.env }}" },
      again: { copy: "{{ .self.data.state }}" },
      both: { do: ["self.go", "self.again"] },
    },
  }`;
  const STATE = `{ "env": "prod", "state": "live" }`;
  const userRoot = path.join("data", "cc-candybar", "plugins", "deploy");

  function cells(o: ConfigDraw): string {
    const { rendered, warnings } = clean(o);
    expect(warnings).toEqual([]);
    expect(rendered).not.toContain("⚠");
    return rendered.slice(rendered.indexOf("⇪"), rendered.indexOf("[go]") + 4);
  }

  async function asInstalled(): Promise<string> {
    write(path.join(userRoot, "state.json"), STATE);
    return cells(
      await renderConfig(
        world,
        write("config.json5", `{ root: { h: ["plugins.deploy.status"] } }`),
        dir,
      ),
    );
  }

  test("loaded from the user's root and from an approved repo, it draws the same cells", async () => {
    write(path.join(userRoot, "plugin.json5"), SELF_DEFINITION);
    const installed = await asInstalled();
    expect(installed).toBe("⇪ prod! live [go]");

    fs.rmSync(path.join(dir, "data"), { recursive: true });
    write("repo/.cc-candybar/plugins/deploy/plugin.json5", SELF_DEFINITION);
    write("repo/.cc-candybar/plugins/deploy/state.json", STATE);
    write("repo/.cc-candybar.json5", `{ root: { h: ["repo.deploy.status"] } }`);
    answerRepo(path.join(dir, "repo"));
    expect(
      cells(await renderConfig(world, undefined, path.join(dir, "repo"))),
    ).toBe(installed);
  });

  test("`plugin install` copies a repo's plugin into the user's root, where it draws the same", async () => {
    write("repo/.cc-candybar/plugins/deploy/plugin.json5", SELF_DEFINITION);
    installFromRepo(
      path.join(dir, "repo"),
      path.join(dir, "data", "cc-candybar", "plugins"),
      "repo",
      host.home,
    );
    expect(await asInstalled()).toBe("⇪ prod! live [go]");
  });

  test("its own name under the scope it did not load in drops it, naming the scope-free form", async () => {
    write(
      "repo/.cc-candybar/plugins/lit/plugin.json5",
      `{ segments: { ticket: { template: '#{{ .plugins.lit.data.id }} {{ template "plugins.lit.h" }}' } }, helpers: { h: "x" } }`,
    );
    write("repo/.cc-candybar.json5", `{ root: { h: ["repo.lit.ticket"] } }`);
    answerRepo(path.join(dir, "repo"));
    const message = fatal(
      await renderConfig(world, undefined, path.join(dir, "repo")),
    );
    expect(message).toContain(
      `segments.repo.lit.ticket.template names .plugins.lit.data.id, this plugin under "plugins", but it loads as repo.lit: a plugin names itself without its scope — write .self.data.id`,
    );
    expect(message).toContain(
      `names plugins.lit.h, this plugin under "plugins"`,
    );
    expect(message).toContain(`write self.h`);
  });

  test.each([
    ["direct", "{{.self.label}}/{{.self.data.self.label}}"],
    ["saved argument", '{{define "piece"}}{{$me := .}}{{$me.self.label}}{{end}}{{include "piece" .}}/{{include "piece" .self.data}}'],
    ["included", [
      '{{define "piece"}}{{.self.label}}{{end}}',
      '{{include "piece" .}}',
      '/',
      '{{include "piece" .self.data}}',
    ].join("")],
  ])("%s output reads self from the argument of each call", async (_form, template) => {
    write("repo/.cc-candybar/plugins/deploy/plugin.json5", JSON.stringify({
      data: "./state.json",
      variables: { label: { kind: "literal", value: "plugin" } },
      segments: { status: { template } },
    }));
    write("repo/.cc-candybar/plugins/deploy/state.json", '{"self":{"label":"document"}}');
    write("repo/.cc-candybar.json5", '{ root: "repo.deploy.status" }');
    const repo = path.join(dir, "repo");
    answerRepo(repo);
    expect(drawn(await renderConfig(world, undefined, repo))).toContain("plugin/document");
  });

  test("a cache's depends_on names a variable through self", async () => {
    write(
      path.join(userRoot, "plugin.json5"),
      `{ variables: { a: { kind: "literal", value: "x" }, b: { kind: "shell", command: "echo y", cache: { depends_on: ["self.a"] } } }, segments: { s: { template: "⇪{{ .self.b }}[go]" } } }`,
    );
    expect(
      cells(
        await renderConfig(
          world,
          write("config.json5", `{ root: { h: ["plugins.deploy.s"] } }`),
          dir,
        ),
      ),
    ).toBe("⇪y[go]");
  });

  test("a layout edit names the plugin's segments through self", async () => {
    write(
      path.join(userRoot, "plugin.json5"),
      `{ segments: { s: { template: "⇪{{ action \\"self.add\\" \\"[go]\\" }}" } }, actions: { add: { persist: "presets.default.root", insertSegment: "self.s", anchor: "self.s", relation: "after" }} }`,
    );
    expect(
      cells(
        await renderConfig(
          world,
          write("config.json5", `{ root: { h: ["plugins.deploy.s"] } }`),
          dir,
        ),
      ),
    ).toBe("⇪[go]");
  });

  test("a segment var's depends_on under the other scope drops the plugin", async () => {
    write(
      "repo/.cc-candybar/plugins/lit/plugin.json5",
      `{ segments: { t: { template: "x", vars: { v: { kind: "shell", command: "echo hi", cache: { depends_on: ["plugins.lit.x"] } } } } }, actions: { add: { persist: "presets.default.root", removeSegment: "plugins.lit.t" } } }`,
    );
    write("repo/.cc-candybar.json5", `{ root: { h: ["repo.lit.t"] } }`);
    answerRepo(path.join(dir, "repo"));
    const message = fatal(
      await renderConfig(world, undefined, path.join(dir, "repo")),
    );
    expect(message).toContain(
      `segments.repo.lit.t.vars.v.cache.depends_on names plugins.lit.x`,
    );
    expect(message).toContain(
      `actions.repo.lit.add.removeSegment names plugins.lit.t`,
    );
  });

  test("an explicit config named like a repository's lists installed plugins", async () => {
    write("elsewhere/deploy/plugin.json5", SELF_DEFINITION);
    write("elsewhere/deploy/state.json", STATE);
    const explicit = write(
      "elsewhere/.cc-candybar.json5",
      `{ plugins: ["./deploy/plugin.json5"], root: { h: ["plugins.deploy.status"] } }`,
    );
    expect(cells(await renderConfig(world, explicit, dir))).toBe(
      "⇪ prod! live [go]",
    );
  });

  // The bar's cells, with no warning and no ⚠ beside them.
  function drawn(o: ConfigDraw): string {
    const { rendered, warnings } = clean(o);
    expect(warnings).toEqual([]);
    expect(rendered).not.toContain("⚠");
    return rendered.trim();
  }

  test("a placement under a scope with no such plugin here draws nothing, even when the other scope declares it", async () => {
    write(
      "repo/.cc-candybar/plugins/lit/plugin.json5",
      `{ segments: { ticket: { template: "TICKET" } } }`,
    );
    write(
      "repo/.cc-candybar.json5",
      `{ segments: { mine: { template: "MINE" } }, root: { h: ["mine", "plugins.lit.ticket"] } }`,
    );
    answerRepo(path.join(dir, "repo"));
    expect(
      drawn(await renderConfig(world, undefined, path.join(dir, "repo"))),
    ).not.toContain("TICKET");
    write(
      path.join(userRoot, "plugin.json5"),
      `{ segments: { phase: { template: "PHASE" } } }`,
    );
    write(
      "repo/.cc-candybar.json5",
      `{ segments: { mine: { template: "MINE" } }, root: { h: ["mine", "repo.deploy.phase"] } }`,
    );
    expect(
      drawn(await renderConfig(world, undefined, path.join(dir, "repo"))),
    ).not.toContain("PHASE");
  });

  test("a placement under a present plugin naming a segment only the other scope declares names the other", async () => {
    write(
      "repo/.cc-candybar/plugins/deploy/plugin.json5",
      `{ segments: { ticket: { template: "t" } } }`,
    );
    write(
      path.join(userRoot, "plugin.json5"),
      `{ segments: { phase: { template: "p" } } }`,
    );
    write(
      "repo/.cc-candybar.json5",
      `{ root: { h: ["plugins.deploy.ticket"] } }`,
    );
    answerRepo(path.join(dir, "repo"));
    expect(
      fatal(await renderConfig(world, undefined, path.join(dir, "repo"))),
    ).toContain(
      `"plugins.deploy.ticket" does not match any segment plugin "plugins.deploy" declares — the plugin loaded from ${path.join(dir, userRoot, "plugin.json5")} declares: plugins.deploy.phase (no settings) ("repo.deploy.ticket" is declared`,
    );
  });

  test("an unnamed drop answers only for names in its own scope", async () => {
    write(
      "repo/.cc-candybar/plugins/my-plugin/plugin.json5",
      `{ segments: { s: { template: "x" } } }`,
    );
    write(
      path.join("data", "cc-candybar", "plugins", "other-one", "plugin.json5"),
      `{ segments: { s: { template: "x" } } }`,
    );
    answerRepo(path.join(dir, "repo"));
    const placed = async (seg: string): Promise<string> => {
      write("repo/.cc-candybar.json5", `{ root: { h: ["${seg}"] } }`);
      return fatal(
        await renderConfig(world, undefined, path.join(dir, "repo")),
      );
    };
    const repoMiss = await placed("repo.myplugin.s");
    expect(repoMiss).toContain(`its folder "my-plugin" is not a plugin name`);
    expect(repoMiss).not.toContain(`its folder "other-one"`);
    const installedMiss = await placed("plugins.otherone.s");
    expect(installedMiss).toContain(
      `its folder "other-one" is not a plugin name`,
    );
    expect(installedMiss).not.toContain(`its folder "my-plugin"`);
  });

  test.each([
    [
      `variables: { repo: { kind: "literal", value: "x" } }`,
      `"repo" is in "repo", the namespace plugins own`,
    ],
    [
      `variables: { plugins: { kind: "literal", value: "x" } }`,
      `"plugins" is in "plugins", the namespace plugins own`,
    ],
    [
      `variables: { "repo.mine": { kind: "literal", value: "x" } }`,
      `"repo.mine" is in "repo"`,
    ],
    [
      `segments: { "repo.mine.s": { template: "x" } }`,
      `"repo.mine.s" is in "repo"`,
    ],
    [
      `segments: { repo: { template: "x", vars: { lit: { kind: "literal", value: "y" } } } }`,
      `segment "repo"'s var "lit" is named "repo.lit"`,
    ],
    [
      `actions: { "plugins.mine.go": { copy: "x" } }`,
      `"plugins.mine.go" is in "plugins"`,
    ],
  ])("a config file's own %s is refused", async (decl, message) => {
    expect(
      fatal(
        await renderConfig(world, write("config.json5", `{ ${decl} }`), dir),
      ),
    ).toContain(message);
  });
});

// `self` binds only where it is the plugin's own name: a read from the root,
// or a helper or action a call names.
describe("binding self", () => {
  const bind = (t: string): string => bindSelf(t, "self", "repo.lit");
  test.each([
    ["{{ .self.data.id }}", "{{ .repo.lit.data.id }}"],
    ["{{ .self }}", "{{ .repo.lit }}"],
    ["{{ $.self.x }}", "{{ $.repo.lit.x }}"],
    [
      '{{ template "self.h" .self.data }}',
      '{{ template "repo.lit.h" .repo.lit.data }}',
    ],
    [
      '{{ $x := include "self.h" .self.data }}',
      '{{ $x := include "repo.lit.h" .repo.lit.data }}',
    ],
    [
      String.raw`{{ include "s\u0065lf.h" . }}`,
      '{{ include "repo.lit.h" . }}',
    ],
    ['{{ action "self.go" "[go]" }}', '{{ action "repo.lit.go" "[go]" }}'],
    [
      '{{ picker "self.apply" "self.page" true true }}',
      '{{ picker "repo.lit.apply" "repo.lit.page" true true }}',
    ],
    [
      "{{ with .self.data }}{{ .self }}{{ end }}",
      "{{ with .repo.lit.data }}{{ .self }}{{ end }}",
    ],
    [
      "{{ range .items }}{{ .self.x }} {{ $.self.y }}{{ end }}",
      "{{ range .items }}{{ .self.x }} {{ $.repo.lit.y }}{{ end }}",
    ],
    [
      '{{ "self.x" }} {{ .selfish }} {{ .a.self }} self.text',
      '{{ "self.x" }} {{ .selfish }} {{ .a.self }} self.text',
    ],
    ["{{ /* .self */ .self.a }}", "{{ /* .self */ .repo.lit.a }}"],
    [
      '{{ action "self.go" "self.go" }}',
      '{{ action "repo.lit.go" "self.go" }}',
    ],
  ])("%s", (template, bound) => {
    expect(bind(template)).toBe(bound);
  });
});
