// [LAW:verifiable-goals] brandon-unfiled-3248.8ro6 step 6: a placement's parts
// are derived values of the view it is drawn in. A frame drawn between data
// changes evaluates only the parts that read the instant; a change evaluates
// the parts that read it; and a view kept across changes draws exactly what a
// view made fresh for each draws.

import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { buildRig } from "../helpers/rig";
import { reaction } from "mobx";
import { partsOf } from "../../src/dsl/parts";
import { bindSample, drawPayload, segmentErrorsOf } from "../../scripts/lib/draw-fixtures/draw-payload";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { linksOf } from "../../src/click/read";
import { resolveEffectiveGlobals } from "../../src/config/effective-globals";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import type { ValidatedConfig } from "../../src/config/dsl-types";
import { SessionState } from "../../src/renderer/session-state";
import { parseEffects, VERB_DISPATCH } from "../../src/click/wire";
import { linkClick, CLICK_VERBS } from "../helpers/click";
import {
  registerDslConfig,
  type DrawnFrame,
  type RenderWarning,
} from "../../src/dsl/render";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { NOTHING_READ } from "../../src/dsl/view-source";
import { SessionEffects } from "../../src/render/effect";
import type { RenderedLine } from "../../src/dsl/node-registry";
import { selectionFor } from "../../scripts/lib/draw-fixtures/selection";
import { SourceRegistry } from "../../src/var-system/sources";
import { VariableStore } from "../../src/var-system/store";
import { instantOf, type Instant } from "../../src/utils/instant";
import { recordRender, testVerbContext } from "../helpers/click";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { textOf, type Frame } from "../../src/render/frame";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";

const OPTS = {
  endcaps: "powerline" as const,
  colorCompatibility: "truecolor" as const,
  wrap: true,
  padding: 1,
  width: 200,
};

const A = instantOf(new Date(2026, 5, 4, 12, 34, 56));
const B = instantOf(new Date(2026, 5, 4, 12, 34, 57));

// A view of `config`: its store and registry, and the compile it draws with.
function viewOf(config: ValidatedConfig, sessionState = new SessionState()) {
  const store = new VariableStore(systemTimekeeper);
  const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState });
  const compiled = registerDslConfig(config, registry, withoutCheckout("/tmp"));
  const errors: string[] = [];
  const warnings: RenderWarning[] = [];
  const draw = (
    payload: object,
    at: Instant,
    opts: typeof OPTS = OPTS,
    selection = resolveEffectiveGlobals(
      config,
      () => null,
      () => false,
    ),
  ): DrawnFrame => {
    const drawn = drawPayload(
      config,
      compiled,
      store,
      registry,
      payload,
      at,
      opts,
      selection,
    );
    errors.push(...segmentErrorsOf(drawn.warnings));
    warnings.push(...drawn.warnings.filter((w) => w.kind !== "segment"));
    return drawn;
  };
  return { compiled, registry, errors, warnings, draw };
}

test("changing fan knobs leaves the kept preview alone when no placement wears the fan", () => {
  const rig = buildRig({
    source: `{
      globals: { variation: "duo" },
      segments: { preview: { template: "{{ layoutPreview }}" }, x: { template: "x" } },
      root: { h: ["x", "preview"] },
    }`,
  });
  try {
    const before = rig.draw();
    const after = rig.draw({ selection: { ...before.selection, harmonyCount: 5 } });
    expect(after.frame.rows).toEqual(before.frame.rows);
    expect(after.evaluated).toEqual(0);
  } finally {
    rig.dispose();
  }
});

test("a failed width override restores the template value and leaves the source key unchanged", () => {
  const config = parseAndValidate(
    "<test>",
    `{
      variables: {
        width: { kind: "template", template: "{{ .term.cols }}" },
        keyed: { kind: "shell", command: "echo ok", cache: { key: "{{ .width }}" } },
      },
      segments: { shown: { template: "{{ .width }}" } },
      root: { h: ["shown"] },
    }`,
  );
  const view = viewOf(config);
  view.draw({}, A);
  const { registry, compiled } = view;
  const store = registry.variableStore;
  const keep = registry.subscriptions();
  expect(keep).toHaveLength(1);
  const published: unknown[] = [];
  const stop = reaction(
    () => registry.subscriptions(),
    (subscriptions) => published.push(subscriptions),
  );
  try {
    expect(() =>
      partsOf(compiled, store).withTerminalWidth(80, () => {
        expect(store.read("width")).toBe("80");
        throw new Error("draw failed");
      }),
    ).toThrow("draw failed");
    expect(store.read("width")).toBe(String(OPTS.width));
    expect(registry.subscriptions()).toEqual(keep);
    expect(published).toEqual([]);
    expect(textOf(view.draw({}, B).frame)).toContain(String(OPTS.width));
  } finally {
    stop();
    registry.dispose();
  }
});

