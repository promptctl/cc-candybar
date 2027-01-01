// [LAW:behavior-not-structure] The animation speed (brandon-menus-sjhy.nt2):
// at any speed above 1x every decorative animation — the bar's loop, a fade, a
// template's `frames` — runs that many times faster than at 1x, a change of
// speed moves no loop to another phase, and a readout of real time
// (`realtimeFrames`) keeps real time. Each renderer has its own speed, and the
// bar runs at the speed of the renderer drawing it.
import { withoutCheckout } from "../helpers/working-directory";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { textOf } from "../../src/render/frame";
import {
  FlexStrip, DEFAULT_TERMINAL_THEME, getThemePalette, RichText, Style, cellLen, type Renderable,
  EASES, EFFECT_CATALOGUE, GlyphEffected, Effected, typewriter, scramble,
} from "@promptctl/rich-js";
import { drawPreparedStrip, prepareStrip, type BuildLineOptions } from "../../src/render/strip";
import { spinnerText } from "../../src/render/spinner";

import { selectionFor } from "../../scripts/lib/draw-fixtures/selection";
import { SessionState } from "../../src/renderer/session-state";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { registerDslConfig } from "../../src/dsl/render";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { SessionEffects, type RowItem } from "../../src/render/effect";
import { framed, surfaceRecord, type SurfaceRecord } from "../helpers/frames";
import { segmentRow, type RenderedLine } from "../../src/dsl/node-registry";
import {
  COLOR_COMPATIBILITIES,
  LOOP_NAMES,
  ANIMATION_SPEED_NAMES,
  ANIMATION_SPEEDS,
  type AnimationSpeedName,
} from "../../src/themes";
import type { Instant } from "../../src/utils/instant";
import { RENDERER_NAMES, type Renderer } from "../../src/config/lanes";
import { PER_RENDERER } from "../../src/config/globals-fields";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { systemTimekeeper } from "../../scripts/lib/system-clock";

// A whole multiple of the ten-second cycles below, so `frames` reads its
// first frame at at(0).
const START = 1_800_000_000 as Instant;
const at = (seconds: number): Instant => (START + seconds) as Instant;

const STILL_FRAME = {
  transitions: false,
  source: { config: {}, preset: "default", revision: 0, width: 80 },
  last: null,
  returned: () => ({ drawing: null, deeper: [] }),
  hold: (line: string) => line,
};

// The bar's loop drawn at `when`, at `speed`: the effect's own t that frame.
const loopT = (
  fx: SessionEffects<string>,
  when: Instant,
  speed: AnimationSpeedName,
): number => {
  const motion = fx.motion(
    "shimmer",
    fx.clockAt(when, ANIMATION_SPEEDS[speed]),
    STILL_FRAME,
  );
  fx.keep(motion.memory().motion);
  return fx.lastFrame().loopTimes[0]!;
};

// [LAW:types-are-the-program] A table keyed by every speed: a speed added to
// the domain does not compile here until its expected behaviour is written.
const everySpeed = <Row extends readonly unknown[]>(
  rows: Record<AnimationSpeedName, Row>,
) => ANIMATION_SPEED_NAMES.map((speed) => [speed, ...rows[speed]] as const);

describe("the bar's loop runs at the session's animation speed", () => {
  test.each(
    everySpeed({
      "1x": [10],
      "5x": [50],
      "10x": [100],
      "20x": [200],
    }),
  )("ten seconds at %s are %d seconds of the loop", (speed, t) => {
    const fx = new SessionEffects<string>("s");
    loopT(fx, at(0), speed);
    expect(loopT(fx, at(10), speed)).toBeCloseTo(t, 9);
    expect(fx.lastFrame().speed).toBe(ANIMATION_SPEEDS[speed]);
  });

  test("a change of speed moves no loop to another phase: only its pace changes", () => {
    const fx = new SessionEffects<string>("s");
    loopT(fx, at(0), "1x");
    expect(loopT(fx, at(10), "1x")).toBeCloseTo(10, 9);
    // The frame the speed changes in reads where the loop already was.
    expect(loopT(fx, at(10), "20x")).toBeCloseTo(10, 9);
    expect(loopT(fx, at(11), "20x")).toBeCloseTo(30, 9);
    // And back: the time since passed at 20x, the time after at 1x.
    expect(loopT(fx, at(12), "1x")).toBeCloseTo(50, 9);
    expect(loopT(fx, at(13), "1x")).toBeCloseTo(51, 9);
  });

  test("a frame that is never drawn moves the clock by nothing", () => {
    const fx = new SessionEffects<string>("s");
    loopT(fx, at(0), "1x");
    // A render reads the clock at 20x and throws before it is drawn.
    fx.motion("shimmer", fx.clockAt(at(5), 20), STILL_FRAME);
    expect(loopT(fx, at(10), "1x")).toBeCloseTo(10, 9);
  });
});

