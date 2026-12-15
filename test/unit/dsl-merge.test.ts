// [LAW:behavior-not-structure] These tests pin the merge cascade's contract:
// per-key precedence for globals/variables/segments, root rows merged by name
// (a whole tree replaces), and the brand handoff at validateConfig. The
// renderer accepts only ValidatedConfig, so the chain proven here is the chain
// used in production.

import { NO_ADDRESSED } from "../../src/config/loader/addressed";
import { PAYLOAD_INPUTS } from "../../src/config/payload-inputs";
import {
  parseAndPlace,
  validateConfig,
} from "../../scripts/lib/draw-fixtures/parse-and-validate";
import {
  mergeWithDefault,
  unauthored,
  ConfigError,
} from "../../src/config/dsl-loader";
import { rootNode, rootOf } from "../../src/config/root";
import type {
  ContainerNode,
  DslConfig,
  LayoutNode,
  RawDslConfig,
  SegmentDecl,
} from "../../src/config/dsl-types";

// A horizontal row of segment refs, and a vertical stack of them —
// convenience builders for test roots.
const hrow = (...segments: string[]): LayoutNode => ({
  kind: "container",
  direction: "horizontal",
  children: segments.map((name) => ({ kind: "segment" as const, name })),
});
const vert = (...rows: string[][]): LayoutNode => ({
  kind: "container",
  direction: "vertical",
  children: rows.map((segments) => hrow(...segments)),
});

// What a merge makes of a segment that sets nothing but its template.
const mergedSegment = (template: string): SegmentDecl => ({
  template,
  width: "auto",
  justify: "left",
  truncate: "right",
  vars: {},
  partials: {},
});
const MERGED_SEGMENTS = { a: mergedSegment(" A "), b: mergedSegment(" B ") };

// Self-contained default for these tests. Avoids coupling to
// DEFAULT_DSL_CONFIG's evolving content — merge semantics are the subject,
// not the bundled default's specific shape. Two named rows, so a replaced
// row's POSITION is observable.
const DFLT: DslConfig = {
  globals: {
    default_separator: " ",
    default_empty_value: "-",
    palette: "textual-dark",
  },
  variables: {
    ...PAYLOAD_INPUTS,
    foo: { kind: "literal", value: "default-foo" },
    bar: { kind: "literal", value: "default-bar" },
  },
  segments: MERGED_SEGMENTS,
  root: { rows: { main: hrow("a"), status: hrow("b") } },
  actions: {},
  styles: {
    none: { hueShift: 0, chromaScale: 1, lightnessScale: 1, lightnessShift: 0 },
  },
  presets: {
    default: {},
    compact: { root: hrow("a"), globals: { padding: 0 } },
  },
  helpers: {},
  themeDefaults: {},
  placements: NO_ADDRESSED,
};

