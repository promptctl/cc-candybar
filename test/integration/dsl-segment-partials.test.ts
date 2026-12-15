// [LAW:verifiable-goals] candybar-templates-zh8b.53s acceptance: a segment's
// `template` may be an array of strings joined with no separator, and a
// segment may declare `partials` — named sub-templates scoped to it, chained
// onto the config's shared `helpers` so a partial may call a helper, but
// never reachable from another segment's templates.

import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { EMPTY_DEFAULT } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { textOf } from "../../src/render/frame";
import type { Frame } from "../../src/render/frame";
import { SessionState } from "../../src/renderer/session-state";

import { validateConfig } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import {
  parseDslConfig,
  mergeWithDefault,
  inheritableSegmentNames,
} from "../../src/config/dsl-loader";
import type { DslConfig, ValidatedConfig } from "../../src/config/dsl-types";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { registerDslConfig } from "../../src/dsl/render";
import { instantOf } from "../../src/utils/instant";
import { systemTimekeeper } from "../../scripts/lib/system-clock";

const OPTS = {
  endcaps: "powerline" as const,
  colorCompatibility: "truecolor" as const,
  wrap: true,
  padding: 0,
  width: Number.POSITIVE_INFINITY,
};


function build(source: string, dflt: DslConfig = EMPTY_DEFAULT) {
  const raw = parseDslConfig(
    "<test>",
    source,
    undefined,
    inheritableSegmentNames(dflt),
  );
  const config = validateConfig(
    { config: mergeWithDefault(raw, dflt), raw, source: source },
    "<test>",
  ) as ValidatedConfig;
  const store = new VariableStore(systemTimekeeper);
  const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
  const compiled = registerDslConfig(config, registry, withoutCheckout("/tmp"));
  return { config, compiled, store, registry };
}

function render(source: string, payload: unknown, dflt?: DslConfig): Frame {
  const { config, compiled, store, registry } = build(source, dflt);
  return drawPayload(
    config,
    compiled,
    store,
    registry,
    payload,
    instantOf(new Date()),
    OPTS,
  ).frame;
}

const issuesOf = (source: string): string => {
  try {
    build(source);
  } catch (e) {
    return (e as Error).message;
  }
  return "";
};

describe("candybar-templates-zh8b.53s — array template bodies", () => {
  test("an array template joins with no separator", () => {
    const source = `{
      variables: { x: { kind: "input", path: "x", type: "number" } },
      segments: { s: { template: ["a={{ ", ".x", " }}b"] } },
      root: "s",
    }`;
    expect(textOf(render(source, { x: 3 }))).toContain("a=3b");
  });

  test("a non-string array element is a per-position load error", () => {
    const source = `{
      segments: { s: { template: ["ok", 5] } },
      root: "s",
    }`;
    expect(() => build(source)).toThrow(/segments\.s\.template\[1\]/);
  });

  test("a delta over a bundled segment may also supply an array template", () => {
    const dflt: DslConfig = {
      ...EMPTY_DEFAULT,
      segments: { s: { width: "auto", justify: "left", truncate: "right", vars: {}, partials: {}, template: "DFLT" } },
    };
    const source = `{
      segments: { s: { template: ["US", "ER"] } },
      root: "s",
    }`;
    expect(textOf(render(source, {}, dflt))).toContain("USER");
  });
});

