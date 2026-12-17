import { Oklch } from "@promptctl/rich-js";
import {
  colorStops,
  incandescence,
  reflection,
} from "../../src/window-app/motion-ink";

// [LAW:behavior-not-structure] Saturated endpoints on opposite sides of
// red must retain their chroma and cross zero without a trip through cyan.
test("a canvas ramp carries OKLCH and alpha to the display", () => {
  const stops = colorStops(
    [0, new Oklch(0.72, 0.31, 340, 0.2)],
    [1, new Oklch(0.72, 0.31, 20, 0.8)],
  );
  expect(stops[0]).toEqual([0, "oklch(0.72 0.31 340 / 0.2)"]);
  expect(stops.at(-1)).toEqual([1, "oklch(0.72 0.31 20 / 0.8)"]);
  expect(stops.length).toBeGreaterThan(2);
  for (const [at, ink] of stops.slice(1, -1)) {
    const [l, c, h, alpha] = ink
      .slice(6, -1)
      .split(/ +(?:\/ +)?/)
      .map(Number);
    expect(l).toBeCloseTo(0.72);
    expect(c).toBeCloseTo(0.31);
    expect((h! + 20) % 360).toBeCloseTo(40 * at);
    expect(alpha).toBeCloseTo(0.2 + 0.6 * at);
  }
});

test("a white core cools through yellow and orange to dark red in OKLCH", () => {
  const white = incandescence(1),
    yellow = incandescence(0.75),
    orange = incandescence(0.5),
    red = incandescence(0);
  expect(white.l).toBeCloseTo(1);
  expect(white.c).toBeCloseTo(0);
  expect(yellow.h).toBeGreaterThan(85);
  expect(orange.h).toBeGreaterThan(45);
  expect(orange.h).toBeLessThan(70);
  expect(red.h).toBeLessThan(30);
  expect(red.l).toBeLessThan(0.3);
  expect(incandescence(0.625)).toEqual(orange.mix(yellow, 0.5));
});

test("reflected light keeps the fitted paper and mixes resolved colors perceptually", () => {
  const reflected = reflection("#ffffff", "#000000");
  expect(reflected).toMatch(/^oklch\(/);
  expect(parseFloat(reflected.slice(6))).toBeCloseTo(1 / 3);
  expect(reflection("CanvasText")).toBe("CanvasText");
  expect(reflection("CanvasText", "#0156db")).toBe("#0156db");
});
