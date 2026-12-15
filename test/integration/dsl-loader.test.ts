// [LAW:behavior-not-structure] Tests assert on the observable contract:
// either a returned DslConfig with the expected shape, or a ConfigError
// whose issues describe the problem. Tests never reach into private
// helpers — templateReads and findKeyLine are exported for direct
// unit-test coverage of their tricky bits, but everything else goes
// through parseDslConfig.

import fs from "node:fs";
import { NO_PROJECT } from "../helpers/no-project";
import os from "node:os";
import path from "node:path";
import {
  ConfigError,
  templateReads,
  findKeyLine,
  parseDslConfig,
  mergeWithDefault,
  validateRenderable,
  loadSnapshot,
  type LoadedChain,
} from "../../src/config/dsl-loader";
import type { LayerRole } from "../../src/config/layer-role";
import { writeRefusal } from "../../src/config/write-rule";
import type { ConfigSnapshot } from "../../src/config/config-snapshot";
import { brokenError, loadFile } from "../helpers/discovered-load";
import { hostOf } from "../../scripts/lib/host";
import { worldOf } from "../helpers/host";
import { discoverFixture } from "../helpers/config-fixture";
import { presenceOf } from "../../src/config/loader/unplaced";
import { SETTINGS_ANCHOR } from "../../src/config/door";
import {
  Json5EditError,
  JSON5_DIALECT,
  setValue,
} from "../../src/config/json5-edit";
import {
  EMPTY_DEFAULT,
  parseAndValidate,
} from "../../scripts/lib/draw-fixtures/parse-and-validate";
import {
  validateVariables,
  variableDeclJson,
} from "../../src/config/loader/variables";
import {
  advisory,
  type ConfigIssue,
} from "../../src/config/loader/diagnostics";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import type { DslConfig, LayoutNode } from "../../src/config/dsl-types";
import { ownDeclNames } from "../helpers/ambient-chrome";
import { rootNode, rootOf } from "../../src/config/root";

const FILE = "/tmp/test.json5";

// The bundled default supplies `gitaculous`; merging a user file on top of it is
// the real production cascade. Palettes must be allow-listed because the default
// declares `globals.palette`.
const ALL_PALETTES = new Set(listResolvablePaletteNames());
function validateAgainstDefault(source: string) {
  return parseAndValidate(FILE, source, ALL_PALETTES, DEFAULT_DSL_CONFIG);
}

// Convenience builder for vertical stacks of horizontal rows.
type Row = { segments: readonly string[]; when?: string };
const vert = (...rows: (Row | readonly string[])[]): LayoutNode => ({
  kind: "container",
  direction: "vertical",
  children: rows.map((row): LayoutNode => {
    const r: Row = Array.isArray(row) ? { segments: row } : (row as Row);
    const children = r.segments.map(
      (name): LayoutNode => ({ kind: "segment", name }),
    );
    return r.when !== undefined
      ? { kind: "container", direction: "horizontal", children, when: r.when }
      : { kind: "container", direction: "horizontal", children };
  }),
});

function expectError(source: string): ConfigError {
  try {
    parseAndValidate(FILE, source);
  } catch (err) {
    if (err instanceof ConfigError) return err;
    throw err;
  }
  throw new Error("expected ConfigError, got success");
}

function expectIssue(
  source: string,
  matcher: { path?: string | RegExp; message: string | RegExp },
): void {
  const err = expectError(source);
  const matched = err.issues.find((i) => {
    const pathOk =
      matcher.path === undefined
        ? true
        : matcher.path instanceof RegExp
          ? matcher.path.test(i.path)
          : i.path === matcher.path;
    const msgOk =
      matcher.message instanceof RegExp
        ? matcher.message.test(i.message)
        : i.message.includes(matcher.message);
    return pathOk && msgOk;
  });
  if (!matched) {
    throw new Error(
      `expected an issue matching ${JSON.stringify(matcher)}; got:\n${err.message}`,
    );
  }
}

// ─── JSON5 syntax errors ─────────────────────────────────────────────────────

describe("loadDslConfig — JSON5 syntax", () => {
  test("malformed JSON throws with line/col", () => {
    const err = expectError("{ globals: { default_separator: ");
    expect(err.issues).toHaveLength(1);
    expect(err.issues[0]!.message).toMatch(/JSON5 syntax error/);
    expect(err.issues[0]!.line).toBeGreaterThan(0);
  });

  test("trailing comma + comments are accepted (JSON5 superset)", () => {
    const cfg = parseAndValidate(
      FILE,
      `// a comment
{ globals: { default_separator: "|", }, /* trailing comma OK */ }`,
    );
    expect(cfg.globals.default_separator).toBe("|");
  });

  test("root must be an object", () => {
    expectIssue("[1, 2, 3]", {
      path: "",
      message: "Config root must be an object",
    });
  });
});

// The canonical shape of a config that declares nothing: every authored field
// empty but for the floors every resolved config carries, and nothing but the
// chrome every bar carries — the settings menu, edit mode, and the inputs they
// ensure — beside it. The synthesis gives the floor
// preset its spliced root; `root` itself stays as authored.
function expectCanonicalEmpty(cfg: DslConfig): void {
  expect(cfg.globals).toEqual({});
  expect(cfg.root).toEqual({ rows: {} });
  expect(Object.keys(cfg.styles)).toEqual(["none"]);
  expect(cfg.helpers).toEqual({});
  expect(Object.keys(cfg.presets)).toEqual(["default"]);
  for (const field of ["variables", "segments", "actions"] as const) {
    expect(ownDeclNames(Object.keys(cfg[field]))).toEqual([]);
  }
}

// ─── Top-level shape ─────────────────────────────────────────────────────────

describe("loadDslConfig — top-level shape", () => {
  test("empty config is valid", () => {
    expectCanonicalEmpty(parseAndValidate(FILE, "{}"));
  });

  test("unknown top-level keys are reported", () => {
    expectIssue(`{ wrongkey: 1 }`, {
      path: "wrongkey",
      message: 'Unknown top-level key "wrongkey"',
    });
  });

  test("globals must be an object", () => {
    expectIssue(`{ globals: "not-an-object" }`, {
      path: "globals",
      message: "globals must be an object",
    });
  });

  test("variables must be an object", () => {
    expectIssue(`{ variables: [] }`, {
      path: "variables",
      message: "variables must be an object",
    });
  });

  test("segments must be an object", () => {
    expectIssue(`{ segments: 5 }`, {
      path: "segments",
      message: "segments must be an object",
    });
  });

  test("layout key is an ordinary unknown key", () => {
    expectIssue(`{ layout: "not-array" }`, {
      path: "layout",
      message: /Unknown top-level key "layout"/,
    });
  });
});

// ─── Globals ─────────────────────────────────────────────────────────────────

