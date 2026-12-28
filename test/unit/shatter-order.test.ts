import { artwork, rowHeight } from "../../site/ui/shatter/fit";
import { step } from "../../src/render/shatter/matter";
import { playback, status } from "../../site/ui/shatter/playback";

const tip = Array.from({ length: rowHeight }, (_, i) => Math.round(11 * Math.min(i + 1, rowHeight - i) / 15));
const bar = (healthy: boolean) => artwork(healthy, 1317, false, 11, tip, 813, 24);
const demo = { source: bar(false), next: bar(true), seed: 813, gravity: 1600, effects: { shatter: { pieces: 2 } } } as const;
// The 24-segment fit has three rows of eight, in reading order.
const rows = Array.from({ length: 24 }, (_, i) => i);
const zigzag = [...rows.slice(0, 8), ...rows.slice(8, 16).reverse(), ...rows.slice(16)];

function order(times: number[]) {
  expect(new Set(times).size).toBe(times.length);
  return times.map((_, i) => i).sort((a, b) => times[a]! - times[b]!);
}

test("row-by-row assembly waits for the top left even when the right side breaks first", () => {
  const player = playback({ ...demo, exit: { order: "right", startRate: .5 }, entry: { order: "rows" } });
  const presses = player.world.layers[0]!.supports.map((s) => s.press!.at);
  const x = order(presses).map((i) => demo.source.sites[i]!.center.x);
  expect(x).toEqual([...x].sort((a, b) => b - a));
  const starts = player.seek(15).current!.supports.map((s) => s.arrival!.start);
  expect(starts[0]).toBeGreaterThan(presses[0]!);
  expect(player.assembly).toEqual({ count: 0, first: starts[0], wait: starts[0] });
  expect(order(starts)).toEqual(rows);
  const openings = player.world.current!.supports.map((s) => s.opening!);
  expect(starts[1]! - starts[0]!).toBeCloseTo(openings[1]! - openings[0]!);
});

test("a delay can outlast all the debris without ending the pass", () => {
  const player = playback({ ...demo, exit: { order: "rows", segmentSpeed: 4 },
    entry: { order: "rows", afterPercent: 100, delayMs: 2000 } });
  const { count, first, wait } = player.assembly;
  expect(count).toBe(24);
  expect(wait).toBe(0);
  const gap = player.seek(first - step);
  expect(gap.layers).toHaveLength(1);
  expect(gap.idle).toBe(false);
  expect(status(gap)).toBe("Waiting");
  expect(player.seek(first).current!.supports[0]!.arrival!.start).toBe(first);
});

test("one at a time waits for landing, including on a backward seek", () => {
  const player = playback({ ...demo, source: demo.next, next: demo.source,
    entry: { order: "zigzag", oneAtATime: true, afterPercent: 100, delayMs: 250 } });
  const outgoing = player.world.layers[0]!.supports;
  const [first, second] = player.seek(10).current!.supports;
  const lastBreak = Math.max(...outgoing.map((s) => s.rupture!.time));
  expect(first!.arrival!.start).toBeCloseTo(lastBreak + .25, 8);
  const landed = first!.arrival!.seatedAt!;
  expect(second!.arrival!.start).toBeGreaterThanOrEqual(landed);
  expect(second!.arrival!.start).toBeLessThanOrEqual(landed + step);
  const before = player.seek(landed - step);
  expect(before.current!.supports[1]!.arrival).toBeUndefined();
  expect(status(before)).toBe("Assembling");
});

test.each([2, 36])("one at a time keeps Zigzag order even when starts would share a tick at %d×", (startRate) => {
  const player = playback({ ...demo, exit: { order: "zigzag", stagger: 0 },
    entry: { order: "zigzag", stagger: 0, oneAtATime: true, startRate } });
  expect(order(player.world.layers[0]!.supports.map((s) => s.press!.at))).toEqual(zigzag);
  const supports = player.seek(30).current!.supports;
  const arrivals = zigzag.map((i) => supports[i]!.arrival!);
  for (const [i, next] of arrivals.slice(1).entries())
    expect(next.start).toBeGreaterThanOrEqual(arrivals[i]!.seatedAt!);
});

