import { Oklch } from "@promptctl/rich-js";
import { ramp } from "../../src/window-app/motion-ink";

// [LAW:behavior-not-structure] Saturated endpoints on opposite sides of
// red must retain their chroma and cross zero without a trip through cyan.
test("a canvas ramp carries OKLCH and alpha to the display", () => {
  const stops: Array<[number, string]> = [];
  const color = ramp(
    [0, new Oklch(0.72, 0.31, 340, 0.2)],
    [1, new Oklch(0.72, 0.31, 20, 0.8)],
  );
  color({ addColorStop: (at, ink) => stops.push([at, ink]) });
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