describe("loadDslConfig — globals", () => {
  test("all string fields accepted", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ globals: {
        default_empty_value: "—", default_separator: " ",
      }}`,
    );
    expect(cfg.globals).toEqual({
      default_empty_value: "—",
      default_separator: " ",
    });
  });

  test("unknown globals key is reported", () => {
    expectIssue(`{ globals: { mystery: "x" } }`, {
      path: "globals.mystery",
      message: 'Unknown globals key "mystery"',
    });
  });

  test("non-string default_separator is rejected", () => {
    expectIssue(`{ globals: { default_separator: 42 } }`, {
      path: "globals.default_separator",
      message: "globals.default_separator must be a string",
    });
  });

  // Keys no globals schema ever listed: unknown wherever globals are
  // authored, and never offered as legal keys.
  const REMOVED: ReadonlyArray<readonly [string, string]> = [
    ["default_bg", ""],
    ["default_fg", ""],
    ["default_truncate_marker", ""],
    ["charset", ""],
  ];
  const WHERE: ReadonlyArray<readonly [string, (body: string) => string]> = [
    ["globals", (body) => `{ globals: { ${body} } }`],
    [
      "presets.p.globals",
      (body) => `{ presets: { p: { globals: { ${body} } } } }`,
    ],
  ];
  test.each(
    WHERE.flatMap(([at, wrap]) =>
      REMOVED.map(
        ([key, pointer]) =>
          [`${at}.${key}`, wrap(`${key}: "x"`), pointer] as const,
      ),
    ),
  )("%s is an unknown key", (path, src) => {
    const err = expectError(src);
    expect(err.issues).toHaveLength(1);
    const issue = err.issues[0]!;
    expect(issue.path).toBe(path);
    expect(issue.message).toContain(`Unknown `);
    expect(issue.message).toContain(`"${path.split(".").at(-1)}"`);
    expect(issue.line).toBe(1);
  });

  test.each(WHERE)(
    "%s: an unknown key does not offer a removed one",
    (_at, wrap) => {
      const err = expectError(wrap(`mystery: "x"`));
      const message = err.issues[0]!.message;
      expect(message).toContain('"mystery". Expected one of:');
      for (const [key] of REMOVED) expect(message).not.toContain(key);
    },
  );

  test("autoWrap accepts a boolean", () => {
    const cfg = parseAndValidate(FILE, `{ globals: { autoWrap: false } }`);
    expect(cfg.globals.autoWrap).toBe(false);
  });

  test("non-boolean autoWrap is rejected", () => {
    expectIssue(`{ globals: { autoWrap: "yes" } }`, {
      path: "globals.autoWrap",
      message: "autoWrap must be a boolean, got string",
    });
  });

  test("padding accepts an integer in range (0 is a legal value)", () => {
    const cfg = parseAndValidate(FILE, `{ globals: { padding: 0 } }`);
    expect(cfg.globals.padding).toBe(0);
    const cfg2 = parseAndValidate(FILE, `{ globals: { padding: 3 } }`);
    expect(cfg2.globals.padding).toBe(3);
  });

  test("non-integer or out-of-range padding is rejected", () => {
    for (const bad of ['"2"', "1.5", "-1", "17"]) {
      expectIssue(`{ globals: { padding: ${bad} } }`, {
        path: "globals.padding",
        message: "padding must be an integer between 0 and 16",
      });
    }
  });

  test("a non-ASCII separator loads", () => {
    expect(() =>
      parseAndValidate(FILE, `{ globals: { default_separator: " │ " } }`),
    ).not.toThrow();
  });

  test("colorCompatibility accepts each closed-enum member", () => {
    for (const depth of ["truecolor", "256", "ansi", "none"] as const) {
      const cfg = parseAndValidate(
        FILE,
        `{ globals: { colorCompatibility: "${depth}" } }`,
      );
      expect(cfg.globals.colorCompatibility).toBe(depth);
    }
  });

  test("a colorCompatibility outside the enum is rejected", () => {
    expectIssue(`{ globals: { colorCompatibility: "16m" } }`, {
      path: "globals.colorCompatibility",
      message:
        "globals.colorCompatibility must be one of: truecolor, 256, ansi, none",
    });
  });

  test('"auto" is outside the colorCompatibility enum like any other value', () => {
    expectIssue(`{ globals: { colorCompatibility: "auto" } }`, {
      path: "globals.colorCompatibility",
      message:
        "globals.colorCompatibility must be one of: truecolor, 256, ansi, none",
    });
  });
});

// ─── Variable kinds ──────────────────────────────────────────────────────────

describe("loadDslConfig — variable source kinds", () => {
  test("literal: string/number/boolean values", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ variables: {
        a: { kind: "literal", value: "hi" },
        b: { kind: "literal", value: 42 },
        c: { kind: "literal", value: true },
      }}`,
    );
    expect(cfg.variables.a).toEqual({ kind: "literal", value: "hi" });
    expect(cfg.variables.b).toEqual({ kind: "literal", value: 42 });
    expect(cfg.variables.c).toEqual({ kind: "literal", value: true });
  });

  test("literal: object value is rejected", () => {
    expectIssue(`{ variables: { a: { kind: "literal", value: { x: 1 } } } }`, {
      path: "variables.a.value",
      message: "literal value must be string|number|boolean",
    });
  });

  test("input: requires path", () => {
    expectIssue(`{ variables: { sid: { kind: "input" } } }`, {
      path: "variables.sid.path",
      message: "variables.sid.path must be a string",
    });
    const ok = parseAndValidate(
      FILE,
      `{ variables: { sid: { kind: "input", path: "session.id" } } }`,
    );
    expect(ok.variables.sid).toEqual({
      kind: "input",
      path: "session.id",
      type: "string",
    });
  });

  test("env: requires name", () => {
    expectIssue(`{ variables: { home: { kind: "env" } } }`, {
      path: "variables.home.name",
      message: "variables.home.name must be a string",
    });
  });

  test("unknown source kind is rejected", () => {
    expectIssue(`{ variables: { x: { kind: "wat" } } }`, {
      path: "variables.x.kind",
      message: 'Unknown source kind "wat"',
    });
  });

  test("missing kind is rejected", () => {
    expectIssue(`{ variables: { x: { value: "hi" } } }`, {
      path: "variables.x.kind",
      message: "variables.x.kind must be a string",
    });
  });

  test("shell: requires command + cache", () => {
    expectIssue(`{ variables: { x: { kind: "shell" } } }`, {
      path: "variables.x.command",
      message: "variables.x.command must be a string",
    });
    expectIssue(`{ variables: { x: { kind: "shell", command: "echo" } } }`, {
      path: "variables.x.cache",
      message: "shell variables must declare a cache policy",
    });
    const ok = parseAndValidate(
      FILE,
      `{ variables: { x: { kind: "shell", command: "uptime", cache: { ttl: "5s" } } } }`,
    );
    expect(ok.variables.x).toEqual({
      kind: "shell",
      command: "uptime",
      cache: { kind: "ttl", ttl: "5s" },
    });
  });

  // [LAW:one-type-per-behavior] One rule for a path inside the checkout,
  // whoever writes it: a plugin's `data.checkout` and a user's file path.
  test("file: a { checkout } path is relative to the session's checkout, and stays inside it", () => {
    const file = (p: string) =>
      `{ variables: { x: { kind: "file", path: ${p}, cache: { never: true } } } }`;
    expect(
      parseAndValidate(FILE, file(`{ checkout: ".lit/state.json" }`)).variables
        .x,
    ).toMatchObject({ path: { checkout: ".lit/state.json" } });
    for (const outside of ["../x", "/etc/x", "~/x", "a/../../x", ""])
      expectIssue(file(`{ checkout: ${JSON.stringify(outside)} }`), {
        path: "variables.x.path.checkout",
        message: "must be a path inside the checkout",
      });
    expectIssue(file(`{ checkout: "x", extra: 1 }`), {
      path: "variables.x.path",
      message: "variables.x.path must be a path string, or { checkout",
    });
  });

  test("file: requires path + cache; readMode optional", () => {
    expectIssue(`{ variables: { x: { kind: "file" } } }`, {
      path: "variables.x.path",
      message: "variables.x.path must be a path string",
    });
    // The loader parses a path and does not judge it: the host refuses a
    // relative one where the run is subscribed.
    expect(
      parseAndValidate(
        FILE,
        `{ variables: { x: { kind: "file", path: "status.json", cache: { never: true } } } }`,
      ).variables.x,
    ).toMatchObject({ path: "status.json" });
    const ok = parseAndValidate(
      FILE,
      `{ variables: { x: { kind: "file", path: "/etc/hostname", readMode: "first-line", cache: { watch_file: "/etc/hostname" } } } }`,
    );
    expect(ok.variables.x).toEqual({
      kind: "file",
      path: "/etc/hostname",
      readMode: "first-line",
      cache: { kind: "watch_file", watch_file: "/etc/hostname" },
    });
  });

  test("file: invalid readMode rejected", () => {
    expectIssue(
      `{ variables: { x: { kind: "file", path: "/x", readMode: "weird", cache: { ttl: "5s" } } } }`,
      {
        path: "variables.x.readMode",
        message: "variables.x.readMode must be one of: whole, first-line",
      },
    );
  });

  // [LAW:no-silent-failure] A template variable is a computed that tracks what
  // it reads, so a `cache:` — once accepted and never passed to the runtime —
  // would change nothing; it is refused with that reason, once.
  test("template: requires template, and a cache is an unknown key", () => {
    expectIssue(`{ variables: { x: { kind: "template" } } }`, {
      path: "variables.x.template",
      message: "variables.x.template must be a string",
    });
    const refused = expectError(
      `{ variables: { x: { kind: "template", template: "{{ .y }}", cache: { depends_on: ["y"] } }, y: { kind: "literal", value: "1" } } }`,
    ).issues.filter((i) => i.path === "variables.x.cache");
    expect(refused.map((i) => i.message)).toEqual([
      'Unknown template variable key "cache". Expected one of: kind, template, type, default',
    ]);
    const source = `{ variables: { cwd_short: { kind: "template", template: "static" } } }`;
    const ok = parseAndValidate(FILE, source);
    expect(ok.variables.cwd_short).toEqual({
      kind: "template",
      template: "static",
      type: "string",
    });
    expect(
      parseDslConfig(FILE, source).variables?.cwd_short,
    ).not.toHaveProperty("type");
  });

  test("template: a type is one an input may have", () => {
    const ok = parseAndValidate(
      FILE,
      `{ variables: { age: { kind: "template", type: "number", template: "{{ 1 }}" } } }`,
    );
    expect(ok.variables.age).toEqual({
      kind: "template",
      type: "number",
      template: "{{ 1 }}",
    });
    expectIssue(
      `{ variables: { age: { kind: "template", type: "date", template: "{{ 1 }}" } } }`,
      { path: "variables.age.type", message: "variables.age.type" },
    );
  });

  test("template: its default is of its type, as an input's is", () => {
    const ok = parseAndValidate(
      FILE,
      `{ variables: { eta: { kind: "template", type: "number", template: "{{ 1 }}", default: -1 } } }`,
    );
    expect(ok.variables.eta).toMatchObject({ type: "number", default: -1 });
    expectIssue(
      `{ variables: { eta: { kind: "template", type: "number", template: "{{ 1 }}", default: "never" } } }`,
      { path: "variables.eta.default", message: "default must be a number" },
    );
    expectIssue(
      `{ variables: { eta: { kind: "template", template: "{{ 1 }}", default: -1 } } }`,
      { path: "variables.eta.default", message: "default must be a string" },
    );
  });

  // An input's path points into the payload, an open document: the hook
  // carries fields this build does not enumerate (CheckedHookData's index
  // signature), and plugin sources add roots, so no closed domain exists to
  // refuse a path against — the same reason an env variable's `name` is a
  // free string. A path nothing writes reads the declared default.
  test("input: any path string loads — the payload is the reader's business", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ variables: { "block.etaMinutes": { kind: "input", path: "block.etaMinutes", type: "number", default: -2 } } }`,
    );
    expect(cfg.variables["block.etaMinutes"]).toMatchObject({
      kind: "input",
      path: "block.etaMinutes",
    });
  });

  test("time: requires layout", () => {
    expectIssue(`{ variables: { now: { kind: "time" } } }`, {
      path: "variables.now.layout",
      message: "variables.now.layout must be a string",
    });
  });

  // [LAW:no-silent-failure] A time variable reads its render's instant, so a
  // `cache:` — once its ttl — would change nothing; it is refused with that
  // reason, once, rather than accepted and ignored.
  test("time: a cache is an unknown key", () => {
    const refused = expectError(
      `{ variables: { now: { kind: "time", layout: "15:04", cache: { ttl: "5s" } } } }`,
    ).issues.filter((i) => i.path === "variables.now.cache");
    expect(refused.map((i) => i.message)).toEqual([
      'Unknown time variable key "cache". Expected one of: kind, layout, default',
    ]);
    const ok = parseAndValidate(
      FILE,
      `{ variables: { now: { kind: "time", layout: "15:04", default: "--:--" } } }`,
    );
    expect(ok.variables.now).toEqual({
      kind: "time",
      layout: "15:04",
      default: "--:--",
    });
  });

  // [LAW:no-ambient-temporal-coupling] A cache policy re-runs its source when
  // a stored value changes; the instant changes every frame and is stored
  // nowhere, so a policy reading it — directly, through a variable over it, or
  // through a helper — is refused at its path, pointing at a period.
  describe("a cache policy that reads the instant is refused", () => {
    const TTL = 'cache: { ttl: "<duration>" }';
    const shell = (cache: string) =>
      `{ kind: "shell", command: "echo", cache: ${cache} }`;

    test.each([
      [
        "calls a clock function",
        `{ key: '{{ now | date "15:04" }}' }`,
        'cache.key calls "now"',
      ],
      [
        "calls one through a helper",
        `{ key: '{{ template "stamp" . }}' }`,
        'cache.key calls "now"',
      ],
      [
        "reads a time variable",
        `{ key: "{{ .clock }}" }`,
        'cache.key reads "clock", which is a time variable',
      ],
      [
        "reads a template over the instant",
        `{ key: "{{ .ago }}" }`,
        'cache.key reads "ago", which calls "now"',
      ],
      [
        "depends on a time variable",
        `{ depends_on: ["clock"] }`,
        'cache.depends_on names "clock", which is a time variable',
      ],
      [
        "depends on a template over a time variable",
        `{ depends_on: ["shown"] }`,
        'cache.depends_on names "shown", which reads "clock", which is a time variable',
      ],
    ])("a policy that %s", (_, cache, message) => {
      const err = expectError(`{
        helpers: { stamp: "{{ unixEpoch now }}" },
        variables: {
          clock: { kind: "time", layout: "15:04" },
          ago: { kind: "template", template: "{{ now }}" },
          shown: { kind: "template", template: "{{ .clock }}" },
          s: ${shell(cache)},
        },
      }`);
      const issue = err.issues.find((i) =>
        i.path.startsWith("variables.s.cache"),
      );
      expect(issue?.message).toContain(message);
      expect(issue?.message).toContain(TTL);
    });

    test("a segment's local source too, at its own path", () => {
      expectIssue(
        `{ segments: { seg: { template: "x", vars: { s: ${shell(`{ key: "{{ now }}" }`)} } } } }`,
        {
          path: "segments.seg.vars.s.cache.key",
          message: 'cache.key calls "now"',
        },
      );
    });

    // A date function of its arguments formats a stored value: no instant.
    test("a key formatting a stored time loads", () => {
      const ok = parseAndValidate(
        FILE,
        `{ variables: {
          stamp: { kind: "input", path: "stamp" },
          s: ${shell(`{ key: '{{ date "2006-01-02" .stamp }}{{ duration 60 }}' }`)},
        } }`,
      );
      expect(Object.keys(ok.variables)).toContain("s");
    });

    // A field, a variable and a string literal named like a clock function
    // call nothing.
    test("a key naming the instant without reading it loads", () => {
      const ok = parseAndValidate(
        FILE,
        `{ variables: {
          now: { kind: "literal", value: "x" },
          s: ${shell(`{ key: '{{ .now }}{{ $now := 1 }}{{ "now" }}' }`)},
        } }`,
      );
      expect(Object.keys(ok.variables)).toContain("s");
    });
  });

  test("git: an unknown source kind like any other", () => {
    expectIssue(`{ variables: { b: { kind: "git", field: "branch" } } }`, {
      path: "variables.b.kind",
      message: 'Unknown source kind "git"',
    });
  });

  // A kind spelling an Object.prototype member names no arm.
  test("a kind named after an Object.prototype member is an unknown kind", () => {
    expectIssue(`{ variables: { b: { kind: "constructor" } } }`, {
      path: "variables.b.kind",
      message: 'Unknown source kind "constructor"',
    });
  });
});

// ─── Unknown keys on a variable declaration ──────────────────────────────────

// [LAW:behavior-not-structure] brandon-config-9li: a variable arm was the one
// declaration family that accepted a key it had no meaning for — a typo, or a
// field belonging to a different arm — while a segment, a `globals`, a layout node
// and a `cache:` all rejected it. These pin the rejection at the BEHAVIOUR: the
// author's mistake is named, whichever arm they made it in.
describe("loadDslConfig — unknown keys on a variable declaration", () => {
  test("a field from another arm is rejected, listing the arm's own keys", () => {
    // The ticket's own repro: readMode is a file-reader fact with no meaning on a
    // shell source, and `config OK` was the answer for as long as it went unread.
    expectIssue(
      `{ variables: { x: { kind: "shell", command: "echo hi", readMode: "first-line", cache: { never: true }, default: "" } } }`,
      {
        path: "variables.x.readMode",
        message:
          'Unknown shell variable key "readMode". Expected one of: kind, command, env, parse, cache, default',
      },
    );
  });

  test("a typo'd field name is rejected, not silently dropped", () => {
    expectIssue(
      `{ variables: { x: { kind: "shell", command: "echo", cache: { never: true }, defualt: "n/a" } } }`,
      {
        path: "variables.x.defualt",
        message: 'Unknown shell variable key "defualt"',
      },
    );
    expectIssue(
      `{ variables: { t: { kind: "state", key: "theme", fallback: "x" } } }`,
      {
        path: "variables.t.fallback",
        message:
          'Unknown state variable key "fallback". Expected one of: kind, key, default',
      },
    );
  });

  test("the message names the arm the author wrote, not the union", () => {
    // A `path` on a shell source is an author reaching for the file arm; the fix
    // is a different `kind`, so the error has to say which arm it is judging.
    expectIssue(
      `{ variables: { x: { kind: "shell", command: "echo", path: "/etc/hostname", cache: { never: true } } } }`,
      {
        path: "variables.x.path",
        message:
          'Unknown shell variable key "path". Expected one of: kind, command, env, parse, cache, default',
      },
    );
    // …and the same key IS legal on the arm that owns it.
    expect(
      parseAndValidate(
        FILE,
        `{ variables: { x: { kind: "file", path: "/etc/hostname", readMode: "first-line", cache: { never: true } } } }`,
      ).variables.x,
    ).toMatchObject({ kind: "file", readMode: "first-line" });
  });

  test("the discriminator itself is legal on every arm", () => {
    // `kind` is the one key no arm's field map lists; an arm that rejected it
    // would reject every declaration in the language.
    for (const decl of [
      `{ kind: "literal", value: "v" }`,
      `{ kind: "input", path: "session_id" }`,
      `{ kind: "env", name: "HOME" }`,
      `{ kind: "file", path: "/p", cache: { never: true } }`,
      `{ kind: "shell", command: "echo", cache: { never: true } }`,
      `{ kind: "template", template: "x" }`,
      `{ kind: "time", layout: "15:04" }`,
      `{ kind: "state", key: "picked" }`,
    ]) {
      expect(
        parseAndValidate(FILE, `{ variables: { x: ${decl} } }`).variables.x,
      ).toMatchObject({ kind: expect.any(String) });
    }
  });

  test("an unknown key earns exactly one error", () => {
    const err = expectError(
      `{ variables: { x: { kind: "shell", command: "echo", regex: "v([0-9]+)", cache: { never: true } } } }`,
    );
    const about = err.issues.filter((i) => i.path === "variables.x.regex");
    expect(about).toHaveLength(1);
    expect(about[0]!.message).toContain('Unknown shell variable key "regex"');
  });

  test("every arm's rejection matches the schema it publishes", () => {
    // [LAW:one-source-of-truth] The bug was the emitted JSON schema already
    // closing each arm (additionalProperties: false) while the loader left it
    // open. This walks the published schema and asserts the loader agrees: for
    // every arm, a key the schema does not list is a load error.
    const schema = variableDeclJson() as {
      anyOf: ReadonlyArray<{
        properties: Record<string, { const?: string }>;
        required: readonly string[];
        additionalProperties: boolean;
      }>;
    };
    expect(schema.anyOf.length).toBeGreaterThan(0);
    for (const armSchema of schema.anyOf) {
      expect(armSchema.additionalProperties).toBe(false);
      const kind = armSchema.properties.kind!.const!;
      const keys = Object.keys(armSchema.properties);
      expect(keys).toContain("kind");
      expectIssue(
        `{ variables: { x: { ${keys
          .filter((k) => k !== "kind")
          .map((k) => `${k}: null`)
          .join(
            ", ",
          )}${keys.length > 1 ? ", " : ""}kind: "${kind}", zzz_not_a_key: 1 } } }`,
        {
          path: "variables.x.zzz_not_a_key",
          message: `Unknown ${kind} variable key "zzz_not_a_key". Expected one of: ${keys.join(", ")}`,
        },
      );
    }
  });
});

// ─── Parse step ──────────────────────────────────────────────────────────────

// [LAW:behavior-not-structure] The parse step is a present-key union like
// `cache:`; these pin the loader's contract for it — each arm, exactly-one,
// the retired `regex:` spelling, the pattern proofs, and `default` living in
// the arm's output domain — through the real parse→validate entry.
describe("loadDslConfig — the parse step of shell/file sources", () => {
  const shell = (fields: string) =>
    `{ variables: { x: { kind: "shell", command: "echo", cache: { never: true }${fields ? `, ${fields}` : ""} } } }`;

  test("each arm loads and is recorded as written", () => {
    expect(
      parseAndValidate(FILE, shell(`parse: { text: true }`)).variables.x,
    ).toEqual({
      kind: "shell",
      command: "echo",
      cache: { kind: "never", never: true },
      parse: { text: true },
    });
    expect(
      parseAndValidate(FILE, shell(`parse: { regex: "v([0-9]+)" }`)).variables
        .x,
    ).toMatchObject({ parse: { regex: "v([0-9]+)" } });
    expect(
      parseAndValidate(FILE, shell(`parse: { json: true }`)).variables.x,
    ).toMatchObject({ parse: { json: true } });
  });

  test("an absent parse stays absent (declareOne reads it as the text arm)", () => {
    expect(parseAndValidate(FILE, shell(``)).variables.x).not.toHaveProperty(
      "parse",
    );
  });

  test("two arms at once → exactly one of", () => {
    expectIssue(shell(`parse: { text: true, json: true }`), {
      path: "variables.x.parse",
      message:
        "parse must declare exactly one of: text, regex, json (found: text, json)",
    });
  });

  test("an unknown parse key names the vocabulary", () => {
    expectIssue(shell(`parse: { format: "json" }`), {
      path: "variables.x.parse.format",
      message:
        'Unknown parse key "format". Expected exactly one of: text, regex, json',
    });
  });

  test("a top-level regex: is an unknown key, not an alias", () => {
    expectIssue(shell(`regex: "v([0-9]+)"`), {
      path: "variables.x.regex",
      message: 'Unknown shell variable key "regex"',
    });
  });

  test("the text/json flags must be the literal true", () => {
    expectIssue(shell(`parse: { json: "yes" }`), {
      path: "variables.x.parse.json",
      message: "parse.json must be the literal boolean true",
    });
    expectIssue(shell(`parse: { text: 1 }`), {
      path: "variables.x.parse.text",
      message: "parse.text must be the literal boolean true",
    });
  });

  test("a malformed json flag is ONE issue: its default still reads in the json domain", () => {
    const err = expectError(shell(`parse: { json: "yes" }, default: { a: 1 }`));
    expect(err.issues.map((i) => i.path)).toEqual(["variables.x.parse.json"]);
  });

  test("an unrecognised parse key is not the json arm: a document default is rejected beside it", () => {
    const err = expectError(
      shell(`parse: { format: "json" }, default: { a: 1 }`),
    );
    expect(err.issues.map((i) => i.path).sort()).toEqual([
      "variables.x.default",
      "variables.x.parse",
      "variables.x.parse.format",
    ]);
    expect(
      err.issues.find((i) => i.path === "variables.x.default")?.message,
    ).toContain("must be a string");
  });

  test("a regex is any pattern string: the host judges whether it compiles and captures", () => {
    for (const pattern of ["(", "v[0-9]+"])
      expect(
        parseAndValidate(
          FILE,
          shell(`parse: { regex: ${JSON.stringify(pattern)} }`),
        ).variables.x,
      ).toMatchObject({ parse: { regex: pattern } });
    expectIssue(shell(`parse: { regex: 42 }`), {
      path: "variables.x.parse.regex",
      message: "parse.regex must be a pattern string",
    });
  });

  test("default lives in the arm's output domain: a string under text/regex", () => {
    expectIssue(shell(`default: 3`), {
      path: "variables.x.default",
      message: "variables.x.default must be a string",
    });
    expectIssue(shell(`parse: { regex: "(x)" }, default: { a: 1 }`), {
      path: "variables.x.default",
      message: "variables.x.default must be a string",
    });
    expect(
      parseAndValidate(FILE, shell(`parse: { regex: "(x)" }, default: "—"`))
        .variables.x,
    ).toMatchObject({ default: "—" });
  });

  test("default lives in the arm's output domain: a JSON document under json", () => {
    expect(
      parseAndValidate(
        FILE,
        shell(`parse: { json: true }, default: { spent: 0, tags: ["a"] }`),
      ).variables.x,
    ).toMatchObject({ default: { spent: 0, tags: ["a"] } });
    // A JSON scalar is a document too; null is not a fallback anyone can read.
    expect(
      parseAndValidate(FILE, shell(`parse: { json: true }, default: "plain"`))
        .variables.x,
    ).toMatchObject({ default: "plain" });
    expectIssue(shell(`parse: { json: true }, default: null`), {
      path: "variables.x.default",
      message: "variables.x.default must be a JSON value",
    });
    // A programmatic config can hand the stamp an object JSON5 never produces;
    // an exotic object with no own enumerable fields is not a document.
    const issues: ConfigIssue[] = [];
    validateVariables(
      {
        source: "",
        issues,
        allowedPalettes: new Set(),
        groups: [],
        unplaced: [],
        inherited: [],
      },
      "variables",
      {
        x: {
          kind: "shell",
          command: "echo",
          parse: { json: true },
          cache: { never: true },
          default: new Date(0),
        },
      },
    );
    expect(issues).toContainEqual(
      expect.objectContaining({
        path: "variables.x.default",
        message: expect.stringContaining("must be a JSON value"),
      }),
    );
  });

  test("a json source's fields are dotted reads the cross-ref check accepts; a text source's are not", () => {
    const withSeg = (vars: string) =>
      `{ variables: { ${vars} }, segments: { s: { template: "{{ .budget.spent }}/{{ .budget.limits.daily }}" } }, root: { h: ["s"] } }`;
    expect(() =>
      parseAndValidate(
        FILE,
        withSeg(
          `budget: { kind: "shell", command: "echo", parse: { json: true }, cache: { never: true } }`,
        ),
      ),
    ).not.toThrow();
    expectIssue(
      withSeg(
        `budget: { kind: "shell", command: "echo", cache: { never: true } }`,
      ),
      {
        path: "segments.s.template",
        message: 'Template references unknown variable ".budget.spent"',
      },
    );
    // A segment-local document is namespaced like any local.
    expect(() =>
      parseAndValidate(
        FILE,
        `{ segments: { s: { template: "{{ .s.doc.a }}", vars: { doc: { kind: "file", path: "/p", parse: { json: true }, cache: { never: true } } } } }, root: { h: ["s"] } }`,
      ),
    ).not.toThrow();
  });

  test("file sources take the same parse step beside readMode", () => {
    const ok = parseAndValidate(
      FILE,
      `{ variables: { x: { kind: "file", path: "/p", readMode: "first-line", parse: { json: true }, cache: { never: true } } } }`,
    );
    expect(ok.variables.x).toMatchObject({
      readMode: "first-line",
      parse: { json: true },
    });
  });
});

// ─── Cache policies ──────────────────────────────────────────────────────────

describe("loadDslConfig — cache policies", () => {
  const base = (cache: string) =>
    `{ variables: { x: { kind: "shell", command: "echo", cache: ${cache} } } }`;

  test("ttl: requires duration string format", () => {
    expectIssue(base(`{ ttl: "forever" }`), {
      path: "variables.x.cache.ttl",
      message: "cache.ttl must be a duration string",
    });
    const ok = parseAndValidate(FILE, base(`{ ttl: "100ms" }`));
    expect(ok.variables.x).toEqual({
      kind: "shell",
      command: "echo",
      cache: { kind: "ttl", ttl: "100ms" },
    });
  });

  test("watch_file: a path string, judged by the host and not here", () => {
    expectIssue(base(`{ watch_file: 7 }`), {
      path: "variables.x.cache.watch_file",
      message: "cache.watch_file must be a path string",
    });
    expect(
      parseAndValidate(FILE, base(`{ watch_file: "~/.cache/b.json" }`))
        .variables.x,
    ).toMatchObject({ cache: { watch_file: "~/.cache/b.json" } });
  });

  test("watch_file: { checkout } names a path inside the session's checkout", () => {
    expect(
      parseAndValidate(
        FILE,
        base(`{ watch_file: { checkout: ".lit/s.json" } }`),
      ).variables.x,
    ).toMatchObject({ cache: { watch_file: { checkout: ".lit/s.json" } } });
    expectIssue(base(`{ watch_file: { checkout: "../s.json" } }`), {
      path: "variables.x.cache.watch_file.checkout",
      message: `cache.watch_file.checkout "../s.json" must be a path inside the checkout`,
    });
  });

  test("depends_on: array of strings", () => {
    expectIssue(base(`{ depends_on: "branch" }`), {
      path: "variables.x.cache.depends_on",
      message: "cache.depends_on must be an array of variable-name strings",
    });
    expectIssue(base(`{ depends_on: [1, 2] }`), {
      path: "variables.x.cache.depends_on",
      message: "cache.depends_on must be an array of variable-name strings",
    });
  });

  test("never: must be literal true", () => {
    expectIssue(base(`{ never: false }`), {
      path: "variables.x.cache.never",
      message: "cache.never must be the literal boolean true",
    });
    const ok = parseAndValidate(
      FILE,
      `{ variables: { x: { kind: "shell", command: "x", cache: { never: true } } } }`,
    );
    expect(ok.variables.x).toEqual({
      kind: "shell",
      command: "x",
      cache: { kind: "never", never: true },
    });
  });

  test("zero cache keys rejected", () => {
    expectIssue(base(`{}`), {
      path: "variables.x.cache",
      message: "cache must declare exactly one of",
    });
  });

  test("multiple cache keys rejected", () => {
    expectIssue(base(`{ ttl: "5s", never: true }`), {
      path: "variables.x.cache",
      message: /found:.*ttl.*never|found:.*never.*ttl/,
    });
  });

  test("unknown cache key rejected", () => {
    expectIssue(base(`{ forever: true }`), {
      path: "variables.x.cache.forever",
      message: 'Unknown cache key "forever"',
    });
  });

  test("a key named like an Object.prototype member is an unknown cache key", () => {
    expectIssue(base(`{ constructor: true }`), {
      path: "variables.x.cache.constructor",
      message: 'Unknown cache key "constructor"',
    });
  });
});

// ─── Segments ────────────────────────────────────────────────────────────────

describe("loadDslConfig — segments", () => {
  test("template required for a segment no base declares", () => {
    expectIssue(`{ segments: { cwd: {} } }`, {
      path: "segments.cwd.template",
      message:
        "segments.cwd declares no template — only a segment the bundled default declares may omit it",
    });
  });

  // [LAW:single-enforcer] The parse is where a delta is stamped: a name in
  // the inherited set may omit its template, any other name may not.
  test("a delta over an inherited name may omit its template; any other name may not", () => {
    const parse = (source: string) =>
      parseDslConfig("<test>", source, new Set(["nord"]), new Set(["cwd"]));
    expect(
      parse(`{ segments: { cwd: { palette: "nord" } } }`).segments,
    ).toEqual({
      cwd: { palette: "nord" },
    });
    expect(() => parse(`{ segments: { mine: { palette: "nord" } } }`)).toThrow(
      /segments\.mine declares no template/,
    );
  });

  test("width: 'auto', 'fill', or positive int", () => {
    expectIssue(`{ segments: { x: { template: "t", width: 0 } } }`, {
      path: "segments.x.width",
      message: 'width must be "auto", "fill", or a positive integer',
    });
    expectIssue(`{ segments: { x: { template: "t", width: "wide" } } }`, {
      path: "segments.x.width",
      message: 'width must be "auto", "fill", or a positive integer',
    });
    // brandon-layout-0c2: "fill" is the third member — a segment that takes the
    // row's leftover width. Accepted here; what it MEANS is pinned in
    // test/integration/layout-fill.test.ts against serialized columns.
    expect(
      parseAndValidate(
        FILE,
        `{ segments: { x: { template: "t", width: "fill" } } }`,
      ).segments.x!.width,
    ).toBe("fill");
    const ok = parseAndValidate(
      FILE,
      `{ segments: { x: { template: "t", width: 12 }, y: { template: "u", width: "auto" } } }`,
    );
    expect(ok.segments.x!.width).toBe(12);
    expect(ok.segments.y!.width).toBe("auto");
  });

  test("justify: closed set", () => {
    expectIssue(`{ segments: { x: { template: "t", justify: "middle" } } }`, {
      path: "segments.x.justify",
      message: "segments.x.justify must be one of: left, center, right",
    });
  });

  test("truncate: closed set", () => {
    expectIssue(`{ segments: { x: { template: "t", truncate: "nope" } } }`, {
      path: "segments.x.truncate",
      message: "segments.x.truncate must be one of: right, left, middle",
    });
  });

  test("unknown segment key reported", () => {
    expectIssue(`{ segments: { x: { template: "t", mystery: 1 } } }`, {
      path: "segments.x.mystery",
      message: 'Unknown segment key "mystery"',
    });
  });

  test("optional fields preserved when valid", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ segments: { context: {
        template: "{{ .context_percent }}%",
        width: 6, justify: "right", truncate: "middle",
        bg: "warning", fg: "auto 60%",
        when: "{{ gt .context_percent 0 }}",
      }}, variables: { context_percent: { kind: "input", path: "context.percent" } } }`,
    );
    expect(cfg.segments.context).toEqual({
      template: "{{ .context_percent }}%",
      width: 6,
      justify: "right",
      truncate: "middle",
      bg: "warning",
      fg: "auto 60%",
      when: "{{ gt .context_percent 0 }}",
      vars: {},
      partials: {},
    });
  });
});

