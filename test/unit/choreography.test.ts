import {
  EASES,
  scramble,
  typewriter,
  type GlyphTransition,
} from "@promptctl/rich-js";
import {
  choreograph,
  sample,
  type Choreography,
  type Cue,
} from "../../src/render/choreography";
import { inPixels, pictureOf, type Picture } from "../../src/render/picture";
import { partKey, type Part } from "../../src/render/part";
import { changes, placementsOf } from "../../src/render/sections";

// Each letter is one painted cell of its placement, dots are transparent.
const painted = (part: Part, text: string) => ({
  text,
  clickable: false,
  attrs: [],
  [partKey]: part,
});
const body = (key: string, text: string) =>
  painted({ kind: "body", key }, text);
const bar = (...lines: string[]) =>
  pictureOf(
    lines.map((line) => ({
      runs: Array.from(line, (key) => body(key, key === "." ? " " : key)),
    })),
  );

function offset(bar: Picture, dx: number, dy: number) {
  return inPixels(bar, ({ box }) => ({ ...box, x: box.x + dx, y: box.y + dy }));
}

const exits = (plan: Choreography) =>
  plan.cues.filter((c) => c.kind === "exit");
const entrances = (plan: Choreography) =>
  plan.cues.filter((c) => c.kind === "enter");
const keysAt = (plan: Choreography, ms: number) =>
  sample(plan, ms)
    .solids.map((s) => s.section.key)
    .sort();

test("a fitted prepend can enter separately from the following letter", () => {
  const next = pictureOf([{ runs: [body("label", "ൎകA")] }]);
  const [arrival] = entrances(choreograph(bar(), next, 42));
  expect(arrival!.section.glyphs.map((g) => [g.text, g.from, g.to])).toEqual([
    ["ൎ", 0, 1],
    ["ക", 1, 2],
    ["A", 2, 3],
  ]);
});

test("a replacement owns nothing during the gap, then settles while both impacts cool", () => {
  const plan = choreograph(bar("a"), bar("b"), 10);
  const out = exits(plan)[0]!,
    into = entrances(plan)[0]!;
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
    nextSolid: Infinity,
  });
});

test("empty start, exit only and a no-op have no phantom activity", () => {
  const empty = bar(),
    full = bar("aabbcc");
  const startup = choreograph(empty, full, 71);
  expect(exits(startup)).toHaveLength(0);
  expect(keysAt(startup, -1)).toEqual([]);
  expect(keysAt(startup, 0)).toHaveLength(1);
  expect(keysAt(startup, startup.duration)).toEqual(["a", "b", "c"]);
  const stop = choreograph(full, empty, 71);
  expect(entrances(stop)).toHaveLength(0);
  expect(keysAt(stop, 0)).toEqual(["a", "b", "c"]);
  expect(sample(stop, stop.duration)).toEqual({
    solids: [],
    aftermath: [],
    nextSolid: Infinity,
  });
  expect(choreograph(empty, empty, 71).duration).toBe(0);
  expect(choreograph(full, full, 71, new Set()).duration).toBe(0);
});

test("only positive-area overlaps block, even across fractional rows in measured coordinates", () => {
  const old = offset(bar("a"), 0, 0);
  const next = offset(bar(".b"), 0, 0);
  // @ts-expect-error Only measured pixels can replace measured pixels.
  void (() => choreograph(old, bar(".b"), 3));
  const touching = choreograph(old, next, 3);
  expect(keysAt(touching, 0)).toEqual(["a"]);
  expect(keysAt(touching, entrances(touching)[0]!.start)).toEqual(["a", "b"]);
  const overlap = choreograph(old, offset(next, -0.125, 0.875), 3);
  expect(entrances(overlap)[0]!.start).toBeGreaterThan(exits(overlap)[0]!.end);
  const below = choreograph(old, offset(next, -0.125, 1), 3);
  expect(keysAt(below, entrances(below)[0]!.start)).toEqual(["a", "b"]);
});

