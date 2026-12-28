import { curveName } from "../../site/ui/shatter/curve-library";
import { entryEffects, exitEffects } from "../../site/ui/shatter/effects";
import { budget } from "../../site/ui/shatter/fit";
import { orders } from "../../site/ui/shatter/order";
import { randomSettings } from "../../site/ui/shatter/randomize";
import { rampAt } from "../../site/ui/shatter/ramps";
import { endpointError, quantity } from "../../site/ui/shatter/ranges";

test("randomized settings replay from their displayed seed independently of other draws", () => {
  const first = randomSettings(813);
  const second = randomSettings(814);
  expect(second.seed).toBe(814);
  expect(second.ramps).not.toEqual(first.ramps);
  expect([second.shatter, second.shatterMotion, second.assemble, second.assembleMotion])
    .not.toEqual([first.shatter, first.shatterMotion, first.assemble, first.assembleMotion]);
  expect(randomSettings(first.seed)).toEqual(first);
});

test("rolls ease most controls, cover every panel and draw from the wider gallery", () => {
  const rolls = Array.from({ length: 24 }, (_, seed) => randomSettings(seed));
  const gallery = rolls.flatMap(({ ramps }) => {
    expect(ramps.shatter || ramps.shatterMotion || ramps.shatterStagger).toBeDefined();
    expect(ramps.assemble || ramps.assembleMotion || ramps.assembleStagger).toBeDefined();
    expect(ramps.scrambleSpeed || ramps.duration || ramps.hold).toBeDefined();
    expect(ramps.speed || ramps.gravity || ramps.tokens).toBeDefined();
    expect(ramps.pieces || ramps.energy || ramps.travel).toBeDefined();
    return Object.values(ramps).map(({ curve }) => curve);
  });
  expect(gallery.length).toBeGreaterThan(11 * rolls.length);
  expect(new Set(gallery.map(curveName)).size).toBeGreaterThan(20);
  expect(gallery.some((c) => c.kind === "spring")).toBe(true);
  expect(gallery.some((c) => c.kind === "cubic" && (c.y1 < 0 || c.y2 > 1))).toBe(true);
  expect(rolls.some(({ ramps }) => ramps.tokens)).toBe(true);
});

test("seeded rolls can pair every exit with different entrances", () => {
  const rolls = Array.from({ length: 48 }, (_, seed) => randomSettings(seed));
  expect(new Set(rolls.map((r) => r.shatterEffect))).toEqual(new Set(Object.keys(exitEffects)));
  expect(new Set(rolls.map((r) => r.assembleEffect))).toEqual(new Set(Object.keys(entryEffects)));
  for (const exit of Object.keys(exitEffects)) {
    const entrances = rolls.filter((r) => r.shatterEffect === exit).map((r) => r.assembleEffect);
    expect(new Set(entrances).size).toBeGreaterThan(1);
  }
});

test("fixed layout and serial mode guide timing without rerolling unrelated settings", () => {
  const dense = randomSettings(813, { segmentCount: 48, oneAtATime: true });
  const normal = randomSettings(813, { segmentCount: 0, oneAtATime: false });
  expect(dense).toMatchObject({ segmentCount: 48, oneAtATime: true });
  expect(normal).toMatchObject({ segmentCount: 0, oneAtATime: false });
  expect(dense.shatter).toBeGreaterThanOrEqual(1.5);
  expect(dense.assembleMotion).toBeGreaterThanOrEqual(2);
  expect(dense.ramps.assembleMotion?.to).toBeGreaterThanOrEqual(2);
  expect(dense.ramps.hold).toEqual(normal.ramps.hold);
  expect(dense.ramps.travel).toEqual(normal.ramps.travel);
  expect(dense.scrambleSpeed).toEqual(normal.scrambleSpeed);
});

test.each([0, 813, 0xffff_ffff])("seed %i yields editable timing, layout and gallery curves", (seed) => {
  const preset = randomSettings(seed);
  expect(preset.seed).toBe(seed);
  expect([0, 12, 18, 24, 36, 48]).toContain(preset.segmentCount);
  expect(Object.keys(orders)).toEqual(expect.arrayContaining([preset.shatterOrder, preset.assembleOrder]));
  expect(preset.assembleAfter).toBeGreaterThanOrEqual(0);
  expect(preset.assembleAfter).toBeLessThanOrEqual(100);
  expect(preset.assembleDelay % 10).toBe(0);
  expect(preset.assembleDelay).toBeGreaterThanOrEqual(0);
  expect(preset.assembleDelay).toBeLessThanOrEqual(2000);
  const { ramps } = preset;
  expect(Object.keys(ramps).length).toBeGreaterThan(0);
  for (const [key, ramp] of Object.entries(ramps)) {
    if (!quantity(key)) throw Error("Unknown control " + key);
    expect(endpointError(key, ramp.to)).toBe("");
    expect(curveName(ramp.curve)).not.toBe("Custom");
  }
  for (const progress of [.1, .25, .5, .75, .9]) {
    expect(rampAt(preset.speed, ramps.speed, progress)).toBeGreaterThan(0);
    expect(rampAt(preset.shatter, ramps.shatter, progress)).toBeGreaterThan(0);
    expect(rampAt(preset.shatterMotion, ramps.shatterMotion, progress)).toBeGreaterThan(0);
    expect(rampAt(preset.assemble, ramps.assemble, progress)).toBeGreaterThan(0);
    expect(rampAt(preset.assembleMotion, ramps.assembleMotion, progress)).toBeGreaterThan(0);
    const reading = rampAt(preset.tokens, ramps.tokens, progress);
    expect(reading).toBeGreaterThanOrEqual(1000);
    expect(reading).toBeLessThanOrEqual(budget);
  }
});