// ─── Per-segment palette switch (3rq.2) ──────────────────────────────────────

describe("loadDslConfig — palette switch", () => {
  // Inject a tiny set so validation behavior is independent of registry
  // contents; "real" names (gruvbox/monokai/nord) exercise the default path.
  const ALLOWED = new Set(["gruvbox", "monokai", "solar"]);

  test("globals.palette is preserved when a known name", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ globals: { palette: "gruvbox" }, segments: { cwd: { template: "t" } } }`,
    );
    expect(cfg.globals.palette).toBe("gruvbox");
  });

  test("per-segment palette is preserved when a known name", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ globals: { palette: "gruvbox" }, segments: {
        cwd: { template: "t" },
        toolbar: { template: "u", palette: "monokai" },
      } }`,
    );
    expect(cfg.segments.cwd!.palette).toBeUndefined();
    expect(cfg.segments.toolbar!.palette).toBe("monokai");
  });

  test("unknown globals palette fails loudly at load", () => {
    expectIssue(`{ globals: { palette: "nope" } }`, {
      path: "globals.palette",
      message: 'Unknown palette "nope"',
    });
  });

  test("unknown per-segment palette fails loudly at load", () => {
    expectIssue(`{ segments: { x: { template: "t", palette: "nope" } } }`, {
      path: "segments.x.palette",
      message: 'Unknown palette "nope"',
    });
  });

  test("unknown palette issue carries a source line", () => {
    const err = expectError(`{\n  globals: {\n    palette: "nope",\n  },\n}`);
    const issue = err.issues.find((i) => i.path === "globals.palette");
    expect(issue?.line).toBe(3);
  });

  test("palette must be a string", () => {
    expectIssue(`{ globals: { palette: 7 } }`, {
      path: "globals.palette",
      message: "globals.palette must be a string",
    });
  });

  test("injected allowed set overrides the default registry", () => {
    // A name in the injected set passes even though it is not a real theme.
    const ok = parseAndValidate(
      FILE,
      `{ globals: { palette: "solar" } }`,
      ALLOWED,
    );
    expect(ok.globals.palette).toBe("solar");

    // A real theme name fails when the injected set excludes it — proving the
    // injected set is authoritative, not merely additive.
    const err = (() => {
      try {
        parseAndValidate(FILE, `{ globals: { palette: "nord" } }`, ALLOWED);
      } catch (e) {
        if (e instanceof ConfigError) return e;
        throw e;
      }
      throw new Error("expected ConfigError");
    })();
    expect(err.issues.some((i) => i.path === "globals.palette")).toBe(true);
  });
});