describe("a frame evaluates the parts whose inputs moved", () => {
  const CONFIG = parseAndValidate(
    "<test>",
    `{
      variables: { x: { kind: "input", path: "x", default: "" } },
      segments: {
        stamp: { template: "{{ unixEpoch now }}" },
        shown: { template: "x={{ .x }}" },
        still: { template: "unchanging" },
      },
      root: { h: ["stamp", "shown", "still"] },
    }`,
  );

  test("between data changes, only the part that reads the instant", () => {
    const view = viewOf(CONFIG);
    const first = view.draw({ x: "1" }, A);
    const second = view.draw({ x: "1" }, B);
    expect(first.evaluated).toBeGreaterThan(second.evaluated);
    // Only the raw clock changed. Rebinding the same session and draw facts
    // leaves the menu, diagnostics, and click-mode controls asleep.
    expect(second.evaluated).toBe(1);
    expect(textOf(second.frame)).toContain(String(Math.floor(B)));
    expect(view.errors).toEqual([]);
  });

  test("a changed input, only the part that reads it besides", () => {
    const view = viewOf(CONFIG);
    view.draw({ x: "1" }, A);
    const changed = view.draw({ x: "2" }, A);
    // The same instant holds even the raw clock. Only the body reading x ran.
    expect(changed.evaluated).toBe(1);
    expect(textOf(changed.frame)).toContain("x=2");
  });

  test("a conditional clock schedules only its visible branch, including across backwards draws", () => {
    const config = parseAndValidate("<conditional clock>", `{
      variables: {
        show: { kind: "input", path: "show", default: "no" },
        minutes: { kind: "time", layout: "15:04" },
      },
      segments: { display: { template: '{{ if eq .show "yes" }}at={{ .minutes }}{{ else }}closed{{ end }}' } },
      root: { h: ["display"] },
    }`);
    const view = viewOf(config);
    const at = (stamp: string) => instantOf(new Date(`2026-06-04T${stamp}Z`));
    const read = (show: string, stamp: string) => view.draw({ show }, at(stamp));
    try {
      expect(read("no", "12:33:50").frame.nextChange).toBe(Infinity);
      expect(read("no", "12:34:01").evaluated).toBe(0);
      const open = read("yes", "12:34:08");
      expect(textOf(open.frame)).toContain("at=12:34");
      expect(open.frame.nextChange).toBe(at("12:35:00"));
      const held = read("yes", "12:34:59.999");
      expect(held.evaluated).toBe(0);
      expect(held.frame.nextChange).toBe(open.frame.nextChange);
      const edge = read("yes", "12:35:00");
      expect(edge.evaluated).toBe(1);
      expect(textOf(edge.frame)).toContain("at=12:35");
      const past = read("yes", "12:34:15");
      expect(textOf(past.frame)).toContain("at=12:34");
      expect(past.frame.nextChange).toBe(at("12:35:00"));
      expect(read("no", "12:34:16").frame.nextChange).toBe(Infinity);
      expect(read("no", "12:35:01").evaluated).toBe(0);
      expect(view.errors).toEqual([]);
    } finally {
      view.registry.dispose();
    }
  });

  test("a time-based effect selection moves its label and visibility gate together", () => {
    const config = parseAndValidate("<effect rule>", `{
      variables: { second: { kind: "time", layout: "05" } },
      globals: { effect: '{{ if eq .second "00" }}pulse{{ else }}sparkle{{ end }}' },
      segments: {
        label: { template: 'selected={{ .effect.effective }}' },
        spark: { when: '{{ eq .effect.effective "sparkle" }}', template: 'spark visible' },
      },
      root: { h: ["label", "spark"] },
    }`);
    const view = viewOf(config);
    try {
      for (const [second, effect] of [[0, "pulse"], [1, "sparkle"], [0, "pulse"]] as const) {
        const at = instantOf(new Date(Date.UTC(2026, 11, 8, 0, 0, second)));
        const text = textOf(view.draw({}, at).frame);
        expect(text).toContain(`selected=${effect}`);
        expect(text.includes("spark visible")).toBe(effect === "sparkle");
      }
      expect(view.errors).toEqual([]);
    } finally { view.registry.dispose(); }
  });

  test("a file cache key cannot subscribe to a timed effective selection", () => {
    const config = parseAndValidate("<indirect timed selection>", `{
      variables: {
        second: {kind: "time", layout: "05"},
        chosen: {kind: "input", path: "effect.effective"},
        sample: {kind: "file", path: "/tmp/never-subscribed", cache: {key: '{{ index . "chosen" }}'}},
      },
      globals: { effect: '{{ if eq .second "00" }}pulse{{ else }}sparkle{{ end }}' },
      segments: { label: { template: 'selected={{ .chosen }}' } }, root: { h: ["label"] },
    }`);
    const view = viewOf(config);
    try {
      for (const [second, expected] of [[0, "pulse"], [1, "sparkle"], [0, "pulse"]] as const) {
        const at = instantOf(new Date(Date.UTC(2026, 11, 8, 0, 0, second)));
        expect(textOf(view.draw({}, at).frame)).toContain("selected=" + expected);
        expect(view.registry.subscriptions()).toHaveLength(0);
      }
    } finally { view.registry.dispose(); }
  });

  test("an unchanged playing timeline keeps a sixty-second template step", () => {
    const config = parseAndValidate("<long step>", `{
      segments: { step: { template: '{{ frames 60 "alive" 60 "gone" }}' } },
      root: { h: ["step"] },
    }`);
    const view = viewOf(config);
    const effects = new SessionEffects<RenderedLine>("long-step");
    const draw = bindSample(config, view.compiled, view.registry.variableStore, view.registry, {}, OPTS,
      selectionFor(config, {effects}), NOTHING_READ);
    const at = (millis: number) => instantOf(new Date(Date.UTC(2026, 11, 8) + millis));
    try {
      const first = draw(at(0));
      expect(first.frame.nextChange).toBe(at(60000));
      for (const millis of [16, 32, 59999]) {
        const held = draw(at(millis));
        expect(held.evaluated).toBe(0);
        expect(held.frame.nextChange).toBe(first.frame.nextChange);
      }
      expect(textOf(draw(at(60000)).frame)).toContain("gone");
    } finally { view.registry.dispose(); }
  });

  test("a dynamically named draw input cannot subscribe a file cache key to frame delivery", () => {
    const config = parseAndValidate("<draw input cache key>", `{
      variables: {
        by: { kind: "input", path: "drawing.by" },
        sample: {kind: "file", path: "/tmp/never-subscribed", cache: {key: '{{ index . "by" }}'}},
      },
      segments: { shown: {template: "hello"} }, root: {h: ["shown"]},
    }`);
    const view = viewOf(config);
    try {
      for (const by of ["request", "feed", "request"]) {
        view.draw({drawing: {by}}, A);
        expect(view.registry.subscriptions()).toHaveLength(0);
      }
    } finally { view.registry.dispose(); }
  });

  test("a kept selection rule cannot change a file subscription from a draw input", () => {
    const config = parseAndValidate("<draw input behind kept rule>", `{
      variables: {
        by: {kind: "input", path: "drawing.by"},
        chosen: {kind: "input", path: "effect.effective"},
        sample: {kind: "file", path: "/tmp/subscription-key", cache: {key: "{{ .chosen }}"}},
      },
      globals: {effect: '{{ if eq (index . "by") "feed" }}pulse{{ else }}sparkle{{ end }}'},
      segments: {label: {template: "label={{ .chosen }}"}}, root: {h: ["label"]},
    }`);
    const view = viewOf(config);
    try {
      const request = view.draw({drawing: {by: "request"}}, A);
      const keys = view.registry.subscriptions();
      expect(textOf(request.frame)).toContain("label=none");
      expect(keys).toHaveLength(1);
      expect(view.registry.namedRuns().get("sample")?.digest).toBe(keys[0]!.digest);
      expect(request.warnings).toEqual(expect.arrayContaining([
        expect.objectContaining({kind: "rule", message: expect.stringContaining("draw input drawing.by")}),
      ]));
      for (const by of ["feed", "request"]) {
        view.draw({drawing: {by}}, A);
        expect(view.registry.subscriptions()).toEqual(keys);
      }
    } finally { view.registry.dispose(); }
  });

  test("a wider strip, every part that fits a row to it", () => {
    const view = viewOf(CONFIG);
    view.draw({ x: "1" }, A);
    const wider = view.draw({ x: "1" }, A, { ...OPTS, width: 300 });
    expect(textOf(wider.frame)).toBe(
      textOf(viewOf(CONFIG).draw({ x: "1" }, A, { ...OPTS, width: 300 }).frame),
    );
  });
});