describe("mergeWithDefault", () => {
  test("empty raw equals the default", () => {
    expect(mergeWithDefault({}, DFLT)).toEqual(DFLT);
  });

  test("globals: shallow merge — user wins per field, others retained", () => {
    const raw: RawDslConfig = { globals: { default_empty_value: "cyan" } };
    const out = mergeWithDefault(raw, DFLT);
    expect(out.globals).toEqual({
      default_separator: " ", // from default
      default_empty_value: "cyan", // from user
      palette: "textual-dark", // from default
    });
  });

  test("variables: merge by name — user override, defaults retained", () => {
    const raw: RawDslConfig = {
      variables: {
        foo: { kind: "literal", value: "user-foo" },
        baz: { kind: "literal", value: "user-baz" },
      },
    };
    const out = mergeWithDefault(raw, DFLT);
    expect(out.variables.foo).toEqual({ kind: "literal", value: "user-foo" });
    expect(out.variables.bar).toEqual({
      kind: "literal",
      value: "default-bar",
    });
    expect(out.variables.baz).toEqual({ kind: "literal", value: "user-baz" });
  });

  test("segments: merge by name — user override, defaults retained", () => {
    const raw: RawDslConfig = {
      segments: {
        a: { template: " A-user " },
        c: { template: " C " },
      },
    };
    const out = mergeWithDefault(raw, DFLT);
    expect(out.segments.a!.template).toBe(" A-user ");
    expect(out.segments.b!.template).toBe(" B ");
    expect(out.segments.c!.template).toBe(" C ");
  });

  // [LAW:single-enforcer] A declaration under a bundled name is a DELTA: the
  // fields it names replace the base's, every other field inherits.
  test("segments: a delta over a bundled name merges by field", () => {
    const raw: RawDslConfig = { segments: { a: { palette: "nord" } } };
    const out = mergeWithDefault(raw, DFLT);
    expect(out.segments.a).toEqual({
      ...mergedSegment(" A "),
      palette: "nord",
    });
    expect(out.segments.b).toEqual(mergedSegment(" B "));
  });

  test("segments: a field set to undefined merges as unset", () => {
    const raw: RawDslConfig = {
      segments: {
        a: { width: undefined, justify: undefined, vars: undefined },
      },
    };
    expect(mergeWithDefault(raw, DFLT).segments.a).toEqual(
      mergedSegment(" A "),
    );
  });

  test("presets: a delta over a bundled name merges by field", () => {
    const raw: RawDslConfig = { presets: { compact: { root: hrow("b") } } };
    const out = mergeWithDefault(raw, DFLT);
    expect(out.presets.compact).toEqual({
      root: hrow("b"),
      globals: { padding: 0 },
    });
    expect(out.presets.default).toEqual({});
  });

  test("root: a whole tree replaces the default's rows outright", () => {
    const raw: RawDslConfig = { root: vert(["b", "a"]) };
    expect(mergeWithDefault(raw, DFLT).root).toEqual(rootOf(vert(["b", "a"])));
  });

  test("root absent → default root", () => {
    expect(mergeWithDefault({}, DFLT).root).toEqual(DFLT.root);
  });

  test("root: an empty tree suppresses every default row", () => {
    // Distinct from root absent (inherit the default): the bar renders nothing.
    expect(mergeWithDefault({ root: vert() }, DFLT).root).toEqual({ rows: {} });
  });

  test("root: a tree's `when` lifts to the bar", () => {
    const raw: RawDslConfig = { root: { ...vert(["a"]), when: "{{ .x }}" } };
    expect(mergeWithDefault(raw, DFLT).root).toEqual({
      rows: { "#1": hrow("a") },
      when: "{{ .x }}",
    });
  });

  test("root: a tree's `distribution` lifts to the bar — it places the rows", () => {
    const raw: RawDslConfig = {
      root: { ...vert(["a"]), distribution: "monotonic" },
    };
    expect(mergeWithDefault(raw, DFLT).root).toEqual({
      rows: { "#1": hrow("a") },
      distribution: "monotonic",
    });
  });

  test("root: a single-row tree keeps its `distribution` on the row it places", () => {
    const row: ContainerNode = {
      ...(hrow("a", "b") as ContainerNode),
      distribution: "monotonic",
    };
    expect(mergeWithDefault({ root: row }, DFLT).root).toEqual({
      rows: { "#1": row },
    });
  });

  test("root: rootNode inverts rootOf for a vertical tree, own fields included", () => {
    const tree: ContainerNode = {
      kind: "container",
      direction: "vertical",
      children: [hrow("a"), hrow("b")],
      when: "{{ .x }}",
      distribution: "golden-angle",
    };
    expect(rootNode(rootOf(tree))).toEqual(tree);
  });

  test("rows: replace one row by name, in place — the other inherited", () => {
    const raw: RawDslConfig = { root: { rows: { main: hrow("b", "a") } } };
    expect(mergeWithDefault(raw, DFLT).root).toEqual({
      rows: { main: hrow("b", "a"), status: hrow("b") },
    });
  });

  test("rows: a new row appends after the inherited ones", () => {
    const raw: RawDslConfig = { root: { rows: { extra: hrow("a") } } };
    expect(Object.keys(mergeWithDefault(raw, DFLT).root.rows)).toEqual([
      "main",
      "status",
      "extra",
    ]);
  });

  test("rows: an empty container removes a default row without restating the rest", () => {
    const raw: RawDslConfig = { root: { rows: { status: hrow() } } };
    expect(mergeWithDefault(raw, DFLT).root).toEqual({
      rows: { main: hrow("a"), status: hrow() },
    });
  });

  test("rows: `when` is carried like a globals field", () => {
    const raw: RawDslConfig = { root: { rows: {}, when: "{{ .x }}" } };
    expect(mergeWithDefault(raw, DFLT).root).toEqual({
      ...DFLT.root,
      when: "{{ .x }}",
    });
  });

  test("rows: `distribution` is carried like a globals field", () => {
    const raw: RawDslConfig = { root: { rows: {}, distribution: "monotonic" } };
    expect(mergeWithDefault(raw, DFLT).root).toEqual({
      ...DFLT.root,
      distribution: "monotonic",
    });
  });

  test("rows: a fragment without `when` keeps the base's `when`", () => {
    const gated: DslConfig = {
      ...DFLT,
      root: { ...DFLT.root, when: "{{ .gate }}" },
    };
    const raw: RawDslConfig = { root: { rows: { extra: hrow("a") } } };
    expect(mergeWithDefault(raw, gated).root).toEqual({
      rows: { ...DFLT.root.rows, extra: hrow("a") },
      when: "{{ .gate }}",
    });
  });

  test("rows: `{ rows: {} }` is the merge's identity", () => {
    expect(mergeWithDefault({ root: { rows: {} } }, DFLT).root).toEqual(
      DFLT.root,
    );
  });
});