// ─── Old layout spellings ────────────────────────────────────────────────────

describe("loadDslConfig — old layout spellings", () => {
  test("any layout: value is an unknown top-level key", () => {
    expectIssue(`{ segments: { a: { template: "x" } }, layout: [["a"]] }`, {
      path: "layout",
      message: /Unknown top-level key "layout"/,
    });
  });

  test("kind: cells in root is an unknown node kind", () => {
    expectIssue(
      `{ segments: { a: { template: "x" } }, root: { kind: "cells", segments: ["a"] } }`,
      {
        path: "root.kind",
        message: /a layout node "kind" must be/,
      },
    );
  });
});

// ─── Old built-in segment names ──────────────────────────────────────────────

describe("loadDslConfig — old built-in segment names", () => {
  const errOf = (src: string) => {
    try {
      validateAgainstDefault(src);
    } catch (e) {
      if (e instanceof ConfigError) return e;
      throw e;
    }
    throw new Error("expected ConfigError, got success");
  };

  test("a root ref to an old name does not match any declared segment", () => {
    const issue = errOf(`{ root: { seg: "gitTaculous" } }`).issues.find(
      (i) => i.path === "root",
    )!;
    expect(issue.message).toMatch(/gitTaculous/);
    expect(issue.message).not.toMatch(/renamed/);
  });

  test("the new name resolves against the bundled default", () => {
    expect(() =>
      validateAgainstDefault(`{ root: { seg: "gitaculous" } }`),
    ).not.toThrow();
  });

  test("an old name in a root is an undeclared segment like any other", () => {
    expect(() =>
      validateAgainstDefault(`{ root: { h: ["directory", "ticket"] } }`),
    ).toThrow(/root entry "ticket" does not match any declared segment/);
  });

  test("a root ref naming an old segment does not match a declared one", () => {
    expect(() =>
      validateAgainstDefault(`{ root: { h: ["directory", "ceiling"] } }`),
    ).toThrow(/ceiling/);
  });

  // A tree op's anchor and removal target are placement ids, checked by
  // the click that runs them, not at load — an old name there loads.
  test.each([
    `{ actions: { p: { persist: "presets.compact.root", insertSegment: "model", anchor: "ceiling", relation: "after" } } }`,
    `{ actions: { p: { persist: "presets.compact.root", removeSegment: "ceiling" } } }`,
  ])("a tree op naming an old segment loads: %s", (src) => {
    expect(() => validateAgainstDefault(src)).not.toThrow();
  });

  test("a segments delta naming an old segment is an unknown segment key", () => {
    expect(() =>
      validateAgainstDefault(`{ segments: { ceiling: { template: "x" } } }`),
    ).not.toThrow(/was removed/);
  });

  test.each([
    ["a segments delta", `{ segments: { git: { palette: "nord" } } }`],
    [
      "a palette persist target",
      `{ actions: { p: { persist: "segments.git.palette", to: "nord" } } }`,
    ],
  ])("%s naming an old segment names no declared segment", (_, src) => {
    expect(
      errOf(src)
        .issues.map((i) => i.message)
        .join("\n"),
    ).toMatch(/git/);
    expect(
      errOf(src)
        .issues.map((i) => i.message)
        .join("\n"),
    ).not.toMatch(/renamed/);
  });

  test("a prototype key is not a rename", () => {
    const err = errOf(`{ root: { seg: "constructor" } }`);
    expect(err.issues.map((i) => i.message).join("\n")).not.toMatch(/renamed/);
  });
});

// ─── Option A shape grammar (2de.15) ─────────────────────────────────────────

