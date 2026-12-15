import type { ParsedActionFields } from "../../src/config/loader/actions";
// [LAW:verifiable-goals] The JSON Schema's contract: accept the configs a user
// may legitimately write (A-grammar root tree, all variable/action kinds),
// reject structurally-broken ones. We validate the COMMITTED artifact
// (schema/cc-candybar.schema.json) — the same file editors load via `$schema`
// and the package ships — so this test guards the published contract, not just
// the generator.
//
// [LAW:single-enforcer] Schema = shape; lint = meaning. The schema cannot see
// cross-references or cycles (a JSON Schema structurally can't), so each good
// config is asserted to pass BOTH schema and the loader, each structural bad to
// fail BOTH, and one semantically-broken config is asserted to pass the schema
// yet fail the loader — pinning the boundary between the two layers.

import fs from "node:fs";
import path from "node:path";
import JSON5 from "json5";
import Ajv from "ajv";
import type { ValidateFunction } from "ajv";
import { validateConfig } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import {
  inheritableSegmentNames,
  parseDslConfig,
} from "../../src/config/dsl-loader";
import { mergeWithDefault } from "../../src/config/loader/merge";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import {
  createGate,
  STATE_KEYS,
} from "../../src/config/gates/validator-registry";
import { ConfigError } from "../../src/config/loader/diagnostics";

const SCHEMA_PATH = path.resolve(
  __dirname,
  "..",
  "..",
  "schema",
  "cc-candybar.schema.json",
);

let validate: ValidateFunction;
let namedDeltaTargets: string[];

beforeAll(() => {
  const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, "utf-8"));
  namedDeltaTargets = Object.keys(schema.properties.segments.properties);
  // strict:false — the generated schema carries `title`/`$id` annotations and
  // discriminated-by-presence `anyOf`s that ajv's strict mode warns on; none
  // affect validation outcome.
  const ajv = new Ajv({ strict: false, allErrors: true });
  validate = ajv.compile(schema);
});

