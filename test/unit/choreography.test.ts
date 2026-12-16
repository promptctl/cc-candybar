import {
  choreograph,
  sample,
  type Choreography,
  type Cue,
} from "../../src/render/choreography";
import { inCells, pictureOf, type MeasuredBar } from "../../src/render/picture";
import { partKey } from "../../src/render/part";

// Each letter is one painted cell of its placement, dots are transparent.
const body = (key: string, text: string) => ({
  text,
  clickable: false,
  attrs: [],
  [partKey]: { kind: "body", key },
});
const bar = (...lines: string[]) =>
  inCells(
    pictureOf(
      lines.map((line) => ({
        runs: Array.from(line, (key) => body(key, key === "." ? " " : key)),
      })),
    ),
  );

function offset(bar: MeasuredBar, dx: number, dy: number): MeasuredBar {
  return {
    picture: bar.picture,
    bounds: new Map(
      [...bar.bounds].map(([g, b]) => [g, { ...b, x: b.x + dx, y: b.y + dy }]),
    ),
  };
}

const keysAt = (plan: Choreography, ms: number) =>
  sample(plan, ms)
    .solids.map((s) => s.section.key)
    .sort();

test("a replacement owns nothing during the gap, then settles while both impacts cool", () => {
  const plan = choreograph(bar("a"), bar("b"), 10);
  const out = plan.exits[0]!,
    into = plan.entrances[0]!;
  expect(out.impact - out.start).toBeGreaterThanOrEqual(150);
  expect(out.impact - out.start).toBeLessThanOrEqual(300);
  for (const cue of [out, into]) {
    expect(cue.end - cue.impact).toBeGreaterThanOrEqual(50);
    expect(cue.end - cue.impact).toBeLessThanOrEqual(100);
  }
  expect(into.start).toBeGreaterThan(out.end);
  expect(keysAt(plan, out.end - 0.001)).toEqual(["a"]);
  expect(keysAt(plan, out.end)).toEqual([]);
  expect(keysAt(plan, into.start - 0.001)).toEqual([]);
  expect(keysAt(plan, into.start)).toEqual(["b"]);
  const landed = sample(plan, into.end);
  expect(landed.solids).toMatchObject([
    { phase: "settled", section: { key: "b" } },
  ]);
  expect(landed.aftermath.map((a) => a.age)).toEqual([
    into.end - out.impact,
    into.end - into.impact,
  ]);
  expect(plan.duration - into.end).toBeGreaterThanOrEqual(1000);
  expect(sample(plan, plan.duration - 1).aftermath).toHaveLength(2);
  expect(sample(plan, plan.duration)).toEqual({
    solids: landed.solids,
    aftermath: [],
  });
});

test("empty start, exit only and a no-op have no phantom activity", () => {
  const empty = bar(),
    full = bar("aabbcc");
  const startup = choreograph(empty, full, 71);
  expect(startup.exits).toHaveLength(0);
  expect(keysAt(startup, -1)).toEqual([]);
  expect(keysAt(startup, 0)).toHaveLength(1);
  expect(keysAt(startup, startup.duration)).toEqual(["a", "b", "c"]);
  const stop = choreograph(full, empty, 71);
  expect(stop.entrances).toHaveLength(0);
  expect(keysAt(stop, 0)).toEqual(["a", "b", "c"]);
  expect(sample(stop, stop.duration)).toEqual({ solids: [], aftermath: [] });
  expect(choreograph(empty, empty, 71).duration).toBe(0);
  expect(choreograph(full, full, 71, new Set()).duration).toBe(0);
});

test("only positive-area overlaps block, even across fractional rows in measured coordinates", () => {
  const old = bar("a");
  const next = bar(".b");
  const touching = choreograph(old, next, 3);
  expect(keysAt(touching, 0)).toEqual(["a"]);
  expect(keysAt(touching, touching.entrances[0]!.start)).toEqual(["a", "b"]);
  const overlap = choreograph(old, offset(next, -0.125, 0.875), 3);
  expect(overlap.entrances[0]!.start).toBeGreaterThan(overlap.exits[0]!.end);
  const below = choreograph(old, offset(next, -0.125, 1), 3);
  expect(keysAt(below, below.entrances[0]!.start)).toEqual(["a", "b"]);
});

test("holes in one wrapped placement stay available while all its pieces leave together", () => {
  const old = bar("aaa", "a.a", "..a");
  const next = bar("..", ".x");
  const plan = choreograph(old, next, 42);
  expect(keysAt(plan, plan.entrances[0]!.start)).toEqual(["a", "x"]);
  expect(keysAt(plan, plan.exits[0]!.end)).toEqual(["x"]);

  const covering = choreograph(bar("aab", "ccd", "..e"), bar("xxx", "xxx"), 4);
  const enter = covering.entrances[0]!;
  for (const exit of covering.exits) {
    if (exit.section.key === "e") expect(exit.end).toBeGreaterThan(enter.start);
    else expect(exit.end).toBeLessThan(enter.start);
  }
});

test("a chain of shared regions still has independent ends", () => {
  const next = bar("xxxyyy");
  for (const seed of [1, 12, 19]) {
    const plan = choreograph(bar("aabbcc"), next, seed);
    const [first, last] = [...plan.entrances].sort((a, b) => a.start - b.start);
    const missing = first!.section.key === "x" ? "c" : "a";
    for (const exit of plan.exits) {
      if (exit.section.key === missing) {
        expect(Math.max(first!.start, exit.start)).toBeLessThan(
          Math.min(first!.end, exit.end),
        );
      } else expect(exit.end).toBeLessThan(first!.start);
    }
    expect(last!.start).toBeGreaterThan(
      Math.max(...plan.exits.map((c) => c.end)),
    );
  }
});