describe("loadDslConfig — A-grammar (seg/h/v)", () => {
  test("bare string lowers to a segment ref", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ segments: { a: { template: "x" } }, root: "a" }`,
    );
    expect(cfg.root).toEqual(rootOf({ kind: "segment", name: "a" }));
  });

  test("{ seg } lowers to a segment node", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ segments: { a: { template: "x" } }, root: { seg: "a" } }`,
    );
    expect(cfg.root).toEqual(rootOf({ kind: "segment", name: "a" }));
  });

  test("{ seg, when } preserves the predicate", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ segments: { a: { template: "x" } }, root: { seg: "a", when: "{{ true }}" } }`,
    );
    expect(cfg.root).toEqual(
      rootOf({ kind: "segment", name: "a", when: "{{ true }}" }),
    );
  });

  test("{ h: [...] } lowers to a horizontal container", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ segments: { a: { template: "x" }, b: { template: "y" } }, root: { h: ["a", "b"] } }`,
    );
    expect(cfg.root).toEqual(
      rootOf({
        kind: "container",
        direction: "horizontal",
        children: [
          { kind: "segment", name: "a" },
          { kind: "segment", name: "b" },
        ],
      }),
    );
  });

  test("{ v: [...] } lowers to a vertical container", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ segments: { a: { template: "x" }, b: { template: "y" } }, root: { v: ["a", "b"] } }`,
    );
    expect(cfg.root).toEqual(
      rootOf({
        kind: "container",
        direction: "vertical",
        children: [
          { kind: "segment", name: "a" },
          { kind: "segment", name: "b" },
        ],
      }),
    );
  });

  test("nested h-in-v-in-h lowers to the expected canonical tree", () => {
    const cfg = parseAndValidate(
      FILE,
      `{
        segments: { a: { template: "x" }, b: { template: "y" }, c: { template: "z" } },
        root: { h: [{ v: ["a", { h: ["b", "c"] }] }] },
      }`,
    );
    expect(cfg.root).toEqual(
      rootOf({
        kind: "container",
        direction: "horizontal",
        children: [
          {
            kind: "container",
            direction: "vertical",
            children: [
              { kind: "segment", name: "a" },
              {
                kind: "container",
                direction: "horizontal",
                children: [
                  { kind: "segment", name: "b" },
                  { kind: "segment", name: "c" },
                ],
              },
            ],
          },
        ],
      }),
    );
  });

  test("{ h, when } preserves the predicate on the container", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ segments: { a: { template: "x" } }, root: { h: ["a"], when: "{{ true }}" } }`,
    );
    expect(cfg.root).toEqual(
      rootOf({
        kind: "container",
        direction: "horizontal",
        children: [{ kind: "segment", name: "a" }],
        when: "{{ true }}",
      }),
    );
  });

  test("bijectivity: A-grammar and canonical spelling lower to identical trees", () => {
    // [LAW:one-source-of-truth] Both spellings must produce the SAME canonical
    // tree — they are two representations of one grammar, not two grammars.
    const canonical = parseAndValidate(
      FILE,
      `{
        segments: { a: { template: "x" }, b: { template: "y" }, c: { template: "z" } },
        root: { kind: "container", direction: "vertical", children: [
          { kind: "container", direction: "horizontal", children: [
            { kind: "segment", name: "a" },
            { kind: "segment", name: "b" },
          ]},
          { kind: "segment", name: "c" },
        ]},
      }`,
    );
    const terse = parseAndValidate(
      FILE,
      `{
        segments: { a: { template: "x" }, b: { template: "y" }, c: { template: "z" } },
        root: { v: [{ h: ["a", "b"] }, "c"] },
      }`,
    );
    expect(terse.root).toEqual(canonical.root);
  });

  test("A-grammar inside group children composes correctly", () => {
    const cfg = parseAndValidate(
      FILE,
      `{
        segments: { m: { template: "M" }, n: { template: "N" } },
        root: {
          kind: "group", name: "g", label: "G",
          children: [{ h: ["m", "n"] }],
        },
      }`,
    );
    // The group lowers to its toggle segment with the body hung on it; the
    // body holds { h: ["m", "n"] } — a horizontal container of two segment refs.
    const root = rootNode(cfg.root);
    expect(root.children[0]).toMatchObject({
      kind: "segment",
      name: "groups.g",
      opens: {
        body: {
          kind: "container",
          children: [
            {
              kind: "container",
              direction: "horizontal",
              children: [
                { kind: "segment", name: "m" },
                { kind: "segment", name: "n" },
              ],
            },
          ],
        },
      },
    });
  });

  test("both h and v present is a load error", () => {
    expectIssue(`{ root: { h: [], v: [] } }`, {
      path: "root",
      message: /exactly one of "seg", "h", or "v"/,
    });
  });

  test("both seg and h present is a load error", () => {
    expectIssue(
      `{ segments: { a: { template: "x" } }, root: { seg: "a", h: ["a"] } }`,
      { path: "root", message: /exactly one of "seg", "h", or "v"/ },
    );
  });

  test("bare empty string is a load error", () => {
    expectIssue(`{ root: "" }`, {
      path: "root",
      message: /non-empty segment name/,
    });
  });
});

// ─── Cross-reference validation ──────────────────────────────────────────────

// ─── Root fragment: the `{ rows }` arm (brandon-config-merge-uk3) ────────────

describe("loadDslConfig — root rows fragment", () => {
  const SEG = `segments: { a: { template: "x" }, b: { template: "y" } }`;

  test("a rows map names its rows and carries `when` to the bar", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ ${SEG}, root: { rows: { status: { h: ["a", "b"] } }, when: "{{ true }}" } }`,
    );
    expect(cfg.root).toEqual({
      rows: {
        status: {
          kind: "container",
          direction: "horizontal",
          children: [
            { kind: "segment", name: "a" },
            { kind: "segment", name: "b" },
          ],
        },
      },
      when: "{{ true }}",
    });
  });

  test("`{ rows: {} }` is the identity over the default", () => {
    const cfg = parseAndValidate(FILE, `{ ${SEG}, root: { rows: {} } }`);
    expect(cfg.root).toEqual({ rows: {} });
  });

  test.each(["1x", "a-b"])(
    "a row name that is not an identifier (%s) is a loud error",
    (name) => {
      expect(() =>
        parseAndValidate(
          FILE,
          `{ ${SEG}, root: { rows: { "${name}": "a" } } }`,
        ),
      ).toThrow(/row name "[^"]+" must be an identifier/);
    },
  );

  test("a bad row name inside a preset's fragment points at the preset's own `root` line", () => {
    const src = [
      `{`,
      `  ${SEG},`,
      `  root: { rows: { top: "a" } },`,
      `  presets: { wide: {`,
      `    root: { rows: {`,
      `      "a-b": "b",`,
      `    } },`,
      `  } },`,
      `}`,
    ].join("\n");
    const issue = expectError(src).issues.find((i) =>
      /row name "a-b" must be an identifier/.test(i.message),
    )!;
    expect(issue.path).toBe("presets.wide.root.rows.a-b");
    expect(issue.line).toBe(6);
  });

  test("`rows` that is not an object is a loud error", () => {
    expect(() =>
      parseAndValidate(FILE, `{ ${SEG}, root: { rows: "a" } }`),
    ).toThrow(/"rows" must be an object of row name → layout node, got string/);
  });

  test("a `rows` map nested inside a container is not a layout node", () => {
    // Rows merge at a root, never at a container: inside a tree the object
    // falls to the node grammar, which knows no `rows` key.
    expect(() =>
      parseAndValidate(FILE, `{ ${SEG}, root: { h: [{ rows: { r: "a" } }] } }`),
    ).toThrow(/root\.h\[0\]\.kind.*a layout node "kind" must be/);
  });
});

describe("loadDslConfig — cross-references", () => {
  test("root-authored config reports unknown segment under the `root` path", () => {
    expectIssue(
      `{ segments: { cwd: { template: "t" } },
         root: { h: ["cwd", "missing"] } }`,
      {
        path: "root.children[1]",
        message: 'root entry "missing" does not match any declared segment',
      },
    );
  });

  test("root node `when` referencing an unknown variable is reported under `root.when`", () => {
    expectIssue(
      `{ segments: { cwd: { template: "t" } },
         root: { kind: "container", direction: "vertical", when: "{{ .nope }}",
                 children: ["cwd"] } }`,
      {
        path: "root.when",
        message: 'Template references unknown variable ".nope"',
      },
    );
  });

  test("template references unknown variable is reported", () => {
    expectIssue(`{ segments: { cwd: { template: "{{ .nope }}" } } }`, {
      path: "segments.cwd.template",
      message: 'Template references unknown variable ".nope"',
    });
  });

  test("an unknown variable a root-dot helper reads is reported once, at the helper", () => {
    const src = `{ helpers: { stash: "{{ .stsh }}" },
         segments: { a: { template: '{{ template "stash" . }}' },
                     b: { template: '{{ template "stash" . }}' } } }`;
    expectIssue(src, {
      path: "helpers.stash",
      message: 'Template references unknown variable ".stsh"',
    });
    expect(
      expectError(src).issues.filter((i) => i.path === "helpers.stash"),
    ).toHaveLength(1);
  });

  test("a helper called inside `range` reads the element, not the root", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ variables: { items: { kind: "literal", value: "x" } },
         helpers: { row: "{{ .title }}" },
         segments: { s: { template: '{{ range .items }}{{ template "row" . }}{{ end }}' } } }`,
    );
    expect(cfg.helpers.row).toBe("{{ .title }}");
  });

  test("template referencing declared variable passes", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ variables: { cwd: { kind: "input", path: "cwd" } },
         segments: { d: { template: "{{ .cwd }}" } } }`,
    );
    expect(cfg.segments.d!.template).toBe("{{ .cwd }}");
  });

  test("dotted ref resolves to namespace prefix (.cell matches cell.id)", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ variables: { "cell.id": { kind: "input", path: "cell.id" } },
         segments: { s: { template: "{{ .cell.id }}" } } }`,
    );
    expect(cfg.segments.s!.template).toContain(".cell.id");
  });

  test("dotted ref is rejected when only a scalar prefix is declared", () => {
    // .cell.id where only `cell` is declared: runtime would try to
    // field-access a scalar and throw MissingFieldError. Loader rejects
    // ahead of time. Mirrors the scope-proxy's leaf-vs-namespace dispatch
    // in src/template-engine/scope.ts.
    expectIssue(
      `{ variables: { cell: { kind: "input", path: "cell" } },
         segments: { s: { template: "{{ .cell.id }}" } } }`,
      {
        path: "segments.s.template",
        message: 'Template references unknown variable ".cell.id"',
      },
    );
  });

  test("bare reference to a namespace prefix passes (matches scope.has)", () => {
    // .cell where only `cell.id` is declared: scope proxy returns a
    // sub-proxy. Loader treats this as a valid ref because the rendering
    // failure (if any) is the template engine's job, not the loader's.
    const cfg = parseAndValidate(
      FILE,
      `{ variables: { "cell.id": { kind: "input", path: "cell.id" } },
         segments: { s: { template: "{{ if .cell }}x{{ end }}" } } }`,
    );
    expect(cfg.segments.s!.template).toContain(".cell");
  });

  test("string literals inside templates are NOT scanned for refs", () => {
    // A literal ".foo.bar" inside quotes should not count as a reference.
    const cfg = parseAndValidate(
      FILE,
      `{ segments: { s: { template: "{{ printf \\".foo.bar\\" }}" } } }`,
    );
    expect(cfg.segments.s!.template).toContain("printf");
  });

  test("bg/fg/when templates are validated too", () => {
    expectIssue(
      `{ segments: { s: { template: "x", bg: "{{ .missing }}" } } }`,
      {
        path: "segments.s.bg",
        message: 'Template references unknown variable ".missing"',
      },
    );
    expectIssue(
      `{ segments: { s: { template: "x", when: "{{ ne .missing \\"\\" }}" } } }`,
      {
        path: "segments.s.when",
        message: 'Template references unknown variable ".missing"',
      },
    );
  });

  test("depends_on references unknown variable is reported", () => {
    expectIssue(
      `{ variables: {
        a: { kind: "shell", command: "x", cache: { depends_on: ["nonexistent"] } }
      }}`,
      {
        path: "variables.a.cache.depends_on[0]",
        message: 'cache.depends_on references unknown variable "nonexistent"',
      },
    );
  });

  test("depends_on across declared variables passes", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ variables: {
        branch: { kind: "input", path: "git.branch" },
        recent: { kind: "shell", command: "echo", cache: { depends_on: ["branch"] } }
      }}`,
    );
    expect(cfg.variables.recent!.kind).toBe("shell");
  });

  test("depends_on naming a sibling local in bare form is rejected with namespaced suggestion", () => {
    // [LAW:one-source-of-truth] The depends_on reaction calls store.read with
    // each listed name verbatim, and segment locals exist in the store only
    // under segName.varName — a bare sibling name throws at runtime, so the
    // validator rejects it at load and names the form that works.
    expectIssue(
      `{ segments: {
        s: {
          template: "{{ .s.recent }}",
          vars: {
            branch: { kind: "input", path: "git.branch" },
            recent: { kind: "shell", command: "echo", cache: { depends_on: ["branch"] } }
          }
        }
      }}`,
      {
        path: "segments.s.vars.recent.cache.depends_on[0]",
        message:
          'cache.depends_on references unknown variable "branch" (segment-local vars are namespaced — write "s.branch")',
      },
    );
  });

  test("depends_on naming a bare segment-local from a global var is plainly unknown", () => {
    // No owning segment — no namespaced hint, just the unknown-variable
    // diagnostic (end-anchored to assert the hint's absence).
    expectIssue(
      `{ variables: {
        g: { kind: "shell", command: "echo", cache: { depends_on: ["local"] } }
      },
      segments: {
        s: { template: "{{ .s.local }}", vars: { local: { kind: "literal", value: "hi" } } }
      }}`,
      {
        path: "variables.g.cache.depends_on[0]",
        message: /cache\.depends_on references unknown variable "local"$/,
      },
    );
  });

  test("depends_on naming a namespaced segment-local passes", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ variables: {
        g: { kind: "shell", command: "echo", cache: { depends_on: ["s.local"] } }
      },
      segments: {
        s: { template: "{{ .s.local }}", vars: { local: { kind: "literal", value: "hi" } } }
      }}`,
    );
    expect(cfg.variables.g!.kind).toBe("shell");
  });

  test("depends_on requires an exact store key, not a navigable prefix", () => {
    // [LAW:one-source-of-truth] Template refs may name a dotted prefix and
    // navigate INTO the value (refResolves), but depends_on entries are
    // literal store.read keys — "x" is not a key when only "x.y" is declared.
    expectIssue(
      `{ variables: {
        "x.y": { kind: "literal", value: "1" },
        g: { kind: "shell", command: "echo", cache: { depends_on: ["x"] } }
      }}`,
      {
        path: "variables.g.cache.depends_on[0]",
        message: /cache\.depends_on references unknown variable "x"$/,
      },
    );
  });

  test("bare ref to own segment-local var is rejected with namespaced suggestion", () => {
    // [LAW:one-source-of-truth] The runtime stores segment locals ONLY under
    // segName.varName and the scope proxy resolves only literal store keys —
    // a bare own-segment ref always throws MissingFieldError at render. The
    // validator enforces the same rule at load, and names the form that works.
    expectIssue(
      `{ segments: {
        s: {
          template: "{{ .local }}",
          vars: { local: { kind: "literal", value: "hi" } }
        }
      }}`,
      {
        path: "segments.s.template",
        message:
          'Template references unknown variable ".local" (segment-local vars are namespaced — write ".s.local")',
      },
    );
  });

  test("bare ref to a sibling local from a segment var template gets the suggestion too", () => {
    expectIssue(
      `{ segments: {
        s: {
          template: "{{ .s.b }}",
          vars: {
            a: { kind: "literal", value: "1" },
            b: { kind: "template", template: "{{ .a }}" }
          }
        }
      }}`,
      {
        path: "segments.s.vars.b.template",
        message:
          'Template references unknown variable ".a" (segment-local vars are namespaced — write ".s.a")',
      },
    );
  });

  test("bare segment-local ref outside any segment context is plainly unknown", () => {
    // A global template var has no owning segment — no namespaced hint, just
    // the unknown-variable diagnostic.
    expectIssue(
      `{ variables: { g: { kind: "template", template: "{{ .local }}" } },
         segments: {
        s: {
          template: "{{ .s.local }}",
          vars: { local: { kind: "literal", value: "hi" } }
        }
      }}`,
      {
        path: "variables.g.template",
        // End-anchored: no namespaced hint outside a segment context.
        message: /Template references unknown variable "\.local"$/,
      },
    );
  });

  test("segment-local var namespaced ref passes from same segment", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ segments: {
        s: {
          template: "{{ .s.local }}",
          vars: { local: { kind: "literal", value: "hi" } }
        }
      }}`,
    );
    expect(cfg.segments.s!.vars?.local!.kind).toBe("literal");
  });

  test("bare ref to another segment's local is rejected", () => {
    expectIssue(
      `{ segments: {
        a: { template: "x", vars: { shared: { kind: "literal", value: "1" } } },
        b: { template: "{{ .shared }}" }
      }}`,
      {
        path: "segments.b.template",
        message: 'Template references unknown variable ".shared"',
      },
    );
  });

  test("namespaced ref to another segment's local passes", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ segments: {
        a: { template: "x", vars: { val: { kind: "literal", value: "1" } } },
        b: { template: "{{ .a.val }}" }
      }}`,
    );
    expect(cfg.segments.b!.template).toBe("{{ .a.val }}");
  });
});