describe("what reads the instant is a projection, however it reaches the clock", () => {
  test.each([
    ["{{ elapsedSeconds 0 }}", -0.001, -0.0005, "0"],
    ["{{ etaMinutes 21 1800017400 300 }}", 1800000000, 1800000014.0509999, "39"],
  ] as const)("a kept numeric clock agrees with a fresh draw where %s changes", (template, before, after, expected) => {
    const config = parseAndValidate("<test>", JSON.stringify({
      segments: { stamp: { template: "value=" + template } }, root: { h: ["stamp"] },
    }));
    const kept = viewOf(config), fresh = viewOf(config);
    try {
      expect(kept.draw({}, before as Instant).frame.nextChange).toBeLessThanOrEqual(after);
      const due = kept.draw({}, after as Instant).frame;
      expect(textOf(due)).toContain("value=" + expected);
      expect(due).toEqual(fresh.draw({}, after as Instant).frame);
    } finally {
      kept.registry.dispose();
      fresh.registry.dispose();
    }
  });

  test("a configured clock recovers from an invalid date and publishes the plain template text", () => {
    const view = viewOf(parseAndValidate("<test>", JSON.stringify({
      variables: { label: { kind: "time", layout: "foo\rbar" } },
      segments: { stamp: { template: '{{ if eq .label "foobar" }}recovered{{ end }}' } },
      root: { h: ["stamp"] },
    })));
    try {
      expect(textOf(view.draw({}, A).frame)).toContain("recovered");
      expect(segmentErrorsOf(view.draw({}, 8640000000001 as Instant).warnings)).not.toHaveLength(0);
      const next = view.draw({}, A);
      expect(segmentErrorsOf(next.warnings)).toEqual([]);
      expect(textOf(next.frame)).toContain("recovered");
    } finally {
      view.registry.dispose();
    }
  });

  test("a failed ago projection retries on a representable instant", () => {
    const view = viewOf(parseAndValidate("<test>", JSON.stringify({
      segments: { stamp: { template: 'age={{ ago "2024-06-12T00:00:00Z" }}' } },
      root: { h: ["stamp"] },
    })));
    try {
      const before = view.draw({}, A);
      expect(segmentErrorsOf(before.warnings)).toEqual([]);
      expect(segmentErrorsOf(view.draw({}, 8640000000001 as Instant).warnings)).not.toHaveLength(0);
      const after = view.draw({}, A);
      expect(segmentErrorsOf(after.warnings)).toEqual([]);
      expect(textOf(after.frame)).toBe(textOf(before.frame));
    } finally {
      view.registry.dispose();
    }
  });

  test("a template binding an action whose own text reads the instant", () => {
    const config = parseAndValidate(
      "<test>",
      `{
        actions: { copyNow: { copy: "{{ unixEpoch now }}" } },
        segments: { stamp: { template: '{{ action "copyNow" "copy" }}' } },
        root: { h: ["stamp"] },
      }`,
    );
    const view = viewOf(config);
    const urls = [A, B].map(
      (at) =>
        linksOf(view.draw({}, at).frame).find((l) => l.text === "copy")!.url,
    );
    expect(urls[0]).toContain(String(Math.floor(A)));
    expect(urls[1]).toContain(String(Math.floor(B)));
    expect(view.errors).toEqual([]);
  });

  // [LAW:no-silent-failure] A name the template computes may be any declared
  // action's, so it reads the instant when any action's own text does.
  test("a template binding an action by a name it computes", () => {
    const config = parseAndValidate(
      "<test>",
      `{
        actions: { copyNow: { copy: "{{ unixEpoch now }}" } },
        segments: { stamp: { template: '{{ $a := "copyNow" }}{{ action $a "copy" }}' } },
        root: { h: ["stamp"] },
      }`,
    );
    const view = viewOf(config);
    const urls = [A, B].map(
      (at) =>
        linksOf(view.draw({}, at).frame).find((l) => l.text === "copy")!.url,
    );
    expect(urls[0]).toContain(String(Math.floor(A)));
    expect(urls[1]).toContain(String(Math.floor(B)));
    expect(view.errors).toEqual([]);
  });

  test("a layout whose gates read the instant", () => {
    const gated = (when: string) =>
      viewOf(
        parseAndValidate(
          "<test>",
          `{
            segments: { a: { template: "a" } },
            root: { v: [{ h: ["a"], when: ${JSON.stringify(when)} }] },
          }`,
        ),
      ).compiled.layoutReadsInstant;
    expect(gated("{{ gt (unixEpoch now) 0 }}")).toBe(true);
    // Every layout holds the click-mode toggle, gated on the surface the draw
    // is for, which a lane answers: so no layout is gated on nothing.
    expect(gated("true")).toBe(true);
  });

  // [LAW:no-silent-failure] The fold reads names; a template reaching a
  // projection by one it does not spell is kept, and its read of the clock is
  // refused where it happens, on the placement's ⚠.
  test("a clock read the fold cannot see is the placement's failure", () => {
    const config = parseAndValidate(
      "<test>",
      `{
        variables: { clock: { kind: "time", layout: "15:04:05" } },
        segments: { hidden: { template: '{{ index . "clock" }}' } },
        root: { h: ["hidden"] },
      }`,
    );
    const view = viewOf(config);
    view.draw({}, A);
    expect(view.errors.join("\n")).toMatch(/keeps its answer/);
  });
});