// Structurally valid AND semantically valid — schema accepts, loader accepts.
const GOOD: ReadonlyArray<readonly [string, string]> = [
  ["empty config", `{}`],
  [
    "a look by address on the bar's own cell",
    `{placements:{"candybar.menu": { "candybar.menu": {shade:"muted",paletteStyle:"bar"} }}}`,
  ],
  [
    "a setting by address on a placement of another segment",
    `{placements:{dir: { "directory": {shade:"muted"} }}}`,
  ],
  [
    "WebKit terminals and window",
    `{globals:{nativeEngine:"webkit",juicedEngine:"webkit",tmuxEngine:"webkit",webEngine:"webkit"}}`,
  ],
  [
    "rows-form root (merges by row name)",
    `{ segments: { a: { template: 'a' } }, root: { rows: { extra: { h: ['a'] } } } }`,
  ],
  [
    "rows-form root with a bar-level when",
    `{ segments: { a: { template: 'a' } }, root: { rows: { extra: 'a' }, when: '{{ true }}' } }`,
  ],
  [
    "globals only",
    `{ globals: { palette: 'dracula', default_separator: ' ' } }`,
  ],
  [
    "A-grammar multi-row layout (v-arm)",
    `{
      segments: { dir: { template: '{{ .cwd }}' }, git: { template: '{{ .git.branch }}' } },
      variables: { cwd: { kind: 'literal', value: '~' }, 'git.branch': { kind: 'literal', value: 'main' } },
      root: { v: [{ h: ['dir', 'git'] }, { seg: 'dir', id: 'dir2' }] },
    }`,
  ],
  [
    "A-grammar conditional row (when on v children)",
    `{
      segments: { a: { template: 'a' }, b: { template: 'b' } },
      root: { v: [{ h: ['a', 'b'] }, { seg: 'a', id: 'a2', when: '{{ true }}' }] },
    }`,
  ],
  [
    "raw root node grammar",
    `{
      segments: { a: { template: 'a' } },
      root: { kind: 'container', direction: 'horizontal', children: [{ kind: 'segment', name: 'a' }] },
    }`,
  ],
  [
    "actions + variable kinds",
    `{
      segments: { t: { template: '{{ .themePick }} {{ action "open" "▸" }}' } },
      variables: { themePick: { kind: 'state', key: 'picked-theme', default: 'dracula' } },
      actions: { open: { set: 'menu', to: '0' }, step: { set: 'hue', min: 0, max: 60, by: 2 } },
      root: { h: ['t'] },
    }`,
  ],
  [
    "cycle action (2de.4 toggle form)",
    `{
      segments: { t: { template: '{{ action "toggle" "▸" "▾" }}' } },
      variables: { open: { kind: 'state', key: 'details-open', default: '0' } },
      actions: { toggle: { set: 'details-open', cycle: ['0', '1'] } },
      root: { h: ['t'] },
    }`,
  ],
  [
    "group sugar node (2de.4)",
    `{
      segments: { m: { template: 'M' } },
      root: { kind: 'container', direction: 'vertical', children: [
        { kind: 'group', name: 'details', label: 'details', open: true, key: 'menu',
          children: [{ kind: 'segment', name: 'm' }] },
      ]},
    }`,
  ],
  // ── Option A shape grammar (2de.15) ─────────────────────────────────────
  [
    "A-grammar bare string segment ref",
    `{ segments: { a: { template: 'a' } }, root: "a" }`,
  ],
  [
    "A-grammar { seg, when }",
    `{ segments: { a: { template: 'a' } }, root: { seg: "a", when: "{{ true }}" } }`,
  ],
  [
    "A-grammar { h: [...] } horizontal container",
    `{
      segments: { a: { template: 'a' }, b: { template: 'b' } },
      root: { h: ["a", "b"] },
    }`,
  ],
  [
    "A-grammar { v: [...] } vertical container",
    `{
      segments: { a: { template: 'a' }, b: { template: 'b' } },
      root: { v: ["a", "b"] },
    }`,
  ],
  [
    "A-grammar nested h-in-v-in-h",
    `{
      segments: { a: { template: 'a' }, b: { template: 'b' }, c: { template: 'c' } },
      root: { h: [{ v: ["a", { h: ["b", "c"] }] }] },
    }`,
  ],
  [
    "A-grammar when on every node form",
    `{
      segments: { a: { template: 'a' }, b: { template: 'b' }, c: { template: 'c' } },
      root: {
        v: [
          { seg: "a", when: "{{ true }}" },
          { h: ["b", "c"], when: "{{ false }}" },
          { v: [{ seg: "a", id: "a2" }], when: "{{ true }}" },
        ],
      },
    }`,
  ],
  [
    "A-grammar inside group children (2de.4 + 2de.15 compose)",
    `{
      segments: { m: { template: 'M' }, n: { template: 'N' } },
      root: {
        kind: 'group', name: 'g', label: 'G',
        children: [{ h: ["m", "n"] }],
      },
    }`,
  ],
  // ── A delta over a bundled segment omits its template (brandon-config-ph5)
  [
    "segment delta over a bundled name",
    `{ segments: { directory: { palette: 'dracula' } } }`,
  ],
  // ── A segment says what it shows (brandon-config-schema-qqg)
  [
    "segment describing itself",
    `{ segments: { a: { template: 'a', description: 'what it shows' } }, root: 'a' }`,
  ],
  [
    "delta re-describing a bundled segment",
    `{ segments: { directory: { description: 'my own directory cell' } } }`,
  ],
];