// ─── Cycle detection ─────────────────────────────────────────────────────────

describe("loadDslConfig — cycle detection", () => {
  test("two-variable cycle is reported", () => {
    expectIssue(
      `{ variables: {
        a: { kind: "template", template: "{{ .b }}" },
        b: { kind: "template", template: "{{ .a }}" }
      }}`,
      {
        path: /variables\.(a|b)/,
        message: /Dependency cycle: .*(a → b → a|b → a → b)/,
      },
    );
  });

  test("self-cycle is reported", () => {
    expectIssue(
      `{ variables: { a: { kind: "template", template: "{{ .a }}" } } }`,
      {
        path: "variables.a",
        message: "Dependency cycle: a → a",
      },
    );
  });

  test("three-node cycle is reported", () => {
    expectIssue(
      `{ variables: {
        a: { kind: "template", template: "{{ .b }}" },
        b: { kind: "template", template: "{{ .c }}" },
        c: { kind: "template", template: "{{ .a }}" }
      }}`,
      { message: /Dependency cycle/ },
    );
  });

  test("non-cycle through input-kind var is fine", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ variables: {
        cwd_short: { kind: "template", template: "{{ .cwd }}" },
        cwd: { kind: "input", path: "cwd" }
      }}`,
    );
    expect(cfg.variables.cwd_short!.kind).toBe("template");
  });

  test("DAG (no cycle) passes", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ variables: {
        a: { kind: "template", template: "{{ .b }} {{ .c }}" },
        b: { kind: "template", template: "{{ .c }}" },
        c: { kind: "literal", value: "leaf" }
      }}`,
    );
    expect(ownDeclNames(Object.keys(cfg.variables))).toEqual(["a", "b", "c"]);
  });

  // depends_on cycle tests
  test("two-variable depends_on cycle is reported", () => {
    expectIssue(
      `{ variables: {
        a: { kind: "shell", command: "echo a", cache: { depends_on: ["b"] } },
        b: { kind: "shell", command: "echo b", cache: { depends_on: ["a"] } }
      }}`,
      {
        path: /variables\.(a|b)/,
        message: /Dependency cycle:.*(a → b → a|b → a → b)/,
      },
    );
  });

  test("self depends_on cycle is reported", () => {
    expectIssue(
      `{ variables: { a: { kind: "shell", command: "echo", cache: { depends_on: ["a"] } } } }`,
      {
        path: "variables.a",
        message: "Dependency cycle: a → a",
      },
    );
  });

  test("DAG with depends_on does not false-positive", () => {
    const cfg = parseAndValidate(
      FILE,
      `{ variables: {
        a: { kind: "shell", command: "echo a", cache: { depends_on: ["b"] } },
        b: { kind: "shell", command: "echo b", cache: { ttl: "30s" } }
      }}`,
    );
    expect(ownDeclNames(Object.keys(cfg.variables))).toEqual(["a", "b"]);
  });

  // cache.key cycle tests
  test("two-variable cache.key cycle is reported", () => {
    expectIssue(
      `{ variables: {
        a: { kind: "shell", command: "echo a", cache: { key: "{{ .b }}" } },
        b: { kind: "shell", command: "echo b", cache: { key: "{{ .a }}" } }
      }}`,
      {
        path: /variables\.(a|b)/,
        message: /Dependency cycle:.*(a → b → a|b → a → b)/,
      },
    );
  });

  test("self cache.key cycle is reported", () => {
    expectIssue(
      `{ variables: { a: { kind: "shell", command: "echo", cache: { key: "{{ .a }}" } } } }`,
      {
        path: "variables.a",
        message: "Dependency cycle: a → a",
      },
    );
  });

  // mixed cycle: template var references shell var which depends_on the template var
  test("mixed cycle (template → depends_on → template) is reported", () => {
    expectIssue(
      `{ variables: {
        a: { kind: "template", template: "{{ .b }}" },
        b: { kind: "shell", command: "echo b", cache: { depends_on: ["a"] } }
      }}`,
      {
        path: /variables\.(a|b)/,
        message: /Dependency cycle:.*(a → b → a|b → a → b)/,
      },
    );
  });
});

// ─── Error aggregation ───────────────────────────────────────────────────────

describe("loadDslConfig — error aggregation", () => {
  test("multiple unrelated errors all reported in one throw", () => {
    const err = expectError(
      `{ globals: { default_separator: 42 }, variables: { x: { kind: "wat" } }, segments: { s: {} } }`,
    );
    expect(err.issues.length).toBeGreaterThanOrEqual(3);
    expect(err.issues.map((i) => i.path)).toEqual(
      expect.arrayContaining([
        "globals.default_separator",
        "variables.x.kind",
        "segments.s.template",
      ]),
    );
  });

  test("ConfigError.message lists every issue", () => {
    const err = expectError(
      `{ variables: { x: { kind: "shell", command: "echo" } }, segments: { s: {} } }`,
    );
    expect(err.message).toContain("Invalid config in");
    expect(err.message).toContain("variables.x.cache");
    expect(err.message).toContain("segments.s.template");
  });

  test("issues carry a line number when one can be located", () => {
    const source = `{
      globals: {
        mystery: "x"
      }
    }`;
    const err = expectError(source);
    const issue = err.issues.find((i) => i.path === "globals.mystery");
    expect(issue?.line).toBe(3);
  });
});

// ─── Valid corpus ────────────────────────────────────────────────────────────

describe("loadDslConfig — valid corpus", () => {
  test("full-featured DSL config covering every source kind", () => {
    const source = `{
      globals: {
        default_separator: " ",
      },
      variables: {
        cwd: { kind: "input", path: "cwd" },
        sid: { kind: "input", path: "session.id" },
        home: { kind: "env", name: "HOME" },
        load_avg: {
          kind: "shell", command: "uptime",
          parse: { regex: "load average:\\\\s*([0-9.]+)" },
          cache: { ttl: "5s" },
          default: "—",
        },
        hostname: {
          kind: "file", path: "/etc/hostname", readMode: "first-line",
          cache: { watch_file: "/etc/hostname" },
        },
        cwd_short: {
          kind: "template", template: "{{ .cwd }}",
        },
        now: { kind: "time", layout: "15:04" },
        branch: {
          kind: "input", path: "git.branch",
          default: "(detached)",
        },
        constant: { kind: "literal", value: "hello" },
      },
      segments: {
        cwd: { template: "{{ .cwd_short }}", width: "auto" },
        branch: {
          template: "{{ .branch }}",
          when: "{{ ne .branch \\"\\" }}",
          bg: "{{ if eq .branch \\"main\\" }}success{{ else }}info{{ end }}",
        },
        load: {
          template: "{{ .load_avg }}",
          width: 8, justify: "right", truncate: "middle",
        },
      },
      root: { h: ["cwd", "branch", "load"] },
    }`;
    const cfg = parseAndValidate(FILE, source);
    expect(ownDeclNames(Object.keys(cfg.variables)).sort()).toEqual([
      "branch",
      "constant",
      "cwd",
      "cwd_short",
      "home",
      "hostname",
      "load_avg",
      "now",
      "sid",
    ]);
    expect(cfg.root).toEqual(
      rootOf({
        kind: "container",
        direction: "horizontal",
        children: ["cwd", "branch", "load"].map((name) => ({
          kind: "segment",
          name,
        })),
      }),
    );
  });

  test("minimal valid config loads to canonical empty shape", () => {
    expectCanonicalEmpty(parseAndValidate(FILE, "{}"));
  });
});