test("a partial update keeps the live reading, but still moves an unselected displaced label", () => {
  const reading = (text: string, spaces: string) =>
    inCells(
      pictureOf([
        {
          runs: [
            body("reading", text),
            body("changed", "x"),
            body("gap", spaces),
            body("moved", "m"),
          ],
        },
      ]),
    );
  const before = reading("09", " "),
    after = reading("界", "  ");
  const update = choreograph(before, after, 97, new Set(["changed"]));
  expect(update.held.map((s) => s.glyphs.map((g) => g.text))).toEqual([["界"]]);
  for (const phase of [update.exits, update.entrances])
    expect(phase.map((c) => c.section.key).sort()).toEqual([
      "changed",
      "moved",
    ]);
  const full = choreograph(after, after, 97);
  expect(full.held).toHaveLength(0);
  expect(full.exits).toHaveLength(3);
});

// [LAW:behavior-not-structure] Compare distance travelled over equal time
// intervals on the actual curves, including the overlap of the two ramps.
function strides(plan: Choreography, cue: Cue) {
  const points = [0];
  for (const t of [0.25, 0.5, 0.75]) {
    const frame = sample(plan, cue.start + (cue.end - cue.start) * t);
    const moving = frame.solids.find(
      (s) => s.phase === "moving" && s.cue === cue,
    );
    if (moving?.phase !== "moving") throw new Error("missing moving section");
    expect(moving.linear).toBe(t);
    points.push(moving.progress);
  }
  points.push(1);
  return points.slice(1).map((p, i) => p - points[i]!);
}

test("departures accelerate and arrivals decelerate on independent clocks", () => {
  const plan = choreograph(bar("abc"), bar("def"), 35);
  for (const cue of [...plan.exits, ...plan.entrances]) {
    const steps = strides(plan, cue);
    if (cue.kind === "enter") steps.reverse();
    expect(steps.every((v, i) => v > 0 && (!i || v > steps[i - 1]!))).toBe(
      true,
    );
  }
  expect(Math.min(...plan.exits.map((c) => c.fromRate))).toBe(0.7);
  expect(Math.max(...plan.exits.map((c) => c.toRate))).toBe(1);
  expect(Math.max(...plan.entrances.map((c) => c.fromRate))).toBe(1);
  expect(Math.min(...plan.entrances.map((c) => c.toRate))).toBe(0.7);
});

test("a seed varies strike, group, gap, timing and individual choices while distance orders impacts", () => {
  const full = bar("abcdefg");
  const strikes = new Set<string>(),
    groups = new Set<string>(),
    gaps = new Set<number>();
  const choices = new Set<number>(),
    durations = new Set<number>();
  for (const seed of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) {
    const plan = choreograph(full, full, seed);
    const exit = plan.exits[0]!,
      enter = plan.entrances[0]!;
    strikes.add(exit.section.key);
    gaps.add(enter.start - exit.end);
    durations.add(plan.duration);
    expect(plan.duration).toBeGreaterThanOrEqual(2500);
    expect(plan.duration).toBeLessThanOrEqual(3000);
    expect(
      plan.duration - Math.max(...plan.entrances.map((c) => c.end)),
    ).toBeGreaterThanOrEqual(1000);
    const x = (c: Cue) => c.section.boxes[0]!.x;
    const sorted = [...plan.exits].sort(
      (a, b) => Math.abs(x(a) - x(exit)) - Math.abs(x(b) - x(exit)),
    );
    expect(sorted.map((c) => c.impact)).toEqual(
      sorted.map((c) => c.impact).sort((a, b) => a - b),
    );
    for (const cue of plan.entrances) {
      if (cue.section.key === "a") choices.add(cue.seed);
      const peer = plan.entrances.find(
        (p) =>
          Math.abs(x(p) - x(cue)) === 1 &&
          p.start === cue.start &&
          p.end === cue.end,
      );
      if (peer) {
        groups.add([peer.section.key, cue.section.key].sort().join(""));
        expect(peer.seed).not.toBe(cue.seed);
      }
    }
  }
  for (const variants of [strikes, groups, gaps, choices, durations])
    expect(variants.size).toBeGreaterThan(1);
});

test("replay, seeking and effect choice leave ownership unchanged", () => {
  const make = () => choreograph(bar("abc", "de"), bar("xxy", "yyz"), 24);
  const direct = sample(make(), 550);
  for (const fps of [30, 120]) {
    const plan = make();
    for (let frame = 0; (frame * 1000) / fps < 550; frame++)
      sample(plan, (frame * 1000) / fps);
    expect(sample(plan, 550)).toEqual(direct);
    sample(plan, plan.duration);
    expect(sample(plan, 550)).toEqual(direct);
  }
  const paint = (effect: (cue: Cue) => string) =>
    direct.solids.map((s) => [
      s.section.key,
      s.phase === "moving" ? effect(s.cue) : s.phase,
    ]);
  const a = paint((c) => (c.kind === "exit" ? "rupture" : "scramble"));
  const b = paint((c) => (c.kind === "exit" ? "backspace" : "gather"));
  expect(a).not.toEqual(b);
  expect(a.map(([key]) => key)).toEqual(b.map(([key]) => key));
});