describe("a fade runs at the session's animation speed", () => {
  const item = (id: string): RowItem => ({
    owner: new RichText(id, { end: "" }),
    placement: {
      id,
      effect: "bar",
      preset: "test",
      segment: "label",
      palette: getThemePalette("nord")!,
      leftEndcap: "bar", rightEndcap: "bar",
    },
  });
  const fades = {
    transitions: true,
    source: { config: {}, preset: "default", revision: 0, width: 80 },
    returned: (id: string, lines: readonly string[]) => ({
      drawing: lines.includes(id)
        ? {
            own: lines.filter((line) => line === id),
            opened: false,
            ground: DEFAULT_TERMINAL_THEME.backgroundColor,
          }
        : null,
      deeper: lines.filter((line) => line !== id),
    }),
    hold: (line: string) => line,
  };
  // One frame drawn at `when` and `speed`, `shown` saying whether `left` draws
  // in it; what is fading in after it.
  const frame = (
    fx: SessionEffects<string>,
    memory: SurfaceRecord<string>,
    when: Instant,
    speed: AnimationSpeedName,
    shown: boolean,
  ): ReadonlyArray<{ placement: string; t: number }> => {
    const motion = framed(
      fx,
      memory,
      "none",
      fx.clockAt(when, ANIMATION_SPEEDS[speed]),
      fades,
    );
    motion.placed("left", shown ? ["left"] : []);
    motion.row(segmentRow("r", 0), "bar", shown ? [item("left")] : []);
    motion.drawn();
    return fx.lastFrame().fades;
  };

  // A speed is picked by a write to the session's state, which ends every fade
  // in flight (its revision moves), so a fade runs at one speed throughout.
  test.each(
    everySpeed({
      "1x": [1.5, [{ placement: "left", t: 1.5 }]],
      "5x": [1.5, [{ placement: "left", t: 7.5 }]],
      "10x": [3, []],
      "20x": [1.5, []],
    }),
  )("at %s, a twenty-second fade %s s in is %j", (speed, later, fading) => {
    const fx = new SessionEffects<string>("s");
    const memory = surfaceRecord<string>();
    frame(fx, memory, at(0), speed, false);
    expect(frame(fx, memory, at(1), speed, true)).toEqual([
      { placement: "left", t: 0 },
    ]);
    expect(frame(fx, memory, at(1 + later / 2), speed, true)[0]!.t).toBeCloseTo(
      (later / 2) * ANIMATION_SPEEDS[speed],
      9,
    );
    expect(frame(fx, memory, at(1 + later), speed, true)).toEqual(fading);
  });
});

