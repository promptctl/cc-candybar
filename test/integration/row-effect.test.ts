import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { plainOf, textOf, type Frame, type Run } from "../../src/render/frame";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { runUnder, sameDraw } from "../helpers/frame";
import { buildRig } from "../helpers/rig";
import { effectsOf, menuTriggerOf } from "../helpers/click";
// [LAW:verifiable-goals] brandon-effects-2gka.d2i: the whole bar wears a looping
// effect chosen by `globals.effect`. An effect changes colours and nothing else,
// starts calm when it comes into force, and `none` draws exactly what the bar
// always drew.

import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { linkUrls } from "../helpers/frame";
import { selectionFor } from "../../scripts/lib/draw-fixtures/selection";
import {
  ColorSpec,
  DEFAULT_TERMINAL_THEME,
  getThemePalette,
  EFFECT_CATALOGUE,
  RichText,
  ColorDepth,
  Segment,
  render as drawSegments,
  type LoopName,
} from "@promptctl/rich-js";

import { SessionState } from "../../src/renderer/session-state";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { registerDslConfig } from "../../src/dsl/render";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import type { ValidatedConfig } from "../../src/config/dsl-types";
import { SessionEffects } from "../../src/render/effect";
import { segmentRow, type RenderedLine } from "../../src/dsl/node-registry";
import {
  decidedEffect,
  LOOP_NAMES,
  type ColorCompatibility,
  type EffectName,
} from "../../src/themes";
import { EFFECT_DOMAIN } from "../../src/themes/policy";
import type { Instant } from "../../src/utils/instant";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { systemTimekeeper } from "../../scripts/lib/system-clock";

// A frame that fades nothing in: what the effects under test here draw alone.
const STILL_FRAME = {
  transitions: false,
  source: { config: {}, preset: "default", revision: 0, width: 80 },
  last: null,
  returned: () => ({ drawing: null, deeper: [] }),
  hold: (line: RenderedLine) => line,
};

const LOOPS = Object.keys(EFFECT_CATALOGUE.loops) as EffectName[];
const START = 1_800_000_000 as Instant;
const at = (seconds: number): Instant => (START + seconds) as Instant;

// The bundled bar, so every row, seam and link a real bar draws is under the
// effect — the settings door's links included.
const BAR = parseAndValidate("<test>", "{}", undefined, DEFAULT_DSL_CONFIG);

// The bundled bar with a rule choosing the effect, and a row saying which
// effect the render settled on.
const RULED = parseAndValidate(
  "<test>",
  `{
    segments: { fx: { template: 'fx={{ .effect.effective }}' } },
    root: { rows: { fx: { h: ["fx"] } } },
    globals: {
      effect: '{{ if .activity.tool.running }}shimmer{{ else }}none{{ end }}',
    },
  }`,
  undefined,
  DEFAULT_DSL_CONFIG,
);

const RUNNING = { activity: { tool: { running: "Bash:1" } } };

function renderer(
  config: ValidatedConfig,
  colorCompatibility: ColorCompatibility = "truecolor",
): {
  readonly render: (
    effect: EffectName | undefined,
    when: Instant,
    effects?: SessionEffects<RenderedLine>,
    payload?: object,
  ) => Frame;
  readonly dispose: () => void;
} {
  const store = new VariableStore(systemTimekeeper);
  const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
  const compiled = registerDslConfig(config, registry, withoutCheckout("/tmp"));
  const opts = {
    endcaps: "powerline" as const,
    colorCompatibility,
    wrap: true,
    padding: 1,
    width: 160,
  };
  return {
    render: (effect, when, effects, payload = {}) =>
      drawPayload(config, compiled, store, registry, payload, when, opts, selectionFor(config, {
          ...(effect === undefined ? {} : { effect: decidedEffect(effect) }),
          ...(effects === undefined ? {} : { effects }),
        }),
      ).frame,
    dispose: () => registry.dispose(),
  };
}

