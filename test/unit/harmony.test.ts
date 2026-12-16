import {
  ColorDepth,
  compositedColor,
  ColorRgba,
  HUE_LOCKED_ROOTS,
  Oklch,
  Palette,
  getThemePalette,
  resolveColorRef,
} from "@promptctl/rich-js";
import {
  decorEntryColour,
  decorationFor,
  SHADES,
  type Variation,
} from "../../src/themes/decor";
import {
  HARMONY_NAMES,
  harmonyVariation,
  type HarmonyName,
  type HarmonyPoint,
} from "../../src/themes/harmony";

import { atRest } from "../helpers/decor";
import { cell } from "../helpers/decor-vocabulary";

const tokyo = getThemePalette("tokyo-night")!;
const grey = new ColorRgba(136, 136, 136);
// Leave the alert guard out of the way to measure the construction itself.
// Two separate short arcs cross zero in opposite directions in these fixtures.
function paletteWithRoots(primary: number, secondary: number, accent: number) {
  const roots = new Map([
    ["primary", primary],
    ["secondary", secondary],
    ["accent", accent],
  ]);
  return new Palette(
    "measured",
    true,
    tokyo.mapRoles((colour, role) => {
      const h = roots.get(role);
      return h !== undefined
        ? new Oklch(0.65, 0.11, h).toRgba()
        : HUE_LOCKED_ROOTS.has(role)
          ? grey
          : colour;
    }),
  );
}

const angle = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
const baseColours = (palette: Palette, v: Variation) =>
  v.hues.map((hue) => decorEntryColour(palette, { hue, shade: "base" }));
function measured(palette: Palette, v: Variation, angles: number[]) {
  const actual = baseColours(palette, v);
  expect(actual).toHaveLength(angles.length);
  actual.forEach((c, i) =>
    expect(angle(Oklch.fromRgba(c).h, angles[i]!)).toBeLessThan(1.5),
  );
}

const knobs = (
  harmonySpread: number,
  harmonyCount: number,
  harmonyRun = 3,
) => ({
  harmonySpread,
  harmonyCount,
  harmonyRun,
});
// A count of one lays no fan over a point: the plain scheme.
const plain = (name: HarmonyName) => harmonyVariation(name, knobs(40, 1));
const rest = atRest();

test("plain harmonies step through their own angles and both palette arcs take the short way", () => {
  const p = paletteWithRoots(350, 30, 310);
  measured(p, plain("harmony-analogous"), [350]);
  measured(p, plain("harmony-split"), [350, 140, 200]);
  measured(p, plain("harmony-triad"), [350, 110, 230]);
  measured(p, plain("harmony-square"), [350, 80, 170, 260]);
  measured(p, plain("harmony-golden"), [350, 127.5, 265, 42.5, 180]);
  measured(p, plain("harmony-arc"), [350, 10, 30, 350, 310]);
  measured(
    paletteWithRoots(40, 310, 170),
    plain("harmony-arc"),
    [40, 355, 310, 240, 170],
  );
});

test("the knobs lay a fan over every point of a scheme, spoke by spoke", () => {
  const p = paletteWithRoots(350, 30, 310);
  // Each spoke visits every point before the next spoke starts, so a short
  // row already walks the triad.
  measured(
    p,
    harmonyVariation("harmony-triad", knobs(20, 2)),
    [340, 100, 220, 0, 120, 240],
  );
  measured(
    p,
    harmonyVariation("harmony-split", knobs(30, 3)),
    [320, 110, 170, 350, 140, 200, 20, 170, 230],
  );
  expect(harmonyVariation("harmony-square", knobs(20, 2, 5)).run).toBe(5);
});

test("at the resting knobs a scheme fans each point 40 degrees either side", () => {
  const p = paletteWithRoots(350, 30, 310);
  measured(p, harmonyVariation("harmony-analogous", rest), [310, 350, 30]);
  measured(
    p,
    harmonyVariation("harmony-triad", rest),
    [310, 70, 190, 350, 110, 230, 30, 150, 270],
  );
});

test.each(["tokyo-night", "dracula", "nord"])(
  "on %s two points' fans that come near each other still draw distinct hues",
  (theme) => {
    const p = getThemePalette(theme)!;
    // The spokes a scheme lays on one root are fitted together. The arc's
    // points sit on three roots' wheels, so only turn schemes, whose spokes
    // all sit on primary's, promise this across the whole scheme. These
    // knobs put no two spokes on exactly the same angle, which is one hue.
    const turnSchemes = HARMONY_NAMES.filter((n) => n !== "harmony-arc");
    for (const [spread, count] of [
      [40, 3],
      [5, 2],
      [25, 3],
      [55, 2],
      [55, 3],
    ] as const)
      for (const name of turnSchemes) {
        const v = harmonyVariation(name, knobs(spread, count));
        const hexes = baseColours(p, v).map((c) => c.hex);
        expect([name, spread, count, new Set(hexes).size]).toEqual([
          name,
          spread,
          count,
          v.hues.length,
        ]);
      }
  },
);

test.each(HARMONY_NAMES)(
  "at one hue per point the spread knob leaves %s as it is",
  (name) => {
    const p = getThemePalette("tokyo-night")!;
    const drawn = (spread: number) =>
      baseColours(p, harmonyVariation(name, knobs(spread, 1))).map(
        (c) => c.hex,
      );
    expect(drawn(5)).toEqual(drawn(90));
  },
);