// A part's answer is the template's alone: the same whichever template first
// asks it, at whichever point of the draw, so keeping it keeps nothing of
// where it was asked.
describe("a kept part keeps nothing of where it was first asked", () => {
  const THEMES = `actions: { applyTheme: { set: "theme", from: "themes" } },`;

  test("a placement's gate is evaluated outside every segment", () => {
    // `preview` lays out the bar, `gated` among it, so `gated`'s gate is first
    // asked inside `preview`'s body, where a segment is active; the walk asks
    // it between segments, where `bgOf` has no segment to read.
    const view = viewOf(
      parseAndValidate(
        "<test>",
        `{
          segments: {
            preview: { template: "{{ layoutPreview }}" },
            gated: { template: "g", when: '{{ ne (bgOf) "" }}' },
          },
          root: { v: [{ h: ["preview"] }, { h: ["gated"] }] },
        }`,
      ),
    );
    for (const at of [A, B]) {
      view.errors.length = 0;
      view.draw({}, at);
      expect(view.errors).toEqual([
        expect.stringMatching(
          /^segment "gated": .*only available inside a segment/,
        ),
      ]);
    }
  });

  test("a globals rule reads no look, at the first draw or any after", () => {
    const view = viewOf(
      parseAndValidate(
        "<test>",
        `{
          ${THEMES}
          globals: { style: '{{ swatch "applyTheme" }}' },
          segments: { s: { template: "s" } },
          root: { h: ["s"] },
        }`,
        new Set(listResolvablePaletteNames()),
      ),
    );
    for (const at of [A, B]) {
      view.warnings.length = 0;
      view.draw({}, at);
      expect(view.warnings).toEqual([
        expect.objectContaining({
          kind: "rule",
          slot: "style",
          message: expect.stringMatching(
            /read the render's look before it was resolved/,
          ),
        }),
      ]);
    }
  });

  test("a swatch reads no clock, so its cell is kept between frames", () => {
    const view = viewOf(
      parseAndValidate(
        "<test>",
        `{
          ${THEMES}
          segments: { s: { template: '{{ swatch "applyTheme" }}' } },
          root: { h: ["s"] },
        }`,
        new Set(listResolvablePaletteNames()),
      ),
    );
    view.draw({}, A);
    expect(view.draw({}, B).evaluated).toBe(0);
    expect(view.errors).toEqual([]);
  });

  // [LAW:no-silent-failure] An action no declaration names reads nothing:
  // the rule binding it is refused where it is evaluated, never the compile.
  test("a rule binding an undeclared action fails as a rule", () => {
    const view = viewOf(
      parseAndValidate(
        "<test>",
        `{
          globals: { style: '{{ $a := action "ghost" "?" }}none' },
          segments: { s: { template: "s" } },
          root: { h: ["s"] },
        }`,
      ),
    );
    view.draw({}, A);
    expect(view.warnings).toEqual([
      expect.objectContaining({
        kind: "rule",
        message: expect.stringMatching(/action "ghost" is not declared/),
      }),
    ]);
  });
});