test("fractional xterm cells share an edge even when multiplying and adding round differently", () => {
  const grid = (line: string) =>
    inPixels(bar(line), ({ row: y, from: x, to }) => ({
      x: x * 8.1,
      y,
      w: (to - x) * 8.1,
      h: 1,
    }));
  const plan = choreograph(grid(".....a"), grid("......b"), 15);
  expect(keysAt(plan, entrances(plan)[0]!.start)).toEqual(["a", "b"]);
});

test("a fractional width far along the row keeps the same physical edges", () => {
  const grid = (label: string) =>
    inPixels(
      pictureOf([
        { runs: [body("padding", " ".repeat(100)), body("reading", label)] },
      ]),
      ({ row: y, from: x, to }) => ({ x: x * 8.1, y, w: (to - x) * 8.1, h: 1 }),
    );
  expect(choreograph(grid("09"), grid("界"), 5, new Set()).duration).toBe(0);
});

test("moving in either direction on a fractional grid preserves a label's size", () => {
  const at = (column: number) =>
    placementsOf(
      inPixels(bar(".".repeat(column) + "AA"), ({ row: y, from, to }) => ({
        x: from * 8.1,
        y,
        w: (to - from) * 8.1,
        h: 1,
      })),
    );
  for (const [from, to] of [[100, 1], [100, 0], [1, 100]] as const) {
    expect([...changes(at(from), at(to))]).toEqual([
      { kind: "retained", key: "A", moved: true, resized: false },
    ]);
  }
});

test("diagnostic paint without a placement still owns its cells in both directions", () => {
  const warning = pictureOf([
    { runs: [{ text: "Error", attrs: [], clickable: false }] },
  ]);
  const label = bar("abcde");
  for (const [from, to] of [
    [warning, label],
    [label, warning],
  ] as const) {
    const plan = choreograph(from, to, 4);
    expect(Math.min(...entrances(plan).map((c) => c.start))).toBeGreaterThan(
      Math.max(...exits(plan).map((c) => c.end)),
    );
    for (const [at, picture] of [
      [0, from],
      [plan.duration, to],
    ] as const)
      expect(
        new Set(sample(plan, at).solids.flatMap((s) => s.section.glyphs)),
      ).toEqual(new Set(picture.lines.flat()));
  }
});

test("a wide label splitting or forming keeps the cascade across its width", () => {
  const wide = bar("xxxxxx"),
    pieces = bar("abcdef");
  const split = choreograph(wide, pieces, 50);
  const collapse = choreograph(pieces, bar("xxxxx"), 50);
  const starts = entrances(split).map((c) => c.start);
  const impacts = exits(collapse)
    .filter((c) => c.section.key !== "f")
    .map((c) => c.impact);
  expect(Math.max(...starts) - Math.min(...starts)).toBeGreaterThan(250);
  expect(Math.max(...impacts) - Math.min(...impacts)).toBeGreaterThan(100);
});

test.each([
  ["abc........z", "xx", 0xfffffffe],
  ["abcde", "xxxx", 0xffffffff],
  ["a.b......c", "x........x", 0],
] as const)(
  "one impact crosses %s in spatial order and still interleaves",
  (old, next, seed) => {
    const plan = choreograph(bar(old), bar(next), seed);
    const fromOrigin = (cue: Cue) =>
      Math.abs(cue.section.boxes[0]!.x + 0.5 - plan.origin!.x);
    const ordered = exits(plan).sort((a, b) => fromOrigin(a) - fromOrigin(b));
    const impacts = ordered.map((c) => c.impact);
    expect(impacts).toEqual([...impacts].sort((a, b) => a - b));
    expect(impacts.at(-1)).toBeGreaterThan(impacts[0]!);
    const entry = entrances(plan)[0]!;
    expect(
      ordered.some(
        (c) => Math.max(c.start, entry.start) < Math.min(c.end, entry.end),
      ),
    ).toBe(true);
  },
);

test("a wide landing leaves a visible cascade when only one end is free", () => {
  const plan = choreograph(bar("abcdefghijk"), bar("xxxxxxxxxx"), 1);
  const frames = new Set(
    exits(plan).map((c) => Math.floor((c.impact * 60) / 1000)),
  );
  expect(frames.size).toBeGreaterThanOrEqual(5);
  const tail = exits(plan).find((c) => c.section.key === "k")!;
  expect(tail.end).toBeGreaterThan(entrances(plan)[0]!.start);
});

