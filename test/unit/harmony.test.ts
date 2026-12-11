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
import { HARMONY_SCHEMES, fanVariation } from "../../src/themes/harmony";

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

test("fixed harmonies step through their own angles and both palette arcs take the short way", () => {
  const p = paletteWithRoots(350, 30, 310);
  measured(p, HARMONY_SCHEMES["harmony-analogous"], [310, 350, 30]);
  measured(p, HARMONY_SCHEMES["harmony-split"], [350, 140, 200]);
  measured(p, HARMONY_SCHEMES["harmony-triad"], [350, 110, 230]);
  measured(p, HARMONY_SCHEMES["harmony-square"], [350, 80, 170, 260]);
  measured(p, HARMONY_SCHEMES["harmony-golden"], [350, 127.5, 265, 42.5, 180]);
  measured(p, HARMONY_SCHEMES["harmony-arc"], [350, 10, 30, 350, 310]);
  measured(
    paletteWithRoots(40, 310, 170),
    HARMONY_SCHEMES["harmony-arc"],
    [40, 355, 310, 240, 170],
  );
});

test("ascending, centred fan spokes and rich-js ladders include the even-count and wrapped cases", () => {
  const p = paletteWithRoots(250, 20, 70);
  const fan = (count: number, spread: number) =>
    fanVariation({ harmonyCount: count, harmonySpread: spread, harmonyRun: 3 });
  measured(p, fan(4, 25), [212.5, 237.5, 262.5, 287.5]);
  measured(p, fan(7, 90), [340, 70, 160, 250, 340, 70, 160]);
  // Catalogue previews and live settings reuse the same cached variation at rest.
  expect(fan(3, 40)).toBe(HARMONY_SCHEMES.fan);
  expect(baseColours(p, fan(3, 40))).toEqual(
    baseColours(p, HARMONY_SCHEMES["harmony-analogous"]),
  );
  const split = HARMONY_SCHEMES["harmony-split"].hues[1]!;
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
    for (const v of Object.values(HARMONY_SCHEMES)) {
      for (const colour of baseColours(p, v)) {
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
      variation: HARMONY_SCHEMES["harmony-split"],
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
  const variation = fanVariation({
    harmonyCount: 7,
    harmonySpread: 5,
    harmonyRun: 3,
  });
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