test("stagger picks from the next available segments with a separate seeded order for each sequence", () => {
  function sequence(seed: number, exitStagger: number, entryStagger: number) {
    const { world } = playback({ ...demo, seed, exit: { order: "zigzag", stagger: exitStagger },
      entry: { order: "zigzag", stagger: entryStagger } });
    return {
      shatter: order(world.layers[0]!.supports.map((s) => s.press!.at)),
      assemble: order(world.current!.supports.map((s) => s.opening!)),
    };
  }
  expect(sequence(813, 0, 0)).toEqual({ shatter: zigzag, assemble: zigzag });
  const both = sequence(813, 2, 2);
  expect(sequence(813, 2, 2)).toEqual(both);
  expect(sequence(813, 2, 0)).toEqual({ shatter: both.shatter, assemble: zigzag });
  expect(sequence(813, 0, 2)).toEqual({ shatter: zigzag, assemble: both.assemble });
  expect(both.shatter).not.toEqual(both.assemble);
  const changed = sequence(814, 2, 2);
  for (const phase of ["shatter", "assemble"] as const) {
    expect(changed[phase]).not.toEqual(both[phase]);
    // [LAW:behavior-not-structure] Check how far ahead each choice was
    // among the segments still available, independent of the random draws.
    const remaining = [...zigzag];
    const choices = both[phase].map((segment) => {
      const index = remaining.indexOf(segment);
      expect(index).toBeGreaterThanOrEqual(0);
      remaining.splice(index, 1);
      return index;
    });
    expect(Math.max(...choices)).toBe(2);
    expect(remaining).toHaveLength(0);
  }
});

test.each(["left", "center", "outside"] as const)("%s sweeps across the full bar", (shatterOrder) => {
  const supports = playback({ ...demo, exit: { order: shatterOrder } }).world.layers[0]!.supports;
  const x = order(supports.map((s) => s.press!.at)).map((i) => supports[i]!.site.center.x);
  const distances = shatterOrder === "left" ? x : x.map(Math.abs);
  expect(distances).toEqual([...distances].sort((a, b) => shatterOrder === "outside" ? b - a : a - b));
});

test("Auto picks a complete directional pattern for each sequence and repeats the selection by seed", () => {
  const patterns = ["rows", "zigzag", "left", "right", "center", "outside"];
  function choices(seed: number, segmentSpeed = 1) {
    return Array.from({ length: 6 }, (_, pass) => {
      const { shatterOrder, assembleOrder } = playback({ ...demo, seed, pass, entry: { segmentSpeed } });
      expect(patterns).toContain(shatterOrder);
      expect(patterns).toContain(assembleOrder);
      return { shatterOrder, assembleOrder };
    });
  }
  const sequence = choices(813);
  expect(choices(813, 2)).toEqual(sequence);
  expect(choices(814)).not.toEqual(sequence);
  expect(new Set(sequence.map((pair) => pair.shatterOrder)).size).toBeGreaterThan(1);
  expect(new Set(sequence.map((pair) => pair.assembleOrder)).size).toBeGreaterThan(1);
  expect(sequence.some((pair) => pair.shatterOrder !== pair.assembleOrder)).toBe(true);

  // The animation should follow the same path as selecting the displayed
  // patterns explicitly, including when the pass is replayed.
  const auto = playback({ ...demo, pass: 2 });
  const explicit = playback({ ...demo, exit: { order: sequence[2]!.shatterOrder }, entry: { order: sequence[2]!.assembleOrder } });
  function path(player: typeof auto) {
    return {
      shatter: order(player.world.layers[0]!.supports.map((s) => s.press!.at)),
      assemble: order(player.world.current!.supports.map((s) => s.opening!)),
    };
  }
  expect(path(auto)).toEqual(path(explicit));
  auto.seek(.5);
  auto.seek(0);
  expect(path(auto)).toEqual(path(explicit));
});

test("the seed reproduces each random order independently", () => {
  function shuffle(seed: number) {
    const { world } = playback({ ...demo, seed, exit: { order: "random" }, entry: { order: "random" } });
    return {
      shatter: order(world.layers[0]!.supports.map((s) => s.press!.at)),
      assemble: order(world.current!.supports.map((s) => s.opening!)),
    };
  }
  const first = shuffle(813), changed = shuffle(814);
  expect(first.shatter).not.toEqual(first.assemble);
  expect(shuffle(813)).toEqual(first);
  expect(changed.shatter).not.toEqual(first.shatter);
  expect(changed.assemble).not.toEqual(first.assemble);
});