test("a hue no spoke of its scheme spells is refused by name", () => {
  const p = getThemePalette("tokyo-night")!;
  // Split has three points, so three hues per point make spokes 0..8; an
  // empty or hex index is not how a spoke spells 0.
  for (const hue of [
    "harmony-split/40/3/9",
    "harmony-split/40/3/",
    "harmony-split/40/3/0x1",
  ] as HarmonyPoint[])
    expect(() => decorEntryColour(p, { hue, shade: "base" })).toThrow(
      `not a harmony spoke: ${hue}`,
    );
});

test.each(HARMONY_NAMES)("every knob changes what %s draws", (name) => {
  const p = getThemePalette("tokyo-night")!;
  const drawn = (k: ReturnType<typeof knobs>) => {
    const v = harmonyVariation(name, k);
    return [baseColours(p, v).map((c) => c.hex), v.run];
  };
  for (const turned of [knobs(45, 3, 3), knobs(40, 4, 3), knobs(40, 3, 4)])
    expect(drawn(turned)).not.toEqual(drawn(rest));
  expect(harmonyVariation(name, rest).lightWithHue).toBe(true);
});

test("ascending, centred fan spokes and rich-js ladders include the even-count and wrapped cases", () => {
  const p = paletteWithRoots(250, 20, 70);
  const fan = (count: number, spread: number) =>
    harmonyVariation("harmony-analogous", knobs(spread, count));
  measured(p, fan(4, 25), [212.5, 237.5, 262.5, 287.5]);
  measured(p, fan(7, 90), [340, 70, 160, 250, 340, 70, 160]);
  const split = plain("harmony-split").hues[1]!;
  const shades = [
    "darken-3",
    "darken-2",
    "darken-1",
    "base",
    "lighten-1",
    "lighten-2",
    "lighten-3",
    "muted",
  ] as const;
  const ladder = shades.map(
    (shade) => decorEntryColour(p, { hue: split, shade }).hex,
  );
  expect(ladder).toEqual(
    shades.map(
      (s) =>
        resolveColorRef(p, "primary-split-1" + (s === "base" ? "" : "-" + s))
          .hex,
    ),
  );
  expect(new Set(ladder).size).toBe(8);
});

test.each(["tokyo-night", "dracula", "nord"])(
  "%s reserves a 20 degree margin around every semantic alert",
  (theme) => {
    const p = getThemePalette(theme)!;
    const alerts = [...HUE_LOCKED_ROOTS].map(
      (role) => Oklch.fromRgba(resolveColorRef(p, role)).h,
    );
    for (const name of HARMONY_NAMES) {
      for (const colour of baseColours(p, harmonyVariation(name, rest))) {
        const { h } = Oklch.fromRgba(colour);
        for (const alert of alerts)
          expect(angle(h, alert)).toBeGreaterThanOrEqual(20);
      }
    }
  },
);

test.each([
  ["tokyo-night", "muted", 3, ColorDepth.EIGHT_BIT],
  ["nord", "brightest", 6, ColorDepth.TRUECOLOR],
] as const)(
  "%s %s cell %i clears the drawn alerts at depth %s",
  (name, shade, index, depth) => {
    const palette = getThemePalette(name)!;
    const decor = {
      variation: harmonyVariation("harmony-split", rest),
      shade: SHADES[shade],
    };
    const { tint } = decorationFor(
      palette,
      { kind: "bar", decor, address: [cell(index, 12)] },
      depth,
    );
    const ink = compositedColor(tint, depth);
    for (const role of HUE_LOCKED_ROOTS) {
      const alert = compositedColor(resolveColorRef(palette, role), depth);
      expect(ink.hex).not.toBe(alert.hex);
      expect(
        angle(Oklch.fromRgba(ink).h, Oklch.fromRgba(alert).h),
      ).toBeGreaterThanOrEqual(20);
    }
  },
);

test("the narrow Mocha fan uses ordered, distinct spokes where its terminal can draw them", () => {
  const palette = getThemePalette("catppuccin-mocha")!;
  const variation = harmonyVariation("harmony-analogous", knobs(5, 7));
  const colours = (depth: ColorDepth) =>
    variation.hues.map((hue) =>
      compositedColor(
        decorEntryColour(palette, { hue, shade: "base" }, depth),
        depth,
      ),
    );
  const truecolour = colours(ColorDepth.TRUECOLOR);
  expect(new Set(truecolour.map((c) => c.hex)).size).toBe(7);
  const hs = truecolour.map((c) => Oklch.fromRgba(c).h);
  for (const [i, h] of hs.slice(1).entries()) {
    expect(h - hs[i]!).toBeGreaterThan(4);
    expect(h - hs[i]!).toBeLessThan(6);
  }
  const indexed = colours(ColorDepth.EIGHT_BIT);
  expect(new Set(indexed.map((c) => c.hex)).size).toBe(3);
  expect(indexed.map((c) => Oklch.fromRgba(c).h)).toEqual(
    indexed.map((c) => Oklch.fromRgba(c).h).sort((a, b) => a - b),
  );
  expect(new Set(colours(ColorDepth.STANDARD).map((c) => c.hex))).toEqual(
    new Set(["#ffffff"]),
  );
});