describe("globals.effect: the whole bar wears a looping effect", () => {
  test("the assumed terminal is the one rich-js resolves for an unnamed terminal", () => {
    // [LAW:one-source-of-truth] rich-js does not export its assumed terminal, only
    // DEFAULT_TERMINAL_THEME; hold the two to the same colours.
    const unnamed = (fg: boolean): string =>
      ColorSpec.parse("default").getTruecolor(undefined, fg).hex;
    expect(DEFAULT_TERMINAL_THEME.backgroundColor.hex).toBe(unnamed(false));
    expect(DEFAULT_TERMINAL_THEME.foregroundColor.hex).toBe(unnamed(true));
    for (let i = 0; i < 16; i++) {
      expect(DEFAULT_TERMINAL_THEME.ansiColors.get(i).hex).toBe(
        ColorSpec.parse(`color(${i})`).getTruecolor(undefined, true).hex,
      );
    }
  });

  test("none draws the bytes a render with no effect named draws", () => {
    const { render, dispose } = renderer(BAR);
    try {
      expect(render("none", at(30), new SessionEffects<RenderedLine>("s")).rows).toEqual(
        render(undefined, at(30)).rows,
      );
    } finally {
      dispose();
    }
  });

  test.each(LOOPS)(
    "%s changes colours only: text and links match none at every instant, and it moves",
    (loop) => {
      const { render, dispose } = renderer(BAR);
      try {
        const effects = new SessionEffects<RenderedLine>("s");
        const instants = [0, 7, 30, 61, 200, 450];
        // Brought into force at the first instant, so t counts from there.
        const drawn = instants.map((s) => render(loop, at(s), effects));
        const still = instants.map((s) => render("none", at(s)));
        drawn.forEach((frame, i) => {
          expect(textOf(frame)).toBe(textOf(still[i]!));
          expect(linkUrls(frame)).toEqual(linkUrls(still[i]!));
        });
        // [LAW:verifiable-goals] Otherwise the equalities above prove nothing.
        expect(drawn.some((frame, i) => !sameDraw(frame, still[i]!))).toBe(true);
      } finally {
        dispose();
      }
    },
  );

  test("pulse starts at rest: its first frame is none's bytes", () => {
    const { render, dispose } = renderer(BAR);
    try {
      expect(render("pulse", at(5), new SessionEffects<RenderedLine>("s")).rows).toEqual(
        render("none", at(5)).rows,
      );
    } finally {
      dispose();
    }
  });

  test("an effect's clock starts when it comes into force, not at the first render", () => {
    const { render, dispose } = renderer(BAR);
    try {
      const late = new SessionEffects<RenderedLine>("s");
      render("none", at(0), late);
      // Pulse came into force at 300: its first frame is at rest.
      expect(render("pulse", at(300), late).rows).toEqual(render("none", at(300)).rows);
      // On a session where pulse has been on since 0, the same stretch moves.
      const early = new SessionEffects<RenderedLine>("s");
      render("pulse", at(0), early);
      const moved = [100, 200, 300].some(
        (s) => !sameDraw(render("pulse", at(s), early), render("none", at(s))),
      );
      expect(moved).toBe(true);
    } finally {
      dispose();
    }
  });

  test.each(LOOPS)("under colorCompatibility none, %s draws what none draws", (loop) => {
    const { render, dispose } = renderer(BAR, "none");
    try {
      const effects = new SessionEffects<RenderedLine>("s");
      for (const s of [0, 30, 200]) {
        expect(render(loop, at(s), effects).rows).toEqual(render("none", at(s)).rows);
      }
    } finally {
      dispose();
    }
  });

  test("a rule flips the effect as the payload changes", () => {
    const { render, dispose } = renderer(RULED);
    try {
      const effects = new SessionEffects<RenderedLine>("s");
      const quiet = render(undefined, at(0), effects);
      expect(textOf(quiet)).toContain("fx=none");
      // A tool starts: the rule names shimmer, whose clock starts now. Every
      // frame reads the same words, so a frame differing from the first is the
      // shimmer moving.
      const frames = [0, 30, 60, 90, 120].map((s) =>
        render(undefined, at(10 + s), effects, RUNNING),
      );
      for (const frame of frames) {
        expect(textOf(frame)).toBe(textOf(frames[0]!));
      }
      expect(textOf(frames[0]!)).toContain("fx=shimmer");
      expect(frames.some((frame) => !sameDraw(frame, frames[0]!))).toBe(true);
      // The tool finishes: still again, cell for cell.
      const after = render(undefined, at(200), effects);
      expect(textOf(after)).toContain("fx=none");
      expect(after.rows).toEqual(render("none", at(200)).rows);
    } finally {
      dispose();
    }
  });

  // [LAW:no-silent-failure] A rule's typo leaves the bar still, as naming
  // `none` would, and the strip points at the rule and the name it wrote; a
  // rule naming a member says nothing.
  test("a rule whose result names no effect draws still and warns, naming the rule and the name", () => {
    const rig = buildRig({
      source: `{
        segments: { fx: { template: 'fx={{ .effect.effective }}' } },
        root: { rows: { fx: { h: ["fx"] } } },
        globals: {
          effect: '{{ if .activity.tool.running }}shimmmer{{ else }}none{{ end }}',
        },
      }`,
      base: DEFAULT_DSL_CONFIG,
    });
    try {
      expect(rig.draw({ at: at(0) }).warnings).toEqual([]);
      const missed = rig.draw({ payload: RUNNING, at: at(10) });
      const still = rig.draw({
        payload: RUNNING,
        at: at(10),
        selection: selectionFor(rig.config, { effect: decidedEffect("none") }),
      });
      expect(textOf(missed.frame)).toContain("fx=none");
      expect(missed.frame.rows).toEqual(still.frame.rows);
      expect(missed.warnings).toEqual([
        {
          kind: "rule",
          slot: "effect",
          message: 'globals.effect rendered "none": "shimmmer" names no effect',
        },
      ]);
    } finally {
      rig.dispose();
    }
  });

  test("a session holds the effects of the rows its latest render drew, and no others", () => {
    const effects = new SessionEffects<RenderedLine>("s");
    const draw = (when: Instant, rows: number): void => {
      const motion = effects.motion(
        "shimmer",
        effects.clockAt(when, 1),
        STILL_FRAME,
      );
      for (let row = 0; row < rows; row++) {
        const moving = motion.row(segmentRow("row", row), "bar", []);
        if (moving.kind !== "moving") throw new Error("shimmer is still");
        moving.wrap(new RichText("x"));
      }
      effects.keep(motion.memory().motion);
    };
    // A menu opens: five rows. It closes: one row, whose effect is reused.
    draw(at(0), 5);
    expect(effects.heldCount).toBe(5);
    draw(at(1), 1);
    expect(effects.heldCount).toBe(1);
    expect(effects.lastFrame()).toMatchObject({ made: 0, reused: 1 });
    // The menu opens again: the rows it released are made afresh.
    draw(at(2), 5);
    expect(effects.lastFrame()).toMatchObject({ made: 4, reused: 1 });
  });

  test("nine placements sharing three fan lights measure three bar loops", () => {
    const effects = new SessionEffects<RenderedLine>("fan");
    const lights = ["#f59a80", "#67aaed", "#71cb63"].map((hex) =>
      ColorSpec.parse(hex).getTruecolor(),
    );
    const items = Array.from({ length: 9 }, (_, i) => ({
      owner: new RichText(String(i)),
      placement: {
        id: String(i),
        effect: "bar" as const,
        leftEndcap: "bar" as const,
        rightEndcap: "bar" as const,
        preset: "test",
        segment: "label",
        palette: getThemePalette("nord")!,
        light: lights[i % lights.length]!,
      },
    }));
    for (const second of [0, 1]) {
      const motion = effects.motion("shimmer", effects.clockAt(at(second), 1), STILL_FRAME);
      const row = motion.row(segmentRow("lights", 0), "bar", items);
      if (row.kind !== "moving") throw new Error("expected shimmer");
      row.wrap(new RichText("row"));
      effects.keep(motion.memory().motion);
      expect(effects.lastFrame()).toMatchObject(
        second === 0 ? { made: 3, reused: 0 } : { made: 0, reused: 3 },
      );
    }
  });

  test("a row says when it next changes: now while its loop moves, never while every part holds still", () => {
    const effects = new SessionEffects<RenderedLine>("s");
    const motion = effects.motion("shimmer", effects.clockAt(at(7), 1), STILL_FRAME);
    const moving = motion.row(segmentRow("row", 0), "bar", []);
    if (moving.kind !== "moving") throw new Error("shimmer is still");
    const row = moving.wrap(new RichText("abc", { style: "white on #235680" }));
    const nextChange = (colorSystem: ColorDepth): number =>
      Segment.validUntil(drawSegments(row, { maxWidth: 80, colorSystem }));
    // The bar's clock starts at 7, so the row is drawn at its own t = 0.
    expect(nextChange(ColorDepth.TRUECOLOR)).toBe(0);
    // At ansi the loop holds every cell still, and the row says so rather than
    // asking to be drawn again every frame.
    expect(nextChange(ColorDepth.STANDARD)).toBe(Number.POSITIVE_INFINITY);
  });

  test("a wheel and shimmer row holds still under reduced motion", () => {
    const effects = new SessionEffects<RenderedLine>("s");
    const motion = effects.motion(
      EFFECT_DOMAIN.global.toggle("wheel", "shimmer"), effects.clockAt(at(0), 1), STILL_FRAME,
    );
    const moving = motion.row(segmentRow("row", 0), "bar", []);
    if (moving.kind !== "moving") throw new Error("the selected loops were dropped");
    const strip = new RichText("abc", { style: "white on #235680" });
    const row = moving.wrap(strip);
    const draw = (t: number) => [...drawSegments(row, {
      frame: { time: at(t), host: effects }, maxWidth: 80,
      colorSystem: ColorDepth.TRUECOLOR, reducedMotion: true,
    })];
    const first = draw(0);
    const later = draw(200);
    expect(later).toEqual(first);
    expect(Segment.validUntil(later)).toBe(Number.POSITIVE_INFINITY);
  });

  test("a row keeps its motion when lines of another kind appear above it", () => {
    // One bar, its group's body closed and open: the open body's lines push the
    // bottom row lower, but it is the same row of the bar, so it moves alike.
    const grouped = (open: boolean): ValidatedConfig =>
      parseAndValidate(
        "<test>",
        `{
          segments: {
            inner: { template: 'inside the group' },
            bottom: { template: 'bottom row, the same in both renders' },
          },
          root: { v: [
            { kind: "group", name: "g", label: "g", open: ${open}, children: [{ v: ["inner", { seg: "inner", id: "inner-2" }] }] },
            "bottom",
          ] },
        }`,
        undefined,
        DEFAULT_DSL_CONFIG,
      );
    const closed = renderer(grouped(false));
    const opened = renderer(grouped(true));
    try {
      const bottom = ({ rows }: Frame): readonly Run[] =>
        rows.find(({ runs }) => plainOf(runs).includes("bottom row"))!.runs;
      for (const loop of LOOPS) {
        const effects = new SessionEffects<RenderedLine>("s");
        closed.render(loop, at(0), effects);
        const before = closed.render(loop, at(30), effects);
        const after = opened.render(loop, at(30), effects);
        // [LAW:verifiable-goals] The body really added lines above the row.
        expect(after.rows.length).toBeGreaterThan(before.rows.length);
        expect(bottom(after)).toEqual(bottom(before));
      }
    } finally {
      closed.dispose();
      opened.dispose();
    }
  });

  // A row is named by the placement that laid it, so a line of its own kind
  // landing above it, however it comes to land, leaves its motion alone.
  // Every loop, one session's effects: `before` is drawn from the start and
  // again at 30 s, then `after` at 30 s, and the row `rowOf` finds must draw
  // the same runs in both.
  type Draw = (
    loop: EffectName,
    when: Instant,
    effects: SessionEffects<RenderedLine>,
  ) => Frame;
  const drawing = (
    { render }: ReturnType<typeof renderer>,
    payload: object,
  ): Draw => (loop, when, effects) => render(loop, when, effects, payload);
  const rowWith =
    (text: string) =>
    ({ rows }: Frame): readonly Run[] =>
      rows.find(({ runs }) => plainOf(runs).includes(text))!.runs;
  function expectRowStill(
    before: Draw,
    after: Draw,
    rowOf: (frame: Frame) => readonly Run[],
  ): void {
    for (const loop of LOOPS) {
      const effects = new SessionEffects<RenderedLine>("s");
      before(loop, at(0), effects);
      const was = before(loop, at(30), effects);
      const now = after(loop, at(30), effects);
      // [LAW:verifiable-goals] A line really landed or left.
      expect(now.rows.length).not.toBe(was.rows.length);
      expect(rowOf(now)).toEqual(rowOf(was));
    }
  }
  const TOOL_RUNNING = "{{ if .activity.tool.running }}true{{ else }}false{{ end }}";
  // A bar's first row leads with the settings door, and a body's first row with
  // its close: a row that stops being first changes what it draws, which is no
  // fault of its motion. So each case holds a head row first, and the line
  // under test lands between it and the row under test.

  test("a row keeps its motion when a line its `when` shows appears above it, or goes", () => {
    const bar = renderer(
      parseAndValidate(
        "<test>",
        `{
          segments: {
            head: { template: 'the head row' },
            top: { template: 'a row the tool shows' },
            bottom: { template: 'bottom row, the same in both renders' },
          },
          root: { v: ["head", { seg: "top", when: '${TOOL_RUNNING}' }, "bottom"] },
        }`,
        undefined,
        DEFAULT_DSL_CONFIG,
      ),
    );
    try {
      const hidden = drawing(bar, {});
      const shown = drawing(bar, RUNNING);
      expectRowStill(hidden, shown, rowWith("bottom row"));
      expectRowStill(shown, hidden, rowWith("bottom row"));
    } finally {
      bar.dispose();
    }
  });

  test("a row keeps its motion when a config edit adds a placement above it", () => {
    const withRows = (rows: string): ValidatedConfig =>
      parseAndValidate(
        "<test>",
        `{
          segments: {
            head: { template: 'the head row' },
            added: { template: 'a row the edit adds' },
            // A placement's decoration follows its place among its siblings, which an
            // added placement moves: pinned, only its effect can differ.
            bottom: { template: 'bottom row, the same in both renders', bg: '#336699' },
          },
          root: { v: ["head", ${rows}] },
        }`,
        undefined,
        DEFAULT_DSL_CONFIG,
      );
    const before = renderer(withRows(`"bottom"`));
    const after = renderer(withRows(`"added", "bottom"`));
    try {
      expectRowStill(drawing(before, {}), drawing(after, {}), rowWith("bottom row"));
    } finally {
      before.dispose();
      after.dispose();
    }
  });

  test("a row in an open body keeps its motion when a line appears above it in the body", () => {
    const bar = renderer(
      parseAndValidate(
        "<test>",
        `{
          segments: {
            first: { template: 'the first row of the body' },
            above: { template: 'a row the tool shows' },
            deep: { template: 'deep row, the same in both renders' },
          },
          root: { v: [
            { kind: "group", name: "g", label: "g", open: true, children: [
              { v: ["first", { seg: "above", when: '${TOOL_RUNNING}' }, "deep"] },
            ] },
          ] },
        }`,
        undefined,
        DEFAULT_DSL_CONFIG,
      ),
    );
    try {
      expectRowStill(drawing(bar, {}), drawing(bar, RUNNING), rowWith("deep row"));
    } finally {
      bar.dispose();
    }
  });

  test("a composed row keeps its motion when a config edit adds a placement above it", () => {
    const withRows = (rows: string): ValidatedConfig =>
      parseAndValidate(
        "<test>",
        `{
          segments: {
            head: { template: 'the head row' },
            added: { template: 'a row the edit adds' },
            left: { template: 'composed row', bg: '#336699' },
            right: { template: 'and its right half', bg: '#996633' },
          },
          root: { v: ["head", ${rows}] },
        }`,
        undefined,
        DEFAULT_DSL_CONFIG,
      );
    const before = renderer(withRows(`{ h: ["left", "right"] }`));
    const after = renderer(withRows(`"added", { h: ["left", "right"] }`));
    try {
      expectRowStill(drawing(before, {}), drawing(after, {}), rowWith("composed row"));
    } finally {
      before.dispose();
      after.dispose();
    }
  });

  test("a composed row keeps its effect when the head its `when` hides is shown or hidden", () => {
    const bar = renderer(
      parseAndValidate(
        "<test>",
        `{
          segments: {
            head: { template: 'the head row' },
            lead: { template: 'lead cell' },
            tail: { template: 'tail cell' },
          },
          root: { v: ["head", { h: [{ seg: "lead", when: '${TOOL_RUNNING}' }, "tail"] }] },
        }`,
        undefined,
        DEFAULT_DSL_CONFIG,
      ),
    );
    try {
      const hidden = drawing(bar, {});
      const shown = drawing(bar, RUNNING);
      for (const [was, now] of [[hidden, shown], [shown, hidden]] as const) {
        for (const loop of LOOPS) {
          const effects = new SessionEffects<RenderedLine>("s");
          was(loop, at(0), effects);
          const before = was(loop, at(30), effects);
          const after = now(loop, at(30), effects);
          // [LAW:verifiable-goals] The same rows, the head cell gone or back.
          expect(after.rows.length).toBe(before.rows.length);
          expect(plainOf(after.rows.at(-1)!.runs)).not.toBe(plainOf(before.rows.at(-1)!.runs));
          // Every row's effect was kept: none was made afresh under a new name.
          expect(effects.lastFrame()).toMatchObject({ made: 0 });
        }
      }
    } finally {
      bar.dispose();
    }
  });

  test.each(["truecolor", "256"] as const)("at %s a dropped menu uses its disclosure hue while the trigger sits on another fan spoke", async (colorCompatibility) => {
    const rig = buildRig({
      source: `{
        globals: { palette: "tokyo-night", variation: "harmony-analogous", harmonyRun: 2, harmonyCount: 3 },
        actions: { pick: { set: "theme", from: "themes" } },
        segments: { mark: { template: "x" }, picker: { template: '{{ menu "pick" "▸" "▾" }}' } },
        root: { h: ["mark", "picker"] },
      }`,
    });
    try {
      const url = linkUrls(rig.draw().frame).find(
        (each) => menuTriggerOf(rig.config, effectsOf(each))?.member === "pick",
      );
      if (!url) throw new Error("expected a picker link");
      await rig.click(url);
      const fitted = [...rig.draw({ opts: { colorCompatibility } }).memory.record.fitted.values()];
      const trigger = fitted.flatMap((row) => row.cells).filter((cell) => cell.placement.id === "picker");
      expect(trigger).toHaveLength(2);
      const [inline, drop] = trigger.map((cell) => cell.placement.light?.hex);
      expect(inline).toBeDefined();
      expect(drop).toBeDefined();
      // The first rail cell and a depth-zero menu both take spoke zero.
      const first = fitted[0]!.cells[0]!.placement.light?.hex;
      expect(drop).toEqual(first);
      expect(drop).not.toEqual(inline);
    } finally {
      rig.dispose();
    }
  });

  test("a segment's dropped menu keeps its motion when the segment draws a line of its own above it", async () => {
    const rig = buildRig({
      source: `{
        actions: { applyTheme: { set: 'theme', from: 'themes' } },
        segments: {
          head: { template: 'the head row' },
          m: { template: 'first{{ if .activity.tool.running }}\\nsecond{{ end }} {{ menu "applyTheme" "▸" "▾" }}' },
        },
        root: { v: ["head", "m"] },
      }`,
      base: DEFAULT_DSL_CONFIG,
    });
    try {
      const opener = linkUrls(rig.draw().frame).find(
        (url) => menuTriggerOf(rig.config, effectsOf(url)) !== undefined,
      );
      if (opener === undefined) throw new Error("the segment hosts no menu opener");
      await rig.click(opener);
      const draw =
        (payload: object): Draw =>
        (loop, when, effects) =>
          rig.draw({
            payload,
            at: when,
            selection: selectionFor(rig.config, { effect: decidedEffect(loop), effects }),
          }).frame;
      // The menu's row is the one that lists a theme.
      expectRowStill(draw({}), draw(RUNNING), rowWith("textual-dark"));
    } finally {
      rig.dispose();
    }
  });

  test("a menu's row keeps its motion when another menu of its segment opens before it", async () => {
    const rig = buildRig({
      source: `{
        actions: {
          applyTheme: { set: 'theme', from: 'themes' },
          applyEndcaps: { set: 'endcaps', from: 'endcaps' },
        },
        segments: {
          head: { template: 'the head row' },
          m: { template: 'T {{ menu "applyTheme" "▸" "▾" }} {{ menu "applyEndcaps" "▸" "▾" }}' },
        },
        root: { v: ["head", "m"] },
      }`,
      base: DEFAULT_DSL_CONFIG,
    });
    try {
      const toggle = async (apply: string): Promise<void> => {
        const url = linkUrls(rig.draw().frame).find(
          (each) => menuTriggerOf(rig.config, effectsOf(each))?.member === apply,
        );
        if (url === undefined) throw new Error(`the segment hosts no ${apply} opener`);
        await rig.click(url);
      };
      const draw: Draw = (loop, when, effects) =>
        rig.draw({
          at: when,
          selection: selectionFor(rig.config, { effect: decidedEffect(loop), effects }),
        }).frame;
      const endcaps = rowWith("powerline");
      await toggle("applyEndcaps");
      for (const loop of LOOPS) {
        const effects = new SessionEffects<RenderedLine>("s");
        draw(loop, at(0), effects);
        const was = draw(loop, at(30), effects);
        // The theme menu drops its row above the endcaps menu's.
        await toggle("applyTheme");
        const now = draw(loop, at(30), effects);
        await toggle("applyTheme");
        expect(now.rows.length).toBeGreaterThan(was.rows.length);
        expect(endcaps(now)).toEqual(endcaps(was));
      }
    } finally {
      rig.dispose();
    }
  });
});