// ─── Helper unit tests ───────────────────────────────────────────────────────

describe("templateReads", () => {
  const refsOf = (t: string) => templateReads(t, {}).keys();

  test("simple ref", () => {
    expect([...refsOf("{{ .foo }}")]).toEqual(["foo"]);
  });

  test("dotted ref", () => {
    expect([...refsOf("{{ .session.id }}")]).toEqual(["session.id"]);
  });

  test("a `}}` inside a string literal does not close the block", () => {
    expect([...refsOf('{{ print "a}} .x" `b}} .z` .y }}{{ .w }}')]).toEqual([
      "y",
      "w",
    ]);
  });

  test("a comment is neither code nor the start of a literal", () => {
    expect([
      ...refsOf("{{/* don't .x */}}{{ .a }} it's {{- /* .z */ .b }}"),
    ]).toEqual(["a", "b"]);
  });

  test("multiple refs across blocks", () => {
    const refs = refsOf(
      "{{ .a }} static {{ .b | upper }} {{ if .c }}{{ .d }}{{ end }}",
    );
    expect([...refs].sort()).toEqual(["a", "b", "c", "d"]);
  });

  test("strips string literals", () => {
    expect([...refsOf(`{{ printf ".not.a.ref" .real }}`)]).toEqual(["real"]);
  });

  test("ignores text outside {{ }}", () => {
    expect([...refsOf("plain text .not.a.ref here")]).toEqual([]);
  });

  test("numeric literals don't match", () => {
    expect([...refsOf("{{ if gt .x 1.5 }}{{ .y }}{{ end }}")]).toEqual([
      "x",
      "y",
    ]);
  });

  test("function calls aren't refs (no leading dot)", () => {
    expect([...refsOf("{{ bold .x }}")]).toEqual(["x"]);
  });
  describe("follows helpers by the dot each call hands them", () => {
    const readsOf = (t: string, helpers: Record<string, string>) =>
      Object.fromEntries(templateReads(t, helpers));

    test("a root dot makes the helper's refs the caller's, naming the helper", () => {
      expect(
        readsOf('{{ template "h" . }}', { h: "{{ .git.branch }}" }),
      ).toEqual({ "git.branch": "h" });
    });

    test("a path argument puts the helper's refs under that path", () => {
      expect(
        readsOf('{{ template "h" .git }}', { h: "{{ .branch }}" }),
      ).toEqual({ git: null, "git.branch": "h" });
    });

    test.each([
      '{{ $x := include "h" .git }}',
      '{{ with (.git | include "h") }}{{ . }}{{ end }}',
      '{{ $x := .git | include "h" }}',
    ])("a capture rebases the helper's field to its data: %s", (source) => {
      expect(readsOf(source, { h: "{{ .branch }}" })).toEqual({
        git: null,
        "git.branch": "h",
      });
    });

    test("data from a computed pipeline never claims its last argument as the helper's root", () => {
      expect(
        readsOf('{{ dict "input" .git | include "h" }}', { h: "{{ .input }}" }),
      ).toEqual({ git: null });
    });

    test("a dict argument reads the dict, not the root", () => {
      expect(
        readsOf('{{ template "p" (dict "text" .git.sha) }}', {
          p: "{{ .text }}",
        }),
      ).toEqual({ "git.sha": null });
    });

    test("nested calls follow through and name the helper that spells the ref", () => {
      expect(
        readsOf('{{ template "outer" . }}', {
          outer: '{{ template "inner" . }}',
          inner: "{{ .git.stash }}",
        }),
      ).toEqual({ "git.stash": "inner" });
    });

    test("a helper recursing on a growing path terminates", () => {
      expect(
        readsOf('{{ template "walk" .tree }}', {
          walk: '{{ .name }}{{ if .child }}{{ template "walk" .child }}{{ end }}',
        }),
      ).toEqual({
        tree: null,
        "tree.name": "walk",
        "tree.child": "walk",
      });
    });

    test("a self-calling helper terminates", () => {
      expect(
        readsOf('{{ template "h" . }}', { h: '{{ .a }}{{ template "h" . }}' }),
      ).toEqual({ a: "h" });
    });

    test("`with` binds the dot, `range` unbinds it, `else` returns to the outer dot", () => {
      expect(
        readsOf(
          '{{ with .git }}{{ .branch }}{{ template "h" . }}{{ else }}{{ .none }}{{ end }}' +
            '{{ range .items }}{{ .title }}{{ $.root }}{{ template "h" . }}{{ end }}',
          { h: "{{ .sha }}" },
        ),
      ).toEqual({
        git: null,
        "git.branch": null,
        "git.sha": "h",
        none: null,
        items: null,
        root: null,
      });
    });

    test("`$` hands a helper the root; inside a helper, `$` is its argument", () => {
      expect(
        readsOf(
          '{{ range .items }}{{ template "h" $ }}{{ end }}{{ template "g" .git }}',
          {
            h: "{{ .a }}",
            g: "{{ range .list }}{{ $.b }}{{ end }}",
          },
        ),
      ).toEqual({
        items: null,
        a: "h",
        git: null,
        "git.list": "g",
        "git.b": "g",
      });
    });

    test("a helper reached at one path through two callers is walked once", () => {
      const helpers: Record<string, string> = { leaf: "{{ .x }}" };
      for (let i = 0; i < 40; i++) {
        const next = i === 0 ? "leaf" : `h${i - 1}`;
        helpers[`h${i}`] =
          `{{ template "${next}" . }}{{ template "${next}" . }}`;
      }
      expect(readsOf('{{ template "h39" . }}', helpers)).toEqual({ x: "leaf" });
    });

    test("a `template` inside a string literal is text, not a call", () => {
      expect(
        readsOf('{{ print "template \\"h\\" ." }}', { h: "{{ .a }}" }),
      ).toEqual({});
    });
  });
});

describe("findKeyLine", () => {
  test("a numeric key on an object is a key, not an element", () => {
    const src = `{
  themeDefaults: {
    "16": {
      palette: "x",
    },
  },
  variables: { "0": {
    kind: "shell" } },
}`;
    expect(findKeyLine(src, ["themeDefaults", "16", "palette"])).toBe(4);
    expect(findKeyLine(src, ["variables", "0", "kind"])).toBe(8);
  });

  test("a numeric part indexes a list's elements", () => {
    const src = `{
  insert: [
    { seg: "a", after: "b" },
    { seg: "c", after: "d" },
  ],
}`;
    expect(findKeyLine(src, ["insert", "1"])).toBe(4);
  });

  test("locates a top-level key", () => {
    const src = "{\n  globals: {},\n  variables: {}\n}";
    expect(findKeyLine(src, ["variables"])).toBe(3);
  });

  test("walks nested keys", () => {
    const src = `{
  variables: {
    foo: {
      kind: "shell"
    }
  }
}`;
    expect(findKeyLine(src, ["variables", "foo", "kind"])).toBe(4);
  });

  test("works with double-quoted keys", () => {
    const src = `{ "globals": { "palette": "x" } }`;
    expect(findKeyLine(src, ["globals", "palette"])).toBe(1);
  });

  test("returns undefined when key not found", () => {
    expect(findKeyLine("{}", ["nonexistent"])).toBeUndefined();
  });
});

// ─── Editability advisory (brandon-config-16g) ───────────────────────────────
// [LAW:single-enforcer] JSON5 tolerates a duplicate object key (last wins);
// the config-file editor refuses the document. The loader reports the editor's
// refusal as an advisory at load, so the duplicate names its line on the bar
// before any click — and the two cannot disagree, because the editor's scanner
// is the one detector.

describe("a file's load — editability advisory", () => {
  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-loader-dup-"));
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  function write(name: string, text: string): string {
    const p = path.join(dir, name);
    fs.writeFileSync(p, text);
    return p;
  }

  const DUPLICATE = `{
  globals: {
    padding: 1,
    padding: 2,
  },
}
`;

  test("a duplicate key loads with the last value and earns one advisory naming the file, key and line", () => {
    const file = write("dup.json5", DUPLICATE);
    const { config, warnings } = loadFile(file, DEFAULT_DSL_CONFIG, NO_PROJECT);
    expect(config.globals.padding).toBe(2);
    expect(warnings).toEqual([
      advisory(
        ["editability", file],
        `${file}:4: duplicate key "padding" — the settings menu cannot edit this file until it is fixed`,
      ),
    ]);
  });

  test("the advisory names exactly the refusal a durable click would hit", () => {
    // The same text through the editor: refused, with the same reason.
    expect(() =>
      setValue(DUPLICATE, ["globals", "padding"], "3", JSON5_DIALECT),
    ).toThrow(Json5EditError);
    expect(() =>
      setValue(DUPLICATE, ["globals", "padding"], "3", JSON5_DIALECT),
    ).toThrow(/duplicate key "padding"/);
  });

  test("a document the editor accepts earns no advisory", () => {
    const clean = `{ globals: { padding: 1 } }`;
    const file = write("clean.json5", clean);
    expect(loadFile(file, DEFAULT_DSL_CONFIG, NO_PROJECT).warnings).toEqual([]);
    expect(setValue(clean, ["globals", "padding"], "3", JSON5_DIALECT)).toBe(
      `{ globals: { padding: 3 } }`,
    );
  });

  test("a search that finds no user file leaves the bundled config ready without an advisory", () => {
    // Every place but the shared data folders is under the home; their
    // default is the machine's own, which a plugin installed there would join.
    const { snapshot } = discoverFixture(
      worldOf(
        hostOf({ XDG_DATA_DIRS: path.join(dir, "share") }, { home: dir }),
      ),
      undefined,
      dir,
    );
    const warnings: string[] = [];
    const loaded = loadSnapshot(snapshot, dir, DEFAULT_DSL_CONFIG, {
      warned: (lines) => warnings.push(...lines.map(({ message }) => message)),
    });
    expect(loaded.layers).toEqual([]);
    expect(loaded.config.segments.directory).toMatchObject({
      template: expect.any(String),
    });
    expect(warnings).toEqual([]);
  });
});

describe("a file's load — the advisory survives a structural failure", () => {
  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-loader-dup-fatal-"));
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  function write(name: string, text: string): string {
    const p = path.join(dir, name);
    fs.writeFileSync(p, text);
    return p;
  }

  test("a duplicate key beside an unknown top-level key rides the ConfigError", () => {
    const file = write(
      "dup-bogus.json5",
      `{
  globals: {
    padding: 1,
    padding: 2,
  },
  bogus: true,
}
`,
    );
    let caught: unknown;
    try {
      loadFile(file, DEFAULT_DSL_CONFIG, NO_PROJECT);
    } catch (e) {
      caught = e;
    }
    if (!(caught instanceof ConfigError))
      throw new Error("expected ConfigError");
    expect(caught.message).toContain('Unknown top-level key "bogus"');
    expect(caught.warnings).toEqual([
      advisory(
        ["editability", file],
        `${file}:4: duplicate key "padding" — the settings menu cannot edit this file until it is fixed`,
      ),
    ]);
  });

  test("a JSON5 syntax error is reported once: the ConfigError carries no scanner notice", () => {
    const file = write("syntax.json5", `{ globals: { padding: 1, padding: `);
    let caught: unknown;
    try {
      loadFile(file, DEFAULT_DSL_CONFIG, NO_PROJECT);
    } catch (e) {
      caught = e;
    }
    if (!(caught instanceof ConfigError))
      throw new Error("expected ConfigError");
    expect(caught.message).toContain("JSON5 syntax error");
    expect(caught.warnings).toEqual([]);
  });
});

// ─── insert ──────────────────────────────────────────────────────────────────