// A view kept across a session's clicks, theme and look picks, a narrower
// terminal and new data draws, at every step, the rows a view made fresh for
// that step draws: nothing a part reads escapes what it tracks.
describe("a kept view draws what a fresh one draws", () => {
  const SID = sessionIdOf("parts");
  const config = parseAndValidate(
    "<user>",
    "{}",
    new Set(listResolvablePaletteNames()),
    DEFAULT_DSL_CONFIG,
  );

  test("through the bundled bar's clicks and picks", async () => {
    const sessionState = new SessionState();
    const kept = viewOf(config, sessionState);
    recordRender(sessionState, SID);
    const ctx = testVerbContext(sessionState, undefined, config);
    let width = 200;
    let model = "Opus 4.7";
    let last: Frame;
    const selection = () =>
      resolveEffectiveGlobals(
        config,
        (key) => sessionState.get(SID, key),
        () => false,
      );
    const payload = () => {
      const effective = selection();
      return {
        hook_event_name: "Status",
        session_id: SID,
        cwd: "/tmp",
        model: { id: "claude-opus-4-7", display_name: model },
        workspace: { current_dir: "/tmp", project_dir: "/tmp", added_dirs: [] },
        endcaps: { effective: effective.endcaps },
        preset: { effective: effective.preset },
        autoWrap: { effective: true },
        padding: { effective: 0 },
        colorCompatibility: { effective: effective.colorCompatibility },
        variation: { effective: effective.variation },
        shade: { effective: effective.shade },
      };
    };
    const step = (): number => {
      const at = instantOf(new Date());
      const opts = { ...OPTS, padding: 0, width };
      const drawn = kept.draw(payload(), at, opts, selection());
      const fresh = viewOf(config, sessionState);
      const anew = fresh.draw(payload(), at, opts, selection()).frame;
      fresh.registry.dispose();
      expect(textOf(drawn.frame)).toBe(textOf(anew));
      expect(drawn.frame.rows).toEqual(anew.rows);
      last = drawn.frame;
      return drawn.evaluated;
    };
    const clickText = async (text: string): Promise<void> => {
      const hit = linksOf(last).find((l) => l.text === text);
      if (hit === undefined) {
        throw new Error(
          `no link "${text}" in:\n${textOf(last)}\nlinks: ${linksOf(last)
            .map((l) => JSON.stringify(l.text))
            .join(" ")}`,
        );
      }
      const { verb, value } = linkClick(hit.url);
      const effects =
        verb === VERB_DISPATCH ? parseEffects(value) : [{ verb, value }];
      for (const e of effects) await CLICK_VERBS.get(e.verb)!(e.value, ctx);
    };

    const cold = step();
    expect(step()).toBeLessThan(cold);
    await clickText("🍫");
    step();
    await clickText("🎨 look");
    step();
    sessionState.set(SID, "theme", listResolvablePaletteNames()[3]!);
    step();
    sessionState.set(SID, "style", "vivid");
    sessionState.set(SID, "variation", "duo");
    sessionState.set(SID, "shade", "brightest");
    step();
    width = 90;
    step();
    model = "Sonnet 4.7";
    step();
    await clickText("✖");
    step();
    sessionState.set(SID, "preset", "compact");
    step();
    expect(kept.errors).toEqual([]);
  });
});