// [LAW:verifiable-goals] brandon-menus-sjhy.ju8: a segment's turn depends on
// where it sits. Near neighbours pace nearly alike, so the three here stand
// far apart, a different fill between them.
describe("the wheel paces each segment by where it sits", () => {
  const SEGMENTS = ["AAAA", "BBBB", "CCCC"];
  const WHEELED = parseAndValidate(
    "<test>",
    `{
      segments: {
        a: { template: 'AAAA', bg: '#336699' },
        gap1: { template: '${"-".repeat(30)}', bg: '#996633' },
        b: { template: 'BBBB', bg: '#336699' },
        gap2: { template: '${"-".repeat(30)}', bg: '#996633' },
        c: { template: 'CCCC', bg: '#336699' },
      },
      root: { rows: { wheeled: { h: ["a", "gap1", "b", "gap2", "c"] } } },
    }`,
    undefined,
    DEFAULT_DSL_CONFIG,
  );

  const fillOf = (rendered: Frame, word: string): string => {
    const ground = runUnder(rendered, word)?.bg;
    if (ground === undefined) throw new Error(`${word} is drawn without its own ground`);
    return ground;
  };

  // A moving band can fall between the marked cells at any one instant.
  test.each([
    ["wheel", "shimmer"],
    ["shimmer", "wheel"],
  ] as const)("adding %s then %s paints both and preserves either survivor's phase", (first, second) => {
    const { render, dispose } = renderer(WHEELED);
    const session = () => new SessionEffects<RenderedLine>("s");
    const layered = session();
    const firstOnly = session();
    const secondOnly = session();
    const both = EFFECT_DOMAIN.global.toggle(first, second);
    try {
      render(first, at(0), layered);
      render(first, at(0), firstOnly);
      render(both, at(30), layered);
      render(second, at(30), secondOnly);

      const combined = [75, 105, 120, 148].some((t) => {
        const frame = render(both, at(t), layered);
        const soloA = render(first, at(t), firstOnly);
        const soloB = render(second, at(t), secondOnly);
        return SEGMENTS.some((word) => {
          const fill = fillOf(frame, word);
          return fill !== fillOf(soloA, word) && fill !== fillOf(soloB, word);
        });
      });
      expect(combined).toBe(true);
      expect(layered.lastFrame().made).toBe(0);

      // Replay the same two choices. The loop that joined late has a different
      // clock from the first; either survivor must match its own solo run.
      for (const [survivor, solo] of [[first, firstOnly], [second, secondOnly]] as const) {
        const fork = session();
        const restarted = session();
        render(first, at(0), fork);
        render(both, at(30), fork);
        let visiblyContinued = false;
        for (const t of [360, 390, 440, 480, 510]) {
          const actual = render(survivor, at(t), fork);
          expect(actual.rows).toEqual(render(survivor, at(t), solo).rows);
          if (!sameDraw(actual, render(survivor, at(t), restarted))) visiblyContinued = true;
        }
        expect(visiblyContinued).toBe(true);
      }
    } finally {
      dispose();
    }
  });

  // [LAW:verifiable-goals] Every pair of catalogue loops, picked in either
  // order, draws another bar at some instant of their cycles.
  const PAIRS = LOOP_NAMES.flatMap((first, i) =>
    LOOP_NAMES.slice(i + 1).map((then): [LoopName, LoopName] => [first, then]),
  );
  test.each(PAIRS)("loops paint in the order picked: %s and %s in the other order draw another bar", (one, other) => {
    const { render, dispose } = renderer(WHEELED);
    try {
      const picked = (first: LoopName, then: LoopName) => {
        const effects = new SessionEffects<RenderedLine>("s");
        render(first, at(0), effects);
        const both = EFFECT_DOMAIN.global.toggle(first, then);
        render(both, at(0), effects);
        return { both, effects };
      };
      const forward = picked(one, other);
      const backward = picked(other, one);
      expect(forward.both).toBe(`${one}+${other}`);
      expect(backward.both).toBe(`${other}+${one}`);
      let differs = false;
      for (const t of [60, 148, 300]) {
        const a = render(forward.both, at(t), forward.effects);
        const b = render(backward.both, at(t), backward.effects);
        if (!sameDraw(a, b)) differs = true;
        // Picked one at a time or written at once, one order draws one bar.
        expect(a.rows).toEqual(render(forward.both, at(t), written(forward.both)).rows);
        expect(b.rows).toEqual(render(backward.both, at(t), written(backward.both)).rows);
      }
      expect(differs).toBe(true);
    } finally {
      dispose();
    }

    function written(name: EffectName): SessionEffects<RenderedLine> {
      const effects = new SessionEffects<RenderedLine>("s");
      render(name, at(0), effects);
      return effects;
    }
  });

  test("segments of one fill at different places turn to different colours, from the frame they all began in", () => {
    const { render, dispose } = renderer(WHEELED);
    try {
      const effects = new SessionEffects<RenderedLine>("s");
      const first = render("wheel", at(5), effects);
      expect(first.rows).toEqual(render("none", at(5)).rows);
      expect(new Set(SEGMENTS.map((word) => fillOf(first, word))).size).toBe(1);
      // Two colours can cross. Each segment must still follow a distinct path.
      const later = [35, 65, 95].map(t => render("wheel", at(t), effects));
      const paths = SEGMENTS.map(word => later.map(frame => fillOf(frame, word)).join(","));
      expect(new Set(paths).size).toBe(SEGMENTS.length);
    } finally {
      dispose();
    }
  });
});
