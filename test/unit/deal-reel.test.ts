import type { Animation } from "@promptctl/rich-js";
import { dealReel, dealReelSeconds } from "../../src/render/setting-reel";
import { tickFromMilliseconds } from "../../src/utils/instant";

const received = tickFromMilliseconds(9300);
const options = ["teal", "orchid", "amber", "navy", "rose", "pine", "sand"];
const track = { key: "clock.left", received, to: "rose" };

// [LAW:behavior-not-structure] Drive only the deadlines advertised to a renderer.
// Each deadline must be reachable, advance the reel, and eventually stop waking it.
function ticksOf(reel: Animation<string>) {
  const ticks = [{ at: 0, value: reel.at(0) }];
  for (;;) {
    const { at } = ticks[ticks.length - 1]!;
    const next = reel.validUntil(at);
    if (next === Infinity) return ticks;
    expect(Number.isFinite(next) && next > at).toBe(true);
    expect(next).toBeLessThanOrEqual(8);
    expect(ticks.length).toBeLessThan(300);
    ticks.push({ at: next, value: reel.at(next) });
  }
}

test("every deadline advances one position in editor order and lands exactly on the target", () => {
  const minimumTicks = ticksOf(dealReel(track, [track.to])).length - 1;
  for (const to of options) {
    const reel = dealReel({ ...track, to }, options);
    const stop = dealReelSeconds({ key: track.key, received });
    const ticks = ticksOf(reel);
    const start = options.indexOf(reel.at(0));
    expect(start).toBeGreaterThanOrEqual(0);
    expect(ticks.length - 1).toBeGreaterThanOrEqual(minimumTicks);
    expect(ticks.length - 1).toBeLessThan(minimumTicks + options.length);
    expect(ticks.at(-1)).toEqual({ at: stop, value: to });
    for (const [i, { at, value }] of ticks.entries()) {
      expect(value).toBe(options[(start + i) % options.length]);
      if (i === 0) continue;
      const justBefore = at - Number.EPSILON * Math.max(1, at);
      expect(reel.at(justBefore)).toBe(ticks[i - 1]!.value);
      expect(reel.validUntil(justBefore)).toBe(at);
      expect(reel.validFrom(at)).toBe(at);
    }
    expect(reel.validUntil(stop)).toBe(Infinity);
    expect(reel.at(100)).toBe(to);
    expect(reel.validFrom(-1)).toBe(-Infinity);
    expect(reel.at(-1)).toBe(reel.at(0));
    expect(reel.reduced().at(0)).toBe(to);
  }
});

test("the cruise is at least 14 ticks/s and gives way to the longest 1.3× braking tail", () => {
  const finalGaps: number[] = [];
  for (let i = 0; i < 48; i++) {
    const spin = { ...track, key: `placement.${i}.right` };
    const stop = dealReelSeconds(spin);
    expect(stop).toBeGreaterThanOrEqual(3);
    expect(stop).toBeLessThanOrEqual(8);
    const ticks = ticksOf(dealReel(spin, options));
    const gaps = ticks.slice(1).map(({ at }, i) => at - ticks[i]!.at);
    const cruise = gaps[0]!;
    expect(cruise).toBeLessThanOrEqual(1 / 14 + 1e-12);
    const brake = gaps.findIndex((gap) => gap > cruise + 1e-12);
    expect(brake).toBeGreaterThan(1);
    expect(gaps.length - brake).toBeGreaterThan(1);
    for (const gap of gaps.slice(0, brake)) expect(gap).toBeCloseTo(cruise, 12);
    // Another braking hold would have to be shorter than a cruise hold.
    expect(gaps[brake]! / cruise).toBeLessThanOrEqual(1.3 + 1e-12);
    for (let t = brake + 1; t < gaps.length; t++) {
      expect(gaps[t]! / gaps[t - 1]!).toBeCloseTo(1.3, 10);
    }
    const finalGap = gaps.at(-1)!;
    expect(finalGap).toBeLessThanOrEqual(1.4);
    expect(finalGap).toBeCloseTo(Math.min(1.4, 0.8 * stop * (1 - 1 / 1.3)), 12);
    finalGaps.push(finalGap);
  }
  expect(Math.min(...finalGaps)).toBeLessThan(1);
  expect(Math.max(...finalGaps)).toBeCloseTo(1.4, 12);
});

test("a fresh sparse sampler can seek through a deal in any order", () => {
  const ticks = ticksOf(dealReel(track, options));
  const sparse = dealReel(track, options);
  for (const t of [7.8, 2.5, 0, 0.002, 3.1, 1, 2.5, 8]) {
    const i = ticks.findLastIndex(({ at }) => at <= t);
    expect(sparse.at(t)).toBe(ticks[i]!.value);
    expect(sparse.validUntil(t)).toBe(ticks[i + 1]?.at ?? Infinity);
  }
});

test("the receipt and full field key seed independent, reproducible starts and stops", () => {
  const keys = ["clock.left", "clock.right", "branch.left", "branch.right"];
  const instants = [received, tickFromMilliseconds(9301)];
  const draws = instants.map((receipt) =>
    keys.map((key) => {
      const field = { key, received: receipt };
      const stop = dealReelSeconds(field);
      const start = dealReel({ ...field, to: "rose" }, options).at(0);
      expect(dealReel({ ...field, to: "amber" }, options).at(0)).toBe(start);
      expect(dealReelSeconds({ ...field })).toBe(stop);
      return { start, stop };
    }),
  );
  for (const fields of draws) {
    expect(new Set(fields.map(({ start }) => start)).size).toBeGreaterThan(1);
    expect(new Set(fields.map(({ stop }) => stop)).size).toBe(keys.length);
  }
  expect(draws[0]!.map(({ start }) => start)).not.toEqual(
    draws[1]!.map(({ start }) => start),
  );
  expect(draws[0]!.map(({ stop }) => stop)).not.toEqual(
    draws[1]!.map(({ stop }) => stop),
  );
});

test("repeated strip entries and unchanged landings still get every scheduled tick", () => {
  const strip = ["a", "a", "b", "c"];
  const initial = dealReel({ ...track, to: "a" }, strip).at(0);
  const ticks = ticksOf(dealReel({ ...track, to: initial }, strip));
  expect(ticks[0]!.value).toBe(initial);
  expect(ticks.at(-1)).toEqual({ at: dealReelSeconds(track), value: initial });
  const b = ticks.findIndex(({ value }) => value === "b");
  expect(b).toBeGreaterThanOrEqual(0);
  expect(ticks.slice(b, b + 5).map(({ value }) => value)).toEqual([
    "b",
    "c",
    "a",
    "a",
    "b",
  ]);

  const single = ticksOf(dealReel(track, [track.to]));
  expect(single.length).toBeGreaterThan(1);
  expect(single.every(({ value }) => value === track.to)).toBe(true);
  expect(single.at(-1)!.at).toBe(dealReelSeconds(track));
});

test("a custom landing shares the strip with the ordered editor options", () => {
  const to = "custom";
  const ticks = ticksOf(dealReel({ ...track, to }, options));
  const custom = ticks.findIndex(({ value }) => value === to);
  expect(custom).toBeGreaterThanOrEqual(0);
  expect(
    ticks
      .slice(custom + 1, custom + 1 + options.length)
      .map(({ value }) => value),
  ).toEqual(options);
  expect(ticks.at(-1)).toEqual({ at: dealReelSeconds(track), value: to });
});