describe("a template's frames run at the session's animation speed; realtimeFrames does not", () => {
  const glyphs = "abcdefghij"
    .split("")
    .map((g) => `1 "${g}"`)
    .join(" ");
  const CONFIG = parseAndValidate(
    "<test>",
    `{
      segments: {
        anim: { template: 'anim={{ frames ${glyphs} }}' },
        real: { template: 'real={{ realtimeFrames ${glyphs} }}' },
      },
      root: { h: ["anim", "real"] },
    }`,
    undefined,
    DEFAULT_DSL_CONFIG,
  );

  // Every renderer's speed, the renderer drawing the session, and the one its
  // settings choose, which is the one drawing unless a test says otherwise.
  type Speeds = Readonly<Record<Renderer, AnimationSpeedName>>;
  const drawn = (
    drawing: Renderer,
    speeds: Speeds,
    seconds: readonly number[],
    chosen: Renderer = drawing,
  ): string => {
    const store = new VariableStore(systemTimekeeper);
    const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
    const compiled = registerDslConfig(CONFIG, registry, withoutCheckout("/tmp"));
    const effects = new SessionEffects<RenderedLine>("s");
    try {
      return seconds
        .map((s) =>
          textOf(
            drawPayload(
              CONFIG,
              compiled,
              store,
              registry,
              {},
              at(s),
              {
                endcaps: "plain",
                colorCompatibility: "none",
                wrap: true,
                padding: 1,
                width: 160,
              },
              selectionFor(CONFIG, {
                renderer: chosen,
                drawingRenderer: drawing,
                ...Object.fromEntries(
                  RENDERER_NAMES.map((r) => [PER_RENDERER.animationSpeed.key(r), speeds[r]]),
                ),
                effects,
              }),
            ).frame,
          ),
        )
        .at(-1)!;
    } finally {
      registry.dispose();
    }
  };

  // Ten glyphs a second apart: `frames` reads its animation seconds, and
  // `realtimeFrames` its wall seconds, since the session's first frame.
  test.each(
    everySpeed({
      "1x": [1, "anim=b", "real=b"],
      "5x": [1, "anim=f", "real=b"],
      "10x": [0.5, "anim=f", "real=a"],
      "20x": [0.4, "anim=i", "real=a"],
    }),
  )("at %s, %d s later draws %s and %s", (speed, later, anim, real) => {
    const bar = drawn(
      "native",
      { native: speed, juiced: "1x", tmux: "1x", web: "1x" },
      [0, later],
    );
    expect(bar).toContain(anim);
    expect(bar).toContain(real);
  });

  // Each renderer at its own speed: 0.4 s later is 0.4, 2, 4 and 8 animation
  // seconds, the first, third, fifth and ninth glyph.
  const OWN: Speeds = { native: "1x", juiced: "5x", tmux: "10x", web: "20x" };
  test.each([
    ["native", "anim=a"],
    ["juiced", "anim=c"],
    ["tmux", "anim=e"],
    ["web", "anim=i"],
  ] as const satisfies ReadonlyArray<readonly [Renderer, string]>)(
    "drawn by %s, the bar runs at that renderer's speed: %s",
    (renderer, anim) => {
      expect(drawn(renderer, OWN, [0, 0.4])).toContain(anim);
    },
  );

  // A renderer chosen whose lane does not draw the session leaves the bar to
  // the native statusline, which draws it at its own speed.
  test.each(["juiced", "tmux", "web"] as const)(
    "with %s chosen and the native statusline drawing, the bar runs at the native speed",
    (chosen) => {
      expect(drawn("native", OWN, [0, 0.4], chosen)).toContain("anim=a");
    },
  );
});

describe.each(COLOR_COMPATIBILITIES)("retained window paint at %s depth", depth => {
  const stacks = [...LOOP_NAMES, "wheel+sparkle", "sparkle+wheel", LOOP_NAMES.join("+"), [...LOOP_NAMES].reverse().join("+")];
  test.each(stacks)("%s agrees with terminal draws at speed and content boundaries", effect => {
    const config = parseAndValidate("<effects>", JSON.stringify({
      globals: { effect, webTransitions: false },
      segments: {
        painted: { template: '{{ action "choose" "abc  界 👩‍💻 é paint 🟢" }}' },
        clockGlyph: { template: '{{ realtimeFrames 1 "A" 1 "B" }}' },
      },
      actions: { choose: { set: "picked", to: "chosen" } },
      root: { h: ["painted", "clockGlyph"] },
    }), undefined, DEFAULT_DSL_CONFIG);
    const store = new VariableStore(systemTimekeeper);
    const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: new SessionState() });
    const compiled = registerDslConfig(config, registry, withoutCheckout("/tmp"));
    const effects = new SessionEffects<RenderedLine>("s");
    const draw = (seconds: number, speed: AnimationSpeedName, retainScene: boolean) =>
      drawPayload(config, compiled, store, registry, {}, at(seconds), {
        width: 80, wrap: true, endcaps: "powerline", padding: 1, colorCompatibility: depth,
      }, selectionFor(config, { renderer: "web", drawingRenderer: "web", webSpeed: speed, effects, retainScene }));
    try {
      const first = draw(0, "1x", true);
      expect(first.sample).toBeDefined();
      expect(first.sample!(at(-1))).toBeUndefined();
      const before = first.sample!(at(0.25))!.rows;
      expect(before).toEqual(draw(0.25, "1x", false).frame.rows);
      const faster = draw(0.25, "20x", true);
      expect(faster.frame.rows).toEqual(before);
      for (const time of [0.36, 0.56, 0.9]) {
        expect(faster.sample!(at(time))?.rows).toEqual(draw(time, "20x", false).frame.rows);
      }
      if (depth === "truecolor" && effect === "wheel")
        expect(faster.sample!(at(0.9))!.rows).not.toEqual(faster.frame.rows);
      expect(faster.sample!(at(1))).toBeUndefined();
      expect(textOf(draw(1, "20x", true).frame)).toContain("B");
    } finally {
      registry.dispose();
    }
  });
});