describe("candybar-templates-zh8b.53s — segment-scoped partials", () => {
  test("a partial renders via the static {{ template }} builtin", () => {
    const source = `{
      variables: { x: { kind: "input", path: "x", type: "number" } },
      segments: {
        s: {
          template: '{{ template "double" .x }}',
          partials: { double: "{{ mul . 2 }}" },
        },
      },
      root: "s",
    }`;
    expect(textOf(render(source, { x: 21 }))).toContain("42");
  });

  test("an array partial body joins with no separator", () => {
    const source = `{
      segments: {
        s: {
          template: '{{ template "greet" . }}',
          partials: { greet: ["hel", "lo"] },
        },
      },
      root: "s",
    }`;
    expect(textOf(render(source, {}))).toContain("hello");
  });

  test("a partial may call a global helper", () => {
    const source = `{
      variables: { x: { kind: "input", path: "x", type: "number" } },
      helpers: { money: '\${{ printf "%.2f" . }}' },
      segments: {
        s: {
          template: '{{ template "cost" .x }}',
          partials: { cost: 'cost={{ template "money" . }}' },
        },
      },
      root: "s",
    }`;
    expect(textOf(render(source, { x: 2 }))).toContain("cost=$2.00");
  });

  test("two segments may declare a partial under the SAME name with no collision", () => {
    const source = `{
      variables: {
        a: { kind: "input", path: "a", type: "number" },
        b: { kind: "input", path: "b", type: "number" },
      },
      segments: {
        s1: {
          template: '{{ template "label" .a }}',
          partials: { label: "one={{ . }}" },
        },
        s2: {
          template: '{{ template "label" .b }}',
          partials: { label: "two={{ . }}" },
        },
      },
      root: { h: ["s1", "s2"] },
    }`;
    const out = textOf(render(source, { a: 1, b: 2 }));
    expect(out).toContain("one=1");
    expect(out).toContain("two=2");
  });

  test("a segment's partial is NOT reachable from another segment's template", () => {
    const source = `{
      segments: {
        s1: { template: "x", partials: { onlyHere: "nope" } },
        s2: { template: '{{ template "onlyHere" . }}' },
      },
      root: { h: ["s1", "s2"] },
    }`;
    // Go's own `{{ template "name" }}` on an undefined name is a render-time
    // failure (rendering.md: "Failures draw; they don't throw"), not a load
    // error — so this proves scoping by observing s2 falls back to its slot's
    // floor rather than somehow seeing s1's partial.
    const frame = render(source, {});
    expect(textOf(frame)).not.toContain("nope");
  });

  test("an unknown action inside a partial is a load error naming the partial", () => {
    const message = issuesOf(`{
      segments: {
        s: {
          template: '{{ template "btn" . }}',
          partials: { btn: '{{ action "nosuch" "x" }}' },
        },
      },
      root: "s",
    }`);
    expect(message).toMatch(
      /segments\.s\.partials\.btn[^\n]*unknown action "nosuch"/,
    );
  });

  test("a malformed partial body fails loudly, attributed to the partial by name", () => {
    const source = `{
      segments: {
        s: {
          template: "x",
          partials: { broken: '{{ printf "%.2f" }' },
        },
      },
      root: "s",
    }`;
    expect(() => build(source)).toThrow(/segments\.s\.partials\.broken/);
  });

  test("absent partials ≡ no-op: merges to none, renders unaffected", () => {
    const source = `{
      variables: { x: { kind: "input", path: "x", type: "number" } },
      segments: { plain: { template: "x={{ .x }}" } },
      root: "plain",
    }`;
    const { config } = build(source);
    expect(config.segments.plain?.partials).toEqual({});
    expect(textOf(render(source, { x: 42 }))).toContain("x=42");
  });

  test("a partial reusing a global helper's name is a load error, not an uncaught compile throw", () => {
    // Without this check, validation reports no issues and `registerDslConfig`
    // throws an uncaught "redefinition of template" error instead — the two
    // layers must agree the name is taken.
    const message = issuesOf(`{
      helpers: { money: '\${{ . }}' },
      segments: {
        s: {
          template: '{{ template "money" . }}',
          partials: { money: "shadow" },
        },
      },
      root: "s",
    }`);
    expect(message).toMatch(
      /segments\.s\.partials\.money[^\n]*reuses the name of a global helper/,
    );
  });

  test("{{ menu }} inside a partial is a load error, same rule as a helper", () => {
    const message = issuesOf(`{
      segments: {
        s: {
          template: '{{ template "m" . }}',
          partials: { m: '{{ menu "pick" "▸" "▾" }}' },
        },
      },
      actions: { pick: { set: "k", from: ["a", "b"] } },
      variables: { k: { kind: "state", key: "k", default: "a" } },
      root: "s",
    }`);
    expect(message).toMatch(/segments\.s\.partials\.m[^\n]*\{\{ menu \}\}/);
  });

  test("a helper called only from inside a partial is NOT flagged unused", () => {
    const { config } = build(`{
      helpers: { money: '\${{ . }}' },
      segments: {
        s: {
          template: '{{ template "cost" . }}',
          partials: { cost: 'cost={{ template "money" . }}' },
        },
      },
      root: "s",
    }`);
    expect(config.helpers.money).toBeDefined();
  });

  test("a clock read only reachable through a partial is classified instant, not thrown as a cached value's", () => {
    // [LAW:single-enforcer] Regression for render.ts's instant-detection basis
    // once walking `config.helpers` alone: a segment's own `template`
    // dispatches to a partial that calls the clock, so the dispatch's target
    // is a name only `seg.partials` resolves, not `config.helpers`. Before the
    // fix this rendered `⚠ error calling now: the clock was read by a value
    // that keeps its answer` instead of the time.
    const source = `{
      segments: {
        s: { template: '{{ template "clk" . }}', partials: { clk: '{{ now | date "15:04" }}' } },
      },
      root: "s",
    }`;
    const out = textOf(render(source, {}));
    expect(out).not.toMatch(/⚠|error calling now/);
    expect(out).toMatch(/\d{2}:\d{2}/);
  });

  test("a delta's partials merge by name over a bundled base's, like settings", () => {
    const dflt: DslConfig = {
      ...EMPTY_DEFAULT,
      segments: {
        s: {
          width: "auto",
          justify: "left",
          truncate: "right",
          vars: {},
          template: '{{ template "a" . }}{{ template "b" . }}',
          partials: { a: "A-BASE", b: "B-BASE" },
        },
      },
    };
    const source = `{
      segments: { s: { partials: { a: "A-USER" } } },
      root: "s",
    }`;
    const out = textOf(render(source, {}, dflt));
    expect(out).toContain("A-USER");
    expect(out).toContain("B-BASE"); // retained, not dropped by the delta
  });
});