// Structurally broken — schema rejects, loader rejects.
const BAD_STRUCTURAL: ReadonlyArray<readonly [string, string]> = [
  [
    "an address holding a setting outside settings",
    `{placements:{"candybar.menu":{shade:"muted"}}}`,
  ],
  ["an address naming no segment", `{placements:{dir:{seg:7,settings:{}}}}`],
  ["unknown terminal engine", `{globals:{nativeEngine:"chrome"}}`],
  ["window with no WebKit renderer", `{globals:{webEngine:"node"}}`],
  ["unknown top-level key", `{ segmnets: {} }`],
  [
    "a new segment without a template",
    `{ segments: { mine: { palette: 'x' } } }`,
  ],
  ["retired doctor action", `{ actions: { d: { doctor: 'bogus' } } }`],
  [
    "doctor run carrying a check",
    `{ actions: { d: { doctor: 'run', check: 'tmuxTruecolor' } } }`,
  ],
  [
    "non-identifier row name",
    `{ segments: { a: { template: 'a' } }, root: { rows: { 'a-b': 'a' } } }`,
  ],
  ["non-object rows", `{ root: { rows: 'a' } }`],
  ["non-string template", `{ segments: { a: { template: 42 } } }`],
  [
    "non-string description",
    `{ segments: { a: { template: 'a', description: 42 } } }`,
  ],
  [
    "bad direction enum",
    `{ root: { kind: 'container', direction: 'diagonal', children: [] } }`,
  ],
  ["unknown variable kind", `{ variables: { x: { kind: 'bogus' } } }`],
  ["non-string palette", `{ globals: { palette: 5 } }`],
  // `layout:` was removed in 2de.19 — schema rejects (unknown key via additionalProperties),
  // loader rejects (migration error). Both surfaces correctly reject it.
  [
    "removed layout key",
    `{ segments: { a: { template: 'a' } }, layout: [['a', 'b']] }`,
  ],
  [
    "retired display and update settings",
    `{
      globals: { updateNotice: false, experimentalBand: true, renderer: "tmux", animationSpeed: "5x", tmuxSpeed: "10x" },
      presets: { old: { globals: { updateNotice: false, renderer: "claude", experimentalTmuxStatus: true } } },
    }`,
  ],
  // No mode ranks a layer above the session's pick, so edit mode's fragment
  // is no key of the config.
  ["edit mode's globals fragment", `{ editGlobals: {} }`],
  // brandon-config-349: removed globals keys — closed out by the schema's
  // `additionalProperties: false` (never listed, so never completed), refused by
  // the loader with its pointer, wherever globals are authored.
  ...["default_bg", "default_fg", "default_truncate_marker", "charset"].flatMap(
    (key) =>
      [
        [`removed globals.${key}`, `{ globals: { ${key}: 'x' } }`],
        [
          `removed presets.p.globals.${key}`,
          `{ presets: { p: { globals: { ${key}: 'x' } } } }`,
        ],
      ] as const,
  ),
  // A node must carry its mandatory fields — the loader reports a missing
  // direction/name (→ throws), so the schema must require them too. The empty
  // object once passed all three arms vacuously; the required-ness closes that,
  // keeping schema and loader in lockstep.
  [
    "bare container node (missing direction/children)",
    `{ root: { kind: 'container' } }`,
  ],
  ["bare segment node (missing name)", `{ root: { kind: 'segment' } }`],
  [
    "one-member cycle",
    `{ segments: { t: { template: '{{ action "a" "x" }}' } }, actions: { a: { set: 'k', cycle: ['solo'] } }, root: { h: ['t'] } }`,
  ],
  [
    "non-array cycle",
    `{ segments: { t: { template: '{{ action "a" "x" }}' } }, actions: { a: { set: 'k', cycle: 'ab' } }, root: { h: ['t'] } }`,
  ],
  [
    "group node missing label/children",
    `{ root: { kind: 'group', name: 'g' } }`,
  ],
  [
    "group node with non-identifier name",
    `{ segments: { m: { template: 'M' } }, root: { kind: 'group', name: 'my-group', label: 'x', children: [{ kind: 'segment', name: 'm' }] } }`,
  ],
  [
    "group node label with embedded newline",
    `{ segments: { m: { template: 'M' } }, root: { kind: 'group', name: 'g', label: 'line1\\nline2', children: [{ kind: 'segment', name: 'm' }] } }`,
  ],
  // ── Option A bad structural (2de.15) ─────────────────────────────────────
  ["A-grammar both h and v present", `{ root: { h: [], v: [] } }`],
  [
    "A-grammar both seg and h present",
    `{ segments: { a: { template: 'a' } }, root: { seg: 'a', h: ['a'] } }`,
  ],
  ["A-grammar seg missing value (non-string)", `{ root: { seg: 42 } }`],
  ["A-grammar h with non-array value", `{ root: { h: 'not-an-array' } }`],
];