test("vacant slots receive the wave from the first actual strike", () => {
  const plan = choreograph(bar("...ab"), bar("xyz"), 0xffffffff);
  const start = (key: string) =>
    entrances(plan).find((c) => c.section.key === key)!.start;
  expect(start("z")).toBeLessThan(start("x"));
  expect(start("z")).toBeLessThan(Math.max(...exits(plan).map((c) => c.end)));
});

test("a changed divider never restarts the neighbouring body", () => {
  const row = (right?: string) =>
    pictureOf([
      {
        runs: [
          body("a", "A"),
          painted({ kind: "join", left: "a", right }, right ? "|" : ">"),
          ...(right ? [body(right, right)] : []),
        ],
      },
    ]);
  for (const [before, after] of [
    [row("b"), row("c")],
    [row("b"), row()],
    [row(), row("c")],
  ] as const) {
    const plan = choreograph(before, after, 31, new Set(["c"]));
    expect(plan.held.flatMap((s) => s.glyphs.map((g) => g.text))).toEqual([
      "A",
    ]);
    expect(Math.max(...exits(plan).map((c) => c.end))).toBeLessThan(
      Math.min(...entrances(plan).map((c) => c.start)),
    );
  }
});

test("holes in one wrapped placement stay available while all its pieces leave together", () => {
  const old = bar("aaa", "a.a", "..a");
  const next = bar("..", ".x");
  const plan = choreograph(old, next, 42);
  expect(keysAt(plan, entrances(plan)[0]!.start)).toEqual(["a", "x"]);
  expect(keysAt(plan, exits(plan)[0]!.end)).toEqual(["x"]);

  const covering = choreograph(bar("aab", "ccd", "..e"), bar("xxx", "xxx"), 4);
  const enter = entrances(covering)[0]!;
  for (const exit of exits(covering)) {
    if (exit.section.key === "e") expect(exit.end).toBeGreaterThan(enter.start);
    else expect(exit.end).toBeLessThan(enter.start);
  }
});

test("a chain of shared regions still has independent ends", () => {
  const next = bar("xxxyyy");
  for (const seed of [1, 12, 19]) {
    const plan = choreograph(bar("aabbcc"), next, seed);
    const [first, last] = [...entrances(plan)].sort(
      (a, b) => a.start - b.start,
    );
    const missing = first!.section.key === "x" ? "c" : "a";
    for (const exit of exits(plan)) {
      if (exit.section.key === missing) {
        expect(Math.max(first!.start, exit.start)).toBeLessThan(
          Math.min(first!.end, exit.end),
        );
      } else expect(exit.end).toBeLessThan(first!.start);
    }
    expect(last!.start).toBeGreaterThan(
      Math.max(...exits(plan).map((c) => c.end)),
    );
  }
});

test("a partial update keeps the live reading, but still moves an unselected displaced label", () => {
  const reading = (text: string, spaces: string) =>
    pictureOf([
      {
        runs: [
          body("reading", text),
          body("changed", "x"),
          body("gap", spaces),
          body("moved", "m"),
        ],
      },
    ]);
  const before = reading("09", " "),
    after = reading("界", "  ");
  const update = choreograph(before, after, 97, new Set(["changed"]));
  expect(update.held.map((s) => s.glyphs.map((g) => g.text))).toEqual([["界"]]);
  for (const phase of [exits(update), entrances(update)])
    expect(phase.map((c) => c.section.key).sort()).toEqual([
      "changed",
      "moved",
    ]);
  const full = choreograph(after, after, 97);
  expect(full.held).toHaveLength(0);
  expect(exits(full)).toHaveLength(3);
});