describe.each(COLOR_COMPATIBILITIES)("retained glyphs at %s depth", colorCompatibility => {
  const options: BuildLineOptions = { colorCompatibility, endcaps: "powerline", padding: 1, width: 30, wrap: true };
  const cells = [
    new RichText("a 界 👩‍💻 é", {style: Style.parse("white on blue").withLink("https://example.org/choice")}),
    new RichText(" 🟢  second", {style: "white on red"}),
  ];
  test.each(["typewriter", "scramble"] as const)("%s over a wheel preserves fitted columns and link targets", name => {
    const timing = {seconds: 2, ease: EASES.linear};
    const effect = name === "typewriter" ? typewriter(timing) : scramble(timing, 13);
    const wrap = (row: Renderable) => new Effected(
      new GlyphEffected(row, effect.effect, {key: "menu-row"}),
      EFFECT_CATALOGUE.loops.wheel({z: 7}), {key: "menu-row"},
    );
    const draw = (time: number, retain = false) =>
      drawPreparedStrip(prepareStrip(cells, options), options, {kind: "moving", time, wrap}, retain);
    const scene = draw(0, true);
    const text = (lines: typeof scene.lines) => lines.map(row => row.map(run => run.text).join(""));
    const end = text(draw(2).lines);
    expect(end.join("")).toContain("👩‍💻");
    expect(text(scene.lines)).not.toEqual(end);
    for (const time of [0, 0.125, 0.75, 1.375, 2]) {
      const sample = scene.resample!(time);
      expect(sample.lines).toEqual(draw(time).lines);
      expect(text(sample.lines).map(line => cellLen(line))).toEqual(end.map(line => cellLen(line)));
      expect(sample.lines.flat().some(run => run.link)).toBe(true);
    }
  });

  test("a spinner in an otherwise still strip changes only its marked glyph on the wall clock", () => {
    const label = new RichText("⠋ choice ", {style: Style.parse("bold").withLink("https://example.org/choice")});
    const strip = prepareStrip([label.append(spinnerText())], options);
    const scene = drawPreparedStrip(strip, options, {kind:"still"}, true, 0);
    expect(scene.layoutUntil!()).toBe(Infinity);
    const fit = jest.spyOn(FlexStrip.prototype, "render");
    let after: ReturnType<typeof drawPreparedStrip>;
    try {
      after = scene.resample!(0.04);
      scene.resample!(0.05);
      scene.resample!(0.08);
      expect(fit).not.toHaveBeenCalled();
    } finally { fit.mockRestore(); }
    const fresh = drawPreparedStrip(strip, options, {kind:"still"}, false, 0.04);
    expect(after.lines).toEqual(fresh.lines);
    const content = (lines: typeof scene.lines) => lines.flat().map(run => run.text).join("");
    expect(content(scene.lines)).toContain("⠋ choice ⠋");
    expect(content(after.lines)).toContain("⠋ choice ⠙");
    expect(after.nextChange).toBeCloseTo(2/30);
  });
});