function schemaAccepts(source: string): boolean {
  return validate(JSON5.parse(source)) === true;
}

// The full loader pipeline (parse → merge-with-default → cross-ref + cycles),
// run on a source string without touching disk. loadConfig itself takes a path;
// this mirrors its body so the corpus stays inline.
function loaderAccepts(source: string): boolean {
  try {
    const raw = parseDslConfig(
      "<test>",
      source,
      undefined,
      inheritableSegmentNames(DEFAULT_DSL_CONFIG),
    );
    const merged = mergeWithDefault(raw, DEFAULT_DSL_CONFIG);
    validateConfig({ config: merged, raw, source }, "<test>");
    return true;
  } catch (e) {
    if (e instanceof ConfigError) return false;
    throw e;
  }
}

describe("config JSON Schema", () => {
  describe("accepts every good config (schema AND loader)", () => {
    it.each(GOOD)("%s", (_name, source) => {
      expect(schemaAccepts(source)).toBe(true);
      expect(loaderAccepts(source)).toBe(true);
    });
  });

  describe("rejects every structurally-bad config (schema AND loader)", () => {
    it.each(BAD_STRUCTURAL)("%s", (_name, source) => {
      expect(schemaAccepts(source)).toBe(false);
      expect(loaderAccepts(source)).toBe(false);
    });
  });

  // [LAW:single-enforcer] The boundary: a dangling segment reference is a
  // CROSS-REFERENCE error the schema structurally cannot catch. It must pass the
  // schema (shape is fine) and fail the loader (meaning is wrong) — proving the
  // two layers are complementary, not redundant.
  it("schema accepts but loader rejects a dangling reference", () => {
    const source = `{ segments: { a: { template: 'a' } }, root: { h: ['a', 'does-not-exist'] } }`;
    expect(schemaAccepts(source)).toBe(true);
    expect(loaderAccepts(source)).toBe(false);
  });

  // Whether an address's setting is one its segment declares, with a value
  // in its domain, is a question about the merged config, as it is for the
  // same setting on a layout node.
  it.each([
    ["misspelled", `{placements:{"candybar.menu": { "candybar.menu": {shdae:"muted"} }}}`],
    ["out of its domain", `{placements:{"candybar.fps": { "candybar.fps": {shade:7} }}}`],
  ])("schema accepts but loader rejects an addressed setting %s", (_, source) => {
    expect(schemaAccepts(source)).toBe(true);
    expect(loaderAccepts(source)).toBe(false);
  });

  // brandon-config-schema-qqg. The description exists FOR an editor's
  // autocomplete, so its presence in the published artifact is the deliverable,
  // not an implementation detail — and it must appear on both record shapes,
  // because a delta over a bundled name is where a user most often wants to say
  // what their version of that segment shows.
  it("publishes description on both the segment and the delta shapes", () => {
    const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, "utf-8"));
    for (const def of ["Segment", "SegmentDelta"]) {
      expect(schema.definitions[def].properties.description).toEqual({
        type: "string",
      });
    }
  });

  // [LAW:one-source-of-truth] Every delta target the schema names by name is
  // one the loader accepts a delta for. The bundled default carries synthesized
  // segments under reserved namespaces (a group's toggle) that the loader
  // rejects outright — a schema naming one would autocomplete a declaration no
  // file can write.
  it("names as a delta target only what the loader accepts as one", () => {
    expect(namedDeltaTargets.length).toBeGreaterThan(0);
    for (const name of namedDeltaTargets) {
      const source = `{ segments: { ${JSON.stringify(name)}: {} } }`;
      expect(schemaAccepts(source)).toBe(true);
      expect(loaderAccepts(source)).toBe(true);
    }
  });

  // An editor offers the four renderers.
  it("lists the four renderers", () => {
    const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, "utf-8"));
    expect(schema.properties.globals.properties.renderer).toEqual({
      enum: ["native", "juiced", "tmux", "web"],
    });
    for (const renderer of ["native", "juiced", "tmux", "web"]) {
      const source = `{ globals: { renderer: "${renderer}" } }`;
      expect(schemaAccepts(source)).toBe(true);
      expect(loaderAccepts(source)).toBe(true);
    }
    const unknown = `{ globals: { renderer: "kitty" } }`;
    expect(schemaAccepts(unknown)).toBe(false);
    expect(loaderAccepts(unknown)).toBe(false);
  });
});