describe("validateConfig", () => {
  test("returns ValidatedConfig for a clean merged config", () => {
    // ValidatedConfig is structurally DslConfig + a phantom brand. The
    // synthesis passes add the chrome every bar carries; what was merged
    // passes through untouched.
    const merged = mergeWithDefault({}, DFLT);
    const validated = validateConfig(unauthored(merged), "<test>");
    expect(validated.root).toBe(merged.root);
    expect(validated.globals).toBe(merged.globals);
    for (const [name, seg] of Object.entries(merged.segments)) {
      expect(validated.segments[name]).toBe(seg);
    }
  });

  test("lowering a missing variable type replaces only the declarations that need it", () => {
    const { config, placed } = parseAndPlace(
      "<test>",
      `{
      variables: {
        count: { kind: 'input', path: 'count', type: 'number' },
        label: { kind: 'input', path: 'label' },
      },
      segments: {
        fixed: {
          template: '{{ .fixed.count }}',
          vars: { count: { kind: 'template', template: '2', type: 'number' } },
        },
        lowered: {
          template: '{{ .lowered.word }}',
          vars: {
            count: { kind: 'template', template: '3', type: 'number' },
            word: { kind: 'input', path: 'label' },
          },
        },
      },
      root: { h: ['fixed', 'lowered'] },
    }`,
    );
    expect(config.variables.count).toBe(placed.variables.count);
    expect(placed.variables.label).toEqual({ kind: "input", path: "label" });
    expect(config.variables.label).toEqual({
      kind: "input",
      path: "label",
      type: "string",
    });
    expect(config.segments.fixed).toBe(placed.segments.fixed);
    expect(config.segments.lowered).not.toBe(placed.segments.lowered);
    expect(config.segments.lowered?.vars?.count).toBe(
      placed.segments.lowered?.vars?.count,
    );
    expect(placed.segments.lowered?.vars?.word).toEqual({
      kind: "input",
      path: "label",
    });
    expect(config.segments.lowered?.vars?.word).toEqual({
      kind: "input",
      path: "label",
      type: "string",
    });
  });

  test("throws ConfigError when a merged layout references an unknown segment", () => {
    const merged: DslConfig = {
      ...DFLT,
      segments: MERGED_SEGMENTS,
      root: rootOf(vert(["does-not-exist"])),
    };
    expect(() => validateConfig(unauthored(merged), "<test>")).toThrow(
      ConfigError,
    );
  });

  test("throws ConfigError when a merged template references an unknown variable", () => {
    const merged: DslConfig = {
      ...DFLT,
      segments: {
        ...MERGED_SEGMENTS,
        a: mergedSegment(" {{ .does_not_exist }} "),
      },
    };
    expect(() => validateConfig(unauthored(merged), "<test>")).toThrow(
      ConfigError,
    );
  });
});