// [LAW:behavior-not-structure] Compare distance travelled over equal time
// intervals on the actual curves, including the overlap of the two ramps.
function strides(plan: Choreography, cue: Cue) {
  const points = [0];
  for (const t of [0.25, 0.5, 0.75]) {
    const frame = sample(plan, cue.start + (cue.end - cue.start) * t);
    const moving = frame.solids.find(
      (s) =>
        s.phase === "moving" &&
        s.cue.kind === cue.kind &&
        s.section.key === cue.section.key,
    );
    if (moving?.phase !== "moving") throw new Error("missing moving section");
    points.push(moving.progress);
  }
  points.push(1);
  return points.slice(1).map((p, i) => p - points[i]!);
}

test("departures accelerate and arrivals decelerate on independent clocks", () => {
  const plan = choreograph(bar("abc"), bar("def"), 35);
  for (const cue of plan.cues) {
    const steps = strides(plan, cue);
    if (cue.kind === "enter") steps.reverse();
    expect(steps.every((v, i) => v > 0 && (!i || v > steps[i - 1]!))).toBe(
      true,
    );
  }
});

test("the total duration is independent of which groups need a gap", () => {
  const simple = choreograph(bar("a"), bar("b"), 37);
  const wrapped = choreograph(bar("abcdefg"), bar("xx...xx"), 37);
  expect(wrapped.duration).toBe(simple.duration);
  const entry = entrances(wrapped)[0]!;
  const blockers = exits(wrapped).filter((c) =>
    "abfg".includes(c.section.key!),
  );
  expect(
    entry.start - Math.max(...blockers.map((c) => c.end)),
  ).toBeGreaterThanOrEqual(20);
  expect(
    Math.max(...exits(wrapped).map((c) => c.end)) - entry.start,
  ).toBeGreaterThanOrEqual(16);
  expect(wrapped.duration - entry.end).toBeGreaterThanOrEqual(1000);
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
    const exit = exits(plan).sort((a, b) => a.impact - b.impact)[0]!,
      enter = entrances(plan).sort((a, b) => a.start - b.start)[0]!;
    strikes.add(exit.section.key!);
    gaps.add(enter.start - exit.end);
    durations.add(plan.duration);
    expect(plan.duration).toBeGreaterThanOrEqual(2500);
    expect(plan.duration).toBeLessThanOrEqual(3000);
    expect(
      plan.duration - Math.max(...entrances(plan).map((c) => c.end)),
    ).toBeGreaterThanOrEqual(1000);
    const x = (c: Cue) => c.section.boxes[0]!.x;
    const sorted = [...exits(plan)].sort(
      (a, b) => Math.abs(x(a) - x(exit)) - Math.abs(x(b) - x(exit)),
    );
    expect(sorted.map((c) => c.impact)).toEqual(
      sorted.map((c) => c.impact).sort((a, b) => a - b),
    );
    for (const cue of entrances(plan)) {
      if (cue.section.key === "a") choices.add(cue.seed);
      const peer = entrances(plan).find(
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

test("replay and seeking leave ownership and progress unchanged", () => {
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
});

test("the same handoff can drive a real typewriter or scramble", () => {
  const plan = choreograph(bar("aaaa"), bar("bbbb"), 71);
  const incoming = entrances(plan)[0]!;
  const timing = { seconds: 1, ease: EASES.linear };
  function draw(transition: GlyphTransition, ms: number) {
    return sample(plan, ms).solids.map((s) => {
      const cells = s.section.glyphs.map(
        ({ text: glyph, row, from: col }, index) => ({
          index,
          glyph,
          row,
          col,
          seed: index,
          anchor: undefined,
          boxFrame: undefined,
        }),
      );
      const frame = transition
        .effect({ cells, asciiOnly: false })
        .at(s.phase === "moving" ? s.progress : 1);
      return { key: s.section.key, text: cells.map(frame).join("") };
    });
  }
  const typed = typewriter(timing),
    scrambled = scramble(timing, incoming.seed);
  for (const effect of [typed, scrambled]) {
    expect(draw(effect, incoming.start - 1)).toEqual([]);
    expect(draw(effect, incoming.end)).toEqual([{ key: "b", text: "bbbb" }]);
  }
  expect(draw(typed, incoming.start)).toEqual([{ key: "b", text: "    " }]);
  expect(draw(scrambled, incoming.start)).toEqual([
    { key: "b", text: expect.stringMatching(/^\S{4}$/u) },
  ]);
});