describe("authored picker values and their click destinations", () => {
  const samples = [
    { value: "canary red", valid: true },
    { value: "group:detail", valid: true },
    { value: "insert:segment:anchor:before", valid: true },
    { value: "", valid: false },
    { value: "alpha/beta", valid: false },
    { value: "trailing\n", valid: false },
    { value: "line\rbreak", valid: false },
  ];
  test.each(samples)(
    "ordinary wire value $value is admitted consistently",
    ({ value, valid }) => {
      const option = { label: "Mode", domain: [value], default: value };
      const configs = [
        { actions: { pick: { set: "picked", to: value } } },
        { actions: { pick: { set: value, to: "chosen" } } },
        { styles: { [value]: {} } },
        { presets: { [value]: { globals: { renderer: "tmux" } } } },
        {
          segments: {
            mypicker: { template: "picker", settings: { mode: option } },
          },
          root: "mypicker",
        },
      ];
      for (const config of configs) {
        const source = JSON.stringify(config);
        expect([source, schemaAccepts(source), loaderAccepts(source)]).toEqual([
          source,
          valid,
          valid,
        ]);
      }
      const unrestricted = {
        unrestricted: (raw: string) => ({ ok: true as const, value: raw }),
      };
      const listing = (key: string, member: string) =>
        createGate(
          unrestricted,
          [{ key, spec: { kind: "allow-list", allowed: [member] } }],
          STATE_KEYS,
        );
      expect(
        createGate(unrestricted, [], STATE_KEYS).validate("unrestricted", value)
          .ok,
      ).toBe(valid);
      if (valid) {
        expect(listing("picked", value).validate("picked", value)).toEqual({
          ok: true,
          value,
        });
      } else {
        expect(() => listing("picked", value)).toThrow();
        expect(() => listing(value, "chosen")).toThrow();
      }
    },
  );

  test.each(samples)(
    "a placement component $value has its own delimiter rules",
    ({ value, valid }) => {
      const source = JSON.stringify({
        segments: { marker: { template: "marker" } },
        root: { seg: "marker", id: value },
      });
      const admitted = valid && !value.includes(":");
      expect([schemaAccepts(source), loaderAccepts(source)]).toEqual([
        admitted,
        admitted,
      ]);
    },
  );

  test.each(["_ok2", "2bad", "name\n"])(
    "a row and a segment setting use the same identifier grammar for %j",
    (name) => {
      const admitted = name === "_ok2";
      const segment = {
        template: "marker",
        settings: { [name]: { label: "Name", domain: "bool", default: true } },
      };
      for (const config of [
        {
          root: { rows: { [name]: "marker" } },
          segments: { marker: { template: "marker" } },
        },
        { segments: { marker: segment }, root: "marker" },
      ]) {
        const source = JSON.stringify(config);
        expect([schemaAccepts(source), loaderAccepts(source)]).toEqual([
          admitted,
          admitted,
        ]);
      }
    },
  );
});