describe("loadDslConfig — insert", () => {
  test("a cell naming no side is an issue at its entry", () => {
    expectIssue(`{ insert: [{ seg: "model" }] }`, {
      path: "insert.0",
      message: "got neither",
    });
  });

  test("a cell naming both sides is an issue at its entry", () => {
    expectIssue(`{ insert: [{ seg: "model", before: "a", after: "b" }] }`, {
      path: "insert.0",
      message: "got both",
    });
  });

  test("a cell naming an undeclared segment is an issue at its entry", () => {
    expectIssue(`{ insert: [{ seg: "nosuchsegment", after: "model" }] }`, {
      path: "insert.0",
      message: /does not match any declared segment/,
    });
  });

  test("a cell naming the settings door or other chrome is an issue", () => {
    expectIssue(`{ insert: [{ seg: "candybar.menu", after: "model" }] }`, {
      path: "insert.0.seg",
      message: "the bar's own chrome",
    });
  });

  test("an issue in the second cell points at the second cell's line", () => {
    const err = expectError(
      `{\n  insert: [\n    { seg: "model", after: "context" },\n    { seg: "nosuchsegment", after: "model" },\n  ],\n}`,
    );
    const issue = err.issues.find((i) => i.path === "insert.1")!;
    expect(issue.message).toMatch(/does not match any declared segment/);
    expect(issue.line).toBe(4);
  });

  test("a cell anchored on the bar's own chrome is an issue at its side", () => {
    expectIssue(`{ insert: [{ seg: "model", after: "candybar.menu" }] }`, {
      path: "insert.0.after",
      message: "the bar's own chrome",
    });
  });

  test("an empty segment name is reported on its own entry's line, in a file with no root", () => {
    const rootless = expectError(`{ insert: [{ seg: "", after: "model" }] }`);
    const issue = rootless.issues.find((i) => i.path === "insert.0.seg")!;
    expect(issue.message).toContain("non-empty segment name");
    expect(issue.line).toBe(1);
    const err = expectError(
      `{\n  root: { h: ["model"] },\n  insert: [\n    { seg: "", after: "model" },\n  ],\n}`,
    );
    expect(err.issues.find((i) => i.path === "insert.0.seg")!.line).toBe(4);
  });

  test("insert must be a list", () => {
    expectIssue(`{ insert: { seg: "model", after: "a" } }`, {
      path: "insert",
      message: "must be a list",
    });
  });
});

// ─── presence ────────────────────────────────────────────────────────────────

describe("a placed name's presence", () => {
  const LIT = {
    scope: "repo",
    name: "lit",
    path: "/r/lit/plugin.json5",
  } as const;
  const presence = presenceOf(
    { mine: {}, "repo.lit.ticket": {} },
    new Map([["repo.lit", LIT]]),
  );
  test.each([
    ["mine", { kind: "declared" }],
    [SETTINGS_ANCHOR, { kind: "declared" }],
    ["repo.lit.ticket", { kind: "declared" }],
    ["repo.lit.tikcet", { kind: "plugin", definition: LIT }],
    ["repo.deploy.status", { kind: "absent" }],
    ["plugins.lit.ticket", { kind: "absent" }],
    ["ghost", { kind: "missing" }],
    ["repo", { kind: "missing" }],
  ])("%s", (name, expected) => {
    expect(presence(name)).toEqual(expected);
  });
});

describe("a dropped placement's prompt", () => {
  test("names the config file, carries the error, and the winning plugin's path", () => {
    const source = `{ segments: { a: { template: "a" } }, root: { h: ["a", "repo.lit.tikcet"] } }`;
    const raw = parseDslConfig("/home/config.json5", source);
    const { dropped } = validateRenderable(
      { config: mergeWithDefault(raw, EMPTY_DEFAULT), raw, source },
      new Map([
        [
          "repo.lit",
          { scope: "repo", name: "lit", path: "/r/lit/plugin.json5" },
        ],
      ]),
      "/home/config.json5",
    );
    expect(dropped).toHaveLength(1);
    const { prompt, message } = dropped[0]!;
    expect(prompt).toContain("Config file to edit: /home/config.json5");
    expect(prompt).toContain(message);
    expect(prompt).toContain("/r/lit/plugin.json5");
    expect(prompt).toContain("Edit only the config file");
  });
});

describe("a snapshot's listed definitions", () => {
  // [LAW:no-silent-failure] The loader reads a plugin only from what discovery
  // handed it: an entry the layer lists that discovery did not read is the
  // load's error, naming the entry and the file that lists it.
  test("an entry missing from the layer's listed definitions is a ConfigError naming it and the layer", () => {
    const file = "/home/u/.config/cc-candybar/config.json5";
    const snapshot: ConfigSnapshot = {
      chain: [
        {
          role: "user",
          path: file,
          content: { kind: "text", text: `{ plugins: ["./p/plugin.json5"] }` },
          listed: {},
        },
      ],
      repo: null,
      plugins: [],
      strays: [],
      checkout: { root: "/home/u", git: false },
      notices: [],
      watch: null,
    };
    const caught = brokenError(
      loadSnapshot(snapshot, "/home/u", DEFAULT_DSL_CONFIG, {
        warned: () => {},
      }),
      file,
    );
    expect(caught.file).toBe(file);
    expect(caught.message).toContain(`"./p/plugin.json5"`);
    expect(caught.message).toContain(file);
  });
});

// [LAW:single-enforcer] Whether a config's templates build is judged by the
// compile stage the build itself runs, so every template field the build
// compiles refuses the file at load, at its path, and none reaches the build.
describe("loadDslConfig — every template the build compiles is judged at load", () => {
  const seg = `x: { template: "x" }`;
  const root = `root: { h: ["x"] }`;
  test.each([
    [
      "a segment's template",
      `{ segments: { x: { template: "{{ if }}" } }, ${root} }`,
      "segments.x.template",
    ],
    [
      "a segment's bg",
      `{ segments: { x: { template: "x", bg: "{{ end }}" } }, ${root} }`,
      "segments.x.bg",
    ],
    [
      "a segment's partial",
      `{ segments: { x: { template: "x", partials: { p: "{{ if }}" } } }, ${root} }`,
      "segments.x.partials",
    ],
    [
      "an action's copy text",
      `{ segments: { ${seg} }, actions: { c: { copy: "{{ if }}" } }, ${root} }`,
      "actions.c",
    ],
    [
      "a run argument",
      `{ segments: { ${seg} }, actions: { r: { run: ["echo", "{{ if }}"] } }, ${root} }`,
      "actions.r",
    ],
    [
      "a helper",
      `{ helpers: { h: "{{ if }}" }, segments: { ${seg} }, ${root} }`,
      "helpers",
    ],
  ])("%s that does not parse", (_what, source, path) => {
    expectIssue(source, {
      path,
      message: /parse error|missing value|unexpected/,
    });
  });

  test("a segment's partial whose include names no define", () => {
    expectIssue(
      `{ segments: { x: { template: '{{ include "nope" . }}', partials: { p: "p" } } }, ${root} }`,
      { path: "segments.x.template", message: /"nope" is not defined/ },
    );
  });
});

// [LAW:single-enforcer] Whether an action table can gate its clicks is the
// load's judgement, so a file whose actions conflict is refused like any other
// broken file, and a config that loads always carries its gates.
describe("loadDslConfig — an action table that cannot gate", () => {
  test("two actions declaring one key differently refuse the file", () => {
    expectIssue(
      `{ actions: { a: { set: "k", to: "x" }, b: { set: "k", int: true } } }`,
      { path: "actions", message: /key "k"/ },
    );
  });

  test("a config that loads carries the gates its actions derive", () => {
    const config = parseAndValidate(
      FILE,
      `{ actions: { m: { set: "mode", cycle: ["a", "b"] } } }`,
    );
    expect(config.gates.state.validate("mode", "a")).toEqual({
      ok: true,
      value: "a",
    });
    expect(config.gates.state.validate("mode", "c").ok).toBe(false);
  });
});

// [LAW:no-silent-failure] One broken file never takes the others down: the
// load takes the largest set of files that loads and names every file it
// left out, with why.
describe("loadSnapshot — the largest set that loads", () => {
  const USER = "/home/u/.config/cc-candybar/config.json5";
  const PROJECT = "/repo/.cc-candybar.json5";
  const LOCAL = "/repo/.cc-candybar.local.json5";
  const chainOf = (
    files: ReadonlyArray<readonly [LayerRole, string, string]>,
  ): LoadedChain =>
    loadSnapshot(
      {
        chain: files.map(([role, path, text]) => ({
          role,
          path,
          content: { kind: "text", text },
          listed: {},
        })),
        plugins: [],
        strays: [],
      },
      "/home/u",
      DEFAULT_DSL_CONFIG,
      { warned: () => {} },
    );
  const seg = (name: string) =>
    `{ segments: { ${name}: { template: "${name.toUpperCase()}" } }, root: { h: ["${name}"] } }`;

  test("a broken file is left out, naming it, and every other file draws", () => {
    const loaded = chainOf([
      ["user", USER, seg("mine")],
      ["project", PROJECT, "{ globals: { padding: 'wide' } }"],
      ["local", LOCAL, `{ globals: { menuGlyph: "L" } }`],
    ]);
    expect(loaded.broken.map((b) => b.path)).toEqual([PROJECT]);
    expect(loaded.broken[0]!.error.message).toContain("padding");
    expect(loaded.config.segments.mine).toBeDefined();
    expect(loaded.config.globals.menuGlyph).toBe("L");
  });

  test("a file that is not JSON5 is left out without a try", () => {
    const loaded = chainOf([
      ["user", USER, seg("mine")],
      ["project", PROJECT, "{ nope"],
    ]);
    expect(loaded.broken.map((b) => b.path)).toEqual([PROJECT]);
    expect(loaded.broken[0]!.error.message).toContain("JSON5 syntax error");
    expect(loaded.config.segments.mine).toBeDefined();
  });

  // Each file loads alone; the user's declares `k` as a cursor, the other two
  // as a list. Of the sets of two only the project and local files load
  // together, so the user's is left out, and since it loads beneath them it
  // carries the error the whole chain says.
  test("a file that loads alone but conflicts with the taken files carries the error the chain says with it", () => {
    const loaded = chainOf([
      ["user", USER, `{ actions: { a: { set: "k", int: true } } }`],
      ["project", PROJECT, `{ actions: { b: { set: "k", to: "x" } } }`],
      ["local", LOCAL, `{ actions: { c: { set: "k", to: "y" } } }`],
    ]);
    expect(loaded.broken.map((b) => b.path)).toEqual([USER]);
    expect(loaded.broken[0]!.error.message).toMatch(/key "k"/);
  });

  test("of one size the set that keeps lower files is taken", () => {
    const loaded = chainOf([
      ["user", USER, `{ actions: { a: { set: "k", to: "x" } } }`],
      ["project", PROJECT, `{ actions: { b: { set: "k", int: true } } }`],
    ]);
    expect(loaded.broken.map((b) => b.path)).toEqual([PROJECT]);
    expect(loaded.broken[0]!.error.message).toMatch(/key "k"/);
  });

  // [LAW:single-enforcer] The one write rule, judged from the chain before a
  // write and the chain after it.
  describe("the write rule", () => {
    const user = (spec: string) => `{ actions: { a: { set: "k", ${spec} } } }`;
    const project = `{ actions: { b: { set: "k", to: "y" } } }`;
    const written = new Set([USER]);

    test("a write that leaves the written file out is refused, naming it", () => {
      const before = chainOf([["user", USER, user('to: "x"')]]);
      const after = chainOf([["user", USER, "{ nope"]]);
      expect(writeRefusal(before, after, written)).toMatch(
        new RegExp(`${USER} would not load after this write`),
      );
    });

    test("a write that leaves another file out is refused, naming that file", () => {
      const before = chainOf([
        ["user", USER, user('to: "x"')],
        ["project", PROJECT, project],
      ]);
      expect(before.broken).toEqual([]);
      const after = chainOf([
        ["user", USER, user("int: true")],
        ["project", PROJECT, project],
      ]);
      expect(writeRefusal(before, after, written)).toMatch(
        new RegExp(`this write would leave ${PROJECT} out of the bar`),
      );
    });

    test("a write beside a file already left out lands", () => {
      const broken = "{ globals: { padding: 'wide' } }";
      const before = chainOf([
        ["user", USER, user('to: "x"')],
        ["project", PROJECT, broken],
      ]);
      const after = chainOf([
        ["user", USER, user('to: "z"')],
        ["project", PROJECT, broken],
      ]);
      expect(after.broken.map((b) => b.path)).toEqual([PROJECT]);
      expect(writeRefusal(before, after, written)).toBeNull();
    });
  });

  test("a good chain leaves nothing out", () => {
    expect(
      chainOf([
        ["user", USER, seg("mine")],
        ["project", PROJECT, `{ globals: { menuGlyph: "P" } }`],
      ]).broken,
    ).toEqual([]);
  });
});