describe("capturing the current segment's named pieces", () => {
  test("a shared helper can capture a local partial declared later in each segment", () => {
    const source = JSON.stringify({
      helpers: { badge: '{{ $x := include "slot" . }}{{ with $x }}[{{ . }}]{{ end }}' },
      segments: {
        a: { template: '{{ include "badge" . }}', partials: { slot: '{{ include "label" . }}', label: "alpha" } },
        b: { template: '{{ include "badge" . }}', partials: { slot: "beta" } },
        c: { template: '{{ with include "slot" . }}visible{{ else }}empty{{ end }}', partials: { slot: '{{ if false }}x{{ end }}' } },
      },
      root: { h: ["a", "b", "c"] },
    });
    const out = textOf(render(source, {}));
    expect(out).toContain("[alpha]");
    expect(out).toContain("[beta]");
    expect(out).toContain("empty");
  });

  test("a missing literal inside a reached partial names the partial and target at compile", () => {
    const source = JSON.stringify({
      segments: { a: { template: '{{ template "nested" . }}', partials: { nested: '{{ include "missing" . }}' } } },
      root: "a",
    });
    expect(issuesOf(source)).toMatch(/template "missing" is not defined in segments\.a\.partials\.nested/);
  });

  test("an inline define is visible to the expression that includes it", () => {
    const source = JSON.stringify({
      segments: { a: { template: '{{ define "inline" }}local{{ end }}{{ include "inline" . }}' } },
      root: "a",
    });
    expect(textOf(render(source, {}))).toContain("local");
  });

  test("a computed selector reads the chosen clock on the frame and reports its actual missing name", () => {
    const source = JSON.stringify({
      variables: { selected: { kind: "input", path: "selected", type: "string" } },
      segments: { a: { template: '{{ include .selected . }}', partials: { timepiece: '{{ now | date "15:04" }}' } } },
      root: "a",
    });
    expect(textOf(render(source, { selected: "timepiece" }))).toMatch(/\d{2}:\d{2}/);
    expect(textOf(render(source, { selected: "missing" }))).toContain('template "missing" is not defined');
  });
  test.each([
    '{{ . | include "part" -}}',
    '{{include "part" (.)}}',
    '{{(.) | include "part"}}',
    '{{include "part" ( ( . ) )}}',
    '{{$r := .}}{{include "part" $r}}',
    '{{$r := .}}{{if true}}{{$r = .}}{{end}}{{include "part" $r}}',
    '{{include "part" .|toString}}',
    String.raw`{{include "p\u0061rt" .}}`,
    '{{define "inline"}}{{ .clock }}{{end}}{{include "inline" .}}',
  ])("evaluates the named piece's clock on the frame: %s", (template) => {
    const source = JSON.stringify({
      helpers: { part: "{{ .clock }}" },
      variables: { clock: { kind: "time", layout: "15:04" } },
      segments: { s: { template } }, root: "s",
    });
    const { config, compiled, store, registry } = build(source);
    try {
      for (const time of ["09:30", "09:31"]) {
        const frame = drawPayload(
          config, compiled, store, registry, {},
          instantOf(new Date(`2026-01-02T${time}:00Z`)), OPTS,
        ).frame;
        expect(textOf(frame)).toContain(time);
      }
    } finally {
      registry.dispose();
    }
  });

  test("a setting read in an inline definition is checked on the calling segment", () => {
    const source = JSON.stringify({
      segments: { s: { template: '{{define "part"}}{{ .settings.undeclared }}{{end}}{{include "part" .}}' } },
      root: "s",
    });
    expect(issuesOf(source)).toMatch(/segment "s" has no setting "undeclared"/);
  });

  test("a computed local target still has its own literal references checked", () => {
    const source = JSON.stringify({
      variables: { choice: { kind: "literal", value: "bad" } },
      segments: { s: { template: '{{ include .choice . }}', partials: { bad: '{{include "missing" .}}' } } },
      root: "s",
    });
    expect(issuesOf(source)).toMatch(/template "missing" is not defined in segments\.s\.partials\.bad/);
  });

  test.each([
    '{{include "shared" .}}',
    '{{template "shared" .}}',
  ])("a computed local target follows %s into the shared helper at compile", (partial) => {
    const source = JSON.stringify({
      helpers: { shared: '{{include "missing" .}}' },
      variables: { choice: { kind: "literal", value: "bad" } },
      segments: { s: { template: '{{include .choice .}}', partials: { bad: partial } } },
      root: "s",
    });
    expect(issuesOf(source)).toMatch(/template "missing" is not defined in helpers\.shared/);
  });

  test("a template variable sees its config's shared definitions", () => {
    const source = JSON.stringify({
      helpers: { piece: "value from helper" },
      variables: { v: { kind: "template", template: '{{include "piece" .}}' } },
      segments: { s: { template: "{{.v}}" } }, root: "s",
    });
    expect(textOf(render(source, {}))).toContain("value from helper");
  });


  test("a shell source cache key sees its config's shared definitions", () => {
    const { registry } = build(JSON.stringify({
      helpers: { piece: "stable key" },
      variables: {
        probe: { kind: "shell", command: "echo yes", cache: { key: '{{include "piece" .}}' } },
        plain: { kind: "shell", command: "echo yes", cache: { key: "stable key" } },
      },
      segments: { s: { template: "{{.probe}}" } }, root: "s",
    }));
    try {
      const runs = registry.namedRuns();
      expect(runs.get("plain")?.identity.refresh.kind).toBe("key");
      expect(runs.get("probe")?.identity.refresh).toEqual(runs.get("plain")!.identity.refresh);
    } finally {
      registry.dispose();
    }
  });

});