describe("action records in the published schema and file loader", () => {
  const file = "/config/project/candybar.json5";
  const sourceOf = (action: object) =>
    JSON.stringify({ actions: { shortcut: action } });
  const fromFile = (action: object) =>
    parseDslConfig(file, sourceOf(action)).actions?.shortcut;
  const complete = [
    { set: "page", int: true },
    { set: "mode", cycle: ["one", "two"] },
    { set: "mode", from: ["one", "two"] },
    { persist: "globals.endcaps", to: "round", layer: "project" },
    { persist: "globals.scrollSpeed", min: 1, max: 5, by: 1 },
    { persist: "presets.default.root", removeSegment: "dir" },
    {
      persist: "presets.default.root",
      insertSegment: "dir",
      anchor: "git",
      relation: "before",
    },
    {
      persist: "presets.default.root",
      insertSegmentFrom: ["dir"],
      anchor: "git",
      relation: "after",
    },
    { copy: "copy" },
    { open: "https://example.invalid" },
    { reset: "mode" },
    { undo: true },
    { redo: true },
    { back: true },
    { rewind: true },
    { save: true, layer: "ask" },
    { preset: "save" },
    { preset: "delete", name: "mine" },
    { themeDefault: "save" },
    { slash: "/clear" },
    { run: ["echo", ""] },
    { do: ["a", "b"] },
    { copy: "copy", on: { right: "other" } },
  ];
  test.each(complete)("admits the authored record %j", (action) => {
    expect(schemaAccepts(sourceOf(action))).toBe(true);
    expect(fromFile(action)).toBeDefined();
  });
  test.each([
    { run: ["echo"], env: null },
    { run: ["echo"], refreshes: null },
    { run: ["echo"], refreshes: 5 },
    { run: ["echo"], cwd: "/override" },
    { run: [""] },
    { run: ["echo"], env: { "9bad": "value" } },
    { set: "k", min: 1, max: 2 },
    { set: "k", min: 1, max: 2, by: 0 },
    { set: "k", cycle: ["a", "a"] },
    { set: "k", to: "one", layer: "user" },
    { reset: "k", layer: "ask" },
    { persist: "presets.default.root", insertSegment: "a", relation: "after" },
    { preset: "save", name: "forbidden" },
    { preset: "delete" },
    { save: true, layer: null },
  ])("refuses the invalid field without a usable action %j", (action) => {
    expect(schemaAccepts(sourceOf(action))).toBe(false);
    expect(() => fromFile(action)).toThrow(ConfigError);
  });
  test("only missing run fields receive defaults, and the declaring file owns cwd", () => {
    expect(fromFile({ run: ["echo"] })).toEqual({
      run: ["echo"],
      env: {},
      refreshes: [],
      cwd: "/config/project",
    });
  });
  test("a misspelled writer field offers layer and on, and an invalid sibling is diagnosed too", () => {
    expect(() => fromFile({ reset: 42, layre: "local" })).toThrow(
      /Unknown key "layre" on a reset action\. Expected only: (?=[^\n]*\blayer\b)(?=[^\n]*\bon\b)/,
    );
    expect(() => fromFile({ reset: 42, layre: "local" })).toThrow(/reset key/);
  });
  test("a missing source reports its invalid destination and gesture in the same load", () => {
    const bad = () => fromFile({ persist: 42, on: { left: "other" } });
    expect(bad).toThrow(/persist key/);
    expect(bad).toThrow(/plain click/);
    expect(bad).toThrow(/exactly one value source/);
  });
  test("a projector can rely on required and defaulted values while an optional field can be omitted", () => {
    type Field = { json: { type: "string" }; parse: () => string | undefined };
    type Example = ParsedActionFields<{
      authored: Field & { required: true };
      fallback: Field & { required: false; fallback: () => string };
      optional: Field & { required: false };
    }>;
    const example: Example = { authored: "declared", fallback: "default" };
    const required: string = example.authored;
    const defaulted: string = example.fallback;
    // @ts-expect-error An omitted optional input cannot promise a string.
    const optional: string = example.optional;
    expect([required, defaulted, optional]).toEqual([
      "declared",
      "default",
      undefined,
    ]);
  });
  test("every modifier order is an alias of one binding and distinct bindings may coexist", () => {
    const orders = [
      "ctrl+alt+shift",
      "ctrl+shift+alt",
      "alt+ctrl+shift",
      "alt+shift+ctrl",
      "shift+ctrl+alt",
      "shift+alt+ctrl",
    ];
    function check(on: Record<string, string>, expected: boolean) {
      const source = JSON.stringify({
        actions: { shortcut: { copy: "ok", on }, target: { copy: "target" } },
      });
      expect(schemaAccepts(source)).toBe(expected);
      expect(loaderAccepts(source)).toBe(expected);
    }
    for (const button of ["left", "middle", "right"]) {
      const aliases = orders.map((order) => order + "+" + button);
      for (const [i, alias] of aliases.entries()) {
        check({ [alias]: "target", hover: "target", middle: "target" }, true);
        for (const other of aliases.slice(i + 1))
          check({ [alias]: "target", [other]: "target" }, false);
      }
    }
    for (const spelling of [
      "left",
      "wobble",
      "ctrl+ctrl+right",
      "ctrl +right",
      "ctrl+ right",
      " right",
      "right ",
    ])
      check({ [spelling]: "target" }, false);
    check({ "ctrl+alt+left": "target", "alt+ctrl+left": "target" }, false);
  });
  test("independent field, refinement and declaring-file errors survive the same load", () => {
    const bounded = () =>
      fromFile({ set: "key", min: 2, max: 1, by: 1, typo: false });
    expect(bounded).toThrow(/Unknown key "typo"/);
    expect(bounded).toThrow(/min \(2\) must be less than max \(1\)/);
    const multiple = () => fromFile({ set: 99, min: 2, max: 1, by: 0 });
    expect(multiple).toThrow(/set key/);
    expect(multiple).toThrow(/non-zero integer/);
    expect(multiple).toThrow(/must be less than max/);
    const run = () => parseDslConfig("<stdin>", sourceOf({ run: [], env: 17 }));
    for (const message of [
      "run must list",
      "env must map",
      "<stdin> is no file",
    ])
      expect(run).toThrow(message);
  });
  test.each([
    { persist: "k", typo: true },
    { persist: "k", to: "one", from: "themes", typo: true },
    { preset: "other", typo: true },
  ])(
    "a failed choice still reports an unknown key and the family's valid fields %j",
    (action) => {
      const parse = () => fromFile(action);
      const key = "persist" in action ? "persist" : "preset";
      expect(parse).toThrow(
        new RegExp(
          String.raw`Unknown key "typo" on a ${key} action\. Expected only: (?=[^\n]*\blayer\b)(?=[^\n]*\bon\b)`,
        ),
      );
      expect(parse).toThrow(
        key === "persist" ? /exactly one value source/ : /preset must be/,
      );
    },
  );
  test("an ambiguous persist lists the actual source discriminators and omits companion fields", () => {
    const bad = {
      persist: "presets.default.root",
      removeSegment: "old",
      insertSegment: "new",
      anchor: "old",
      relation: "after",
    };
    expect(() => fromFile(bad)).toThrow(
      "value source: to, from, min, cycle, removeSegment, insertSegment, insertSegmentFrom — found: removeSegment, insertSegment",
    );
  });
});
