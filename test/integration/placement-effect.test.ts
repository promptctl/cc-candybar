import { withoutCheckout } from "../helpers/working-directory";
import { EFFECT_CATALOGUE } from "@promptctl/rich-js";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { plainOf, textOf, type Frame, type Run } from "../../src/render/frame";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { sameDraw } from "../helpers/frame";
// [LAW:verifiable-goals] brandon-effects-2gka.bm1: a placement can carry its own
// effect. Its `effect` setting moves that placement's cells and the seams that
// show its colour, on a clock of its own, and every other cell of the row is
// drawn exactly as it is without the setting.

import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { linkUrls } from "../helpers/frame";
import { selectionFor } from "../../scripts/lib/draw-fixtures/selection";

import { SessionState } from "../../src/renderer/session-state";
import { VariableStore } from "../../src/var-system/store";
import { SourceRegistry } from "../../src/var-system/sources";
import { registerDslConfig } from "../../src/dsl/render";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { parseSettingSpelling, settingsOf, type ValidatedConfig } from "../../src/config/dsl-types";
import { SessionEffects } from "../../src/render/effect";
import type { RenderedLine } from "../../src/dsl/node-registry";
import { menuStateKey } from "../../src/config/menu-keys";
import { decidedEffect, type EffectName } from "../../src/themes";
import { EFFECT_DOMAIN } from "../../src/themes/policy";
import type { Instant } from "../../src/utils/instant";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { heldClock } from "../helpers/held-clock";

import { sessionIdOf } from "../../src/daemon/foundations/session-id";

const S = sessionIdOf("s");

const START = 1_800_000_000 as Instant;
const at = (seconds: number): Instant => (START + seconds) as Instant;
// Pulse breathes within its first minute; shimmer, a slow sweep, crosses a
// row this short only after its first three.
const INSTANTS = [0, 5, 11, 20, 33, 47, 90, 180, 200, 230, 260, 300];

// Where on its row the placement named by text no other cell draws sits: a
// looping effect measures the row's extent, which an edge placement bounds.
type Seat = "first" | "middle" | "last";
const SEATS: Readonly<Record<Seat, (placed: string) => string>> = {
  first: (placed) => `${placed}, "left", "right"`,
  middle: (placed) => `"left", ${placed}, "right"`,
  last: (placed) => `"left", "right", ${placed}`,
};

// A row of placements, one of them named by text no other cell draws.
const row = (middle: string, seat: Seat = "middle"): ValidatedConfig =>
  parseAndValidate(
    "<test>",
    `{
      segments: {
        left: { template: 'left cell' },
        middle: { template: 'MIDDLE' },
        right: { template: 'right cell' },
      },
      root: { h: [${SEATS[seat](middle)}] },
    }`,
    undefined,
    DEFAULT_DSL_CONFIG,
  );
const PULSE = `{ seg: "middle", settings: { effect: "pulse" } }`;
const PLAIN = row(`"middle"`);
const PULSING = row(PULSE);

// The session every render here draws for, whose state `renderer` seeds.
const PAYLOAD = { session_id: "s" };

function renderer(
  config: ValidatedConfig,
  state: Readonly<Record<string, string>> = {},
): {
  readonly render: (
    bar: EffectName,
    when: Instant,
    effects: SessionEffects<RenderedLine>,
  ) => Frame;
  readonly dispose: () => void;
} {
  const store = new VariableStore(heldClock(new Date(0)));
  const session = new SessionState();
  session.take(S, null, null);
  for (const [key, value] of Object.entries(state)) session.set(S, key, value);
  const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: session });
  const compiled = registerDslConfig(config, registry, withoutCheckout("/tmp"));
  const opts = {
    endcaps: "powerline" as const,
    colorCompatibility: "truecolor" as const,
    wrap: true,
    padding: 1,
    width: 160,
  };
  return {
    render: (bar, when, effects) =>
      drawPayload(config, compiled, store, registry, PAYLOAD, when, opts, selectionFor(config, { effect: decidedEffect(bar), effects }),
      ).frame,
    dispose: () => registry.dispose(),
  };
}

// Each screen cell of a line: its glyph and the look it is drawn in.
function screenCells(line: readonly Run[]): string[] {
  return line.flatMap(({ text, ...look }) => {
    const drawn = JSON.stringify(look);
    return [...text].map((glyph) => `${glyph}${drawn}`);
  });
}

// The columns the middle placement's colours show in: its cell (the text and
// the padding each side of it) and the seam either side of it — the one into it
// shows its fill as ground, the one out of it as ink. Counted as screen cells.
function middleColumns(line: readonly Run[]): { from: number; to: number } {
  const at = [...plainOf(line).split("MIDDLE")[0]!].length;
  const padding = 1;
  const seam = 1;
  return {
    from: at - padding - seam,
    to: at + "MIDDLE".length + padding + seam,
  };
}

describe("a placement's effect setting", () => {
  test("a fresh placement follows the bar and accepts any catalogue loops in the order written", () => {
    const setting = settingsOf({}, DEFAULT_DSL_CONFIG.styles).effect!;
    expect(setting.default).toBe("bar");
    const parse = (value: string) => parseSettingSpelling(setting, value);
    const catalogue = Object.keys(EFFECT_CATALOGUE.loops);
    for (const value of ["bar", "none", ...catalogue]) {
      expect(parse(value)).toBe(value);
    }
    expect(parse("shimmer+wheel")).toBe("shimmer+wheel");
    expect(parse("wheel+shimmer")).toBe("wheel+shimmer");
    const reversed = [...catalogue].reverse().join("+");
    expect(parse(reversed)).toBe(reversed);
    expect(parse("wheel+wheel")).toBeUndefined();
    expect(parse("bar+wheel")).toBeUndefined();
  });

  test.each(
    (["none", "shimmer", "sparkle"] as const).flatMap((bar) =>
      (Object.keys(SEATS) as Seat[]).map((seat) => [bar, seat] as const),
    ),
  )(
    "under a bar wearing %s, pulse on the %s placement of its row moves its cells and nothing else",
    (bar, seat) => {
      const plain = renderer(row(`"middle"`, seat));
      const pulsing = renderer(row(PULSE, seat));
      try {
        const plainFx = new SessionEffects<RenderedLine>("s");
        const pulsingFx = new SessionEffects<RenderedLine>("s");
        let moved = false;
        for (const s of INSTANTS) {
          const before = plain.render(bar, at(s), plainFx);
          const after = pulsing.render(bar, at(s), pulsingFx);
          expect(textOf(after)).toBe(textOf(before));
          expect(linkUrls(after)).toEqual(linkUrls(before));
          after.rows.forEach(({ runs }, i) => {
            const held = before.rows[i]!.runs;
            if (!plainOf(runs).includes("MIDDLE")) {
              expect(runs).toEqual(held);
              return;
            }
            const { from, to } = middleColumns(runs);
            const was = screenCells(held);
            const is = screenCells(runs);
            is.forEach((cell, col) => {
              if (col < from || col >= to) expect(cell).toBe(was[col]);
            });
            if (is.slice(from, to).join() !== was.slice(from, to).join())
              moved = true;
          });
        }
        // [LAW:verifiable-goals] Otherwise the equalities above prove nothing.
        expect(moved).toBe(true);
      } finally {
        plain.dispose();
        pulsing.dispose();
      }
    },
  );

  test("its clock starts when it comes into force for that placement", () => {
    const pulsing = renderer(PULSING);
    const plain = renderer(PLAIN);
    try {
      // The session has drawn the plain row since 0; pulse comes into force on
      // the middle placement at 300, so its first frame is at rest.
      const effects = new SessionEffects<RenderedLine>("s");
      plain.render("none", at(0), effects);
      expect(pulsing.render("none", at(300), effects).rows).toEqual(
        plain.render("none", at(300), new SessionEffects<RenderedLine>("s")).rows,
      );
      expect(effects.lastFrame().own).toEqual([
        { placement: "middle", effect: "pulse", loopTimes: [0] },
      ]);
      pulsing.render("none", at(312), effects);
      expect(effects.lastFrame().own).toEqual([
        { placement: "middle", effect: "pulse", loopTimes: [12] },
      ]);
      // Dropped from the bar, it is no longer in force for the session.
      plain.render("none", at(320), effects);
      expect(effects.lastFrame().own).toEqual([]);
    } finally {
      pulsing.dispose();
      plain.dispose();
    }
  });

  test("a placement retains a surviving loop and rejoins both global loops when set to bar", () => {
    const global = EFFECT_DOMAIN.global.toggle("shimmer", "wheel");
    const followed = renderer(PLAIN);
    const own = renderer(row('{ seg: "middle", settings: { effect: "wheel+shimmer" } }'));
    const wheel = renderer(row('{ seg: "middle", settings: { effect: "wheel" } }'));
    try {
      const active = new SessionEffects<RenderedLine>("s");
      const reference = new SessionEffects<RenderedLine>("s");
      wheel.render(global, at(0), active);
      wheel.render(global, at(0), reference);
      own.render(global, at(30), active);
      expect(active.lastFrame().own).toEqual([
        { placement: "middle", effect: "wheel+shimmer", loopTimes: [30, 0] },
      ]);
      const lit = INSTANTS.some((s) =>
        !sameDraw(own.render(global, at(30 + s), active), wheel.render(global, at(30 + s), reference)),
      );
      expect(lit).toBe(true);
      expect(wheel.render(global, at(340), active).rows).toEqual(wheel.render(global, at(340), reference).rows);
      const baseline = new SessionEffects<RenderedLine>("s");
      followed.render(global, at(0), baseline);
      expect(followed.render(global, at(360), active).rows).toEqual(followed.render(global, at(360), baseline).rows);
      expect(active.lastFrame().own).toEqual([]);
    } finally {
      wheel.dispose();
      own.dispose();
      followed.dispose();
    }
  });

  test("turning off an inherited wheel preserves the placement's running shimmer", () => {
    const global = EFFECT_DOMAIN.global.toggle("wheel", "shimmer");
    const bar = renderer(PLAIN);
    const detached = renderer(row('{ seg: "middle", settings: { effect: "shimmer" } }'));
    const newcomer = renderer(row('{ seg: "middle", id: "new", settings: { effect: "shimmer" } }'));
    const middle = (frame: Frame) => {
      const { runs } = frame.rows.find(({ runs }) => plainOf(runs).includes("MIDDLE"))!;
      const { from, to } = middleColumns(runs);
      return screenCells(runs).slice(from + 1, to - 1);
    };
    try {
      const active = new SessionEffects<RenderedLine>("s");
      const solo = new SessionEffects<RenderedLine>("s");
      bar.render(global, at(0), active);
      const resting = middle(bar.render("shimmer", at(0), solo));
      let swept = false;
      for (const offset of INSTANTS) {
        const t = 30 + offset;
        const cells = middle(detached.render(global, at(t), active));
        expect(active.lastFrame().own).toEqual([
          { placement: "middle", effect: "shimmer", loopTimes: [t] },
        ]);
        expect(cells).toEqual(middle(bar.render("shimmer", at(t), solo)));
        if (cells.some((cell, index) => cell !== resting[index])) swept = true;
      }
      expect(swept).toBe(true);

      // The same explicit selection on a placement that has never followed
      // the bar starts its own loop when it first appears.
      newcomer.render(global, at(350), active);
      expect(active.lastFrame().own).toEqual([
        { placement: "new", effect: "shimmer", loopTimes: [0] },
      ]);
    } finally {
      bar.dispose();
      detached.dispose();
      newcomer.dispose();
    }
  });

  test("none stands a placement still on a moving bar", () => {
    const still = renderer(row(`{ seg: "middle", settings: { effect: "none" } }`));
    try {
      const effects = new SessionEffects<RenderedLine>("s");
      const frames = INSTANTS.map((s) => still.render("shimmer", at(s), effects));
      const middle = frames.map((frame) => {
        const { runs } = frame.rows.find((r) => plainOf(r.runs).includes("MIDDLE"))!;
        const { from, to } = middleColumns(runs);
        // Its own cell, short of the seams, which show its neighbours too.
        return screenCells(runs).slice(from + 1, to - 1).join();
      });
      for (const cells of middle) expect(cells).toBe(middle[0]);
      // [LAW:verifiable-goals] The bar around it did move.
      expect(frames.some((frame) => !sameDraw(frame, frames[0]!))).toBe(true);
    } finally {
      still.dispose();
    }
  });

  // The bar's effect is kept under a scope no placement id can equal, so a
  // placement named `bar` wears its own effect, not the bar's.
  test("a placement named bar wears its own effect", () => {
    const plain = renderer(PLAIN);
    const named = renderer(
      row(`{ seg: "middle", id: "bar", settings: { effect: "pulse" } }`),
    );
    try {
      const plainFx = new SessionEffects<RenderedLine>("s");
      const namedFx = new SessionEffects<RenderedLine>("s");
      const differs = INSTANTS.some(
        (s) =>
          !sameDraw(named.render("shimmer", at(s), namedFx), plain.render("shimmer", at(s), plainFx)),
      );
      expect(differs).toBe(true);
      expect(namedFx.lastFrame().own).toEqual([
        expect.objectContaining({ placement: "bar", effect: "pulse" }),
      ]);
    } finally {
      plain.dispose();
      named.dispose();
    }
  });

  // Every cell a placement lays is its own: the band its open menu drops
  // stands still with it on a moving bar.
  test("an open menu's band wears its placement's effect", () => {
    const config = parseAndValidate(
      "<test>",
      `{
        actions: { applyTheme: { set: 'theme', from: 'themes' } },
        segments: {
          left: { template: 'left cell' },
          picker: { template: '{{ menu "applyTheme" "▸" "▾" }}' },
        },
        root: { h: ["left", { seg: "picker", settings: { effect: "none" } }] },
      }`,
      undefined,
      DEFAULT_DSL_CONFIG,
    );
    const open = renderer(config, {
      [menuStateKey(
        { preset: "default", id: "picker", segment: "picker" },
        "applyTheme",
        undefined,
      )]: "applyTheme",
    });
    try {
      const effects = new SessionEffects<RenderedLine>("s");
      const frames = INSTANTS.map((s) => open.render("shimmer", at(s), effects));
      const band = frames.map(({ rows }) => rows.find((r) => plainOf(r.runs).includes("✕"))!);
      expect(band[0]).toBeDefined();
      for (const row of band) expect(row).toEqual(band[0]);
      // [LAW:verifiable-goals] The bar above it did move.
      const top = ({ rows }: Frame) => ({ rows: rows.slice(0, 1) });
      expect(frames.some((frame) => !sameDraw(top(frame), top(frames[0]!)))).toBe(true);
    } finally {
      open.dispose();
    }
  });

  test("a segment may not declare it, and a placement may set only an effect", () => {
    expect(() =>
      parseAndValidate(
        "<test>",
        `{ segments: { x: { template: 'x', settings: { effect: { label: "e", domain: ["a"], default: "a" } } } } }`,
        undefined,
        DEFAULT_DSL_CONFIG,
      ),
    ).toThrow(/setting "effect" is one every placement already has/);
    expect(() => row(`{ seg: "middle", settings: { effect: "glow" } }`)).toThrow(
      /effect/,
    );
  });
});
