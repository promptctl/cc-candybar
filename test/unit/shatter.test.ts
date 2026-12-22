import { playback, status } from "../../site/ui/shatter/playback";
import { artwork, labels, letters, rowHeight } from "../../site/ui/shatter/fit";
import { couple, holds, overlaps, principalAngle, seated, step } from "../../site/ui/shatter/matter";
import { assemble, cut, inkProgress, readable, scramble, shatter, stage, waitForEffects } from "../../site/ui/shatter/sequence";

const tip = Array.from({ length: rowHeight }, (_, i) => Math.round(11 * Math.min(i + 1, rowHeight - i) / 15));
const service = (healthy: boolean, compact = false) => artwork(healthy, 1317, compact, 11, tip);

test("a nearly complete revolution aligns over the short arc in both directions", () => {
  for (const full of [-4, -1, 0, 1, 3]) {
    for (const delta of [-.03, .04])
      expect(principalAngle(full * 2 * Math.PI + delta)).toBeCloseTo(delta, 10);
  }
});

test.each([true, false])("adjoining arrows share one edge without claiming each other's material, compact %s", (compact) => {
  const art = service(false, compact);
  for (const [i, site] of art.sites.entries()) {
    expect(site.pieces.reduce((sum, p) => sum + p.mass * 32, 0))
      .toBe(site.rows.reduce((sum, row) => sum + row.w, 0));
    for (const other of art.sites.slice(i + 1)) expect(overlaps(site, other)).toBe(false);
    const next = art.sites[i + 1];
    if (next?.center.y !== site.center.y) continue;
    expect(site.rows.map((r) => r.x + r.w)).toEqual(next.rows.map((r) => r.x));
  }
  expect(art.sites[art.meter]!.rows[0]!.x).toBeLessThan(art.button.x);
});

test("the adjacent segment takes the shock as one piece before it breaks from its own center", () => {
  const run = stage(service(false));
  const layer = run.current!;
  run.play(shatter());
  expect(run.current).toBeUndefined();
  expect(readable(layer, layer.supports[layer.item.meter]!, run.time)).toBe(false);
  const [first, neighbor] = layer.supports;
  run.advanceTo(.21);
  expect(first!.chips.some((p) => p.state === "debris")).toBe(true);
  expect(neighbor!.angle).toBe(0);
  run.advanceTo(.32);
  expect(seated(neighbor!)).toBe(true);
  expect(layer.supports.at(-1)!.y).toBe(0);
  expect(layer.supports.at(-1)!.angle).toBe(0);
  const left = neighbor!.chips[0]!, right = neighbor!.chips.at(-1)!;
  expect(Math.abs(left.y - left.piece.cy)).toBeGreaterThan(1);
  expect(Math.hypot(left.x - right.x, left.y - right.y))
    .toBeCloseTo(Math.hypot(left.piece.cx - right.piece.cx, left.piece.cy - right.piece.cy));
  const unbroken = new Set(layer.supports.slice(1));
  while (run.time < 1.4 && unbroken.size) {
    run.advanceTo(run.time + step);
    for (const s of unbroken) {
      const shards = s.chips.filter((p) => p.state === "debris");
      if (!shards.length) continue;
      expect(holds(s)).toBe(true);
      expect(shards.every((p) => Math.abs(p.piece.cx - s.site.center.x) < 16)).toBe(true);
      unbroken.delete(s);
    }
  }
  expect(unbroken.size).toBe(0);
});

test("hot fragments bounce and lose energy, then leave the stage empty", () => {
  const run = stage(service(false, true));
  const source = run.current!;
  run.play(shatter());
  const first = source.supports[0]!.chips;
  let bounced = false;
  while (run.time < 1.3 && !bounced) {
    const before = first.map((p) => ({ vy: p.vy, heat: p.heat }));
    run.advanceTo(run.time + step);
    const i = first.findIndex((p, j) => p.y === p.piece.contactY && before[j]!.vy > 50 && p.vy < 0);
    if (i < 0) continue;
    expect(-first[i]!.vy).toBeLessThan(before[i]!.vy);
    expect(first[i]!.heat).toBeGreaterThan(0);
    expect(first[i]!.heat).toBeLessThan(before[i]!.heat);
    bounced = true;
  }
  expect(bounced).toBe(true);
  run.advanceTo(1.5);
  expect(source.supports.some(holds)).toBe(false);
  expect(run.idle).toBe(false);
  run.advanceTo(4);
  expect(run.layers).toHaveLength(0);
  expect(run.idle).toBe(true);
});

test("neighboring chips exchange momentum in a shared world", () => {
  const run = stage(service(false, true));
  const [a, b] = run.current!.supports.map((s) => s.chips[0]!);
  a!.x = b!.x = 0;
  a!.y = 2; b!.y = 3;
  a!.vx = 100; b!.vx = 0;
  couple([a!, b!]);
  expect(a!.ax).toBeLessThan(0);
  expect(b!.ax).toBeGreaterThan(0);
  expect(a!.ax * a!.piece.mass + b!.ax * b!.piece.mass).toBeCloseTo(0);
});

test("a label changes during a standalone entrance on partly seated material", () => {
  const item = service(true);
  const run = stage<typeof item>(null);
  run.play(assemble(item, { ink: scramble() }));
  const live = run.current!;
  const meter = live.supports[item.meter]!;
  const words = new Set<string>();
  const label = letters(item.sections[item.meter]!, 813);
  const edit = letters(labels(true, 3982, false, 11)[item.meter]!, 813);
  run.advanceTo(1);
  for (const age of [.49, .56, .64]) {
    run.advanceTo(meter.start! + age);
    expect(holds(meter)).toBe(true);
    expect(seated(meter)).toBe(false);
    expect(readable(live, meter, run.time)).toBe(false);
    const progress = inkProgress(live, meter, run.time)!;
    const word = label.at(progress).join("");
    expect(word).toContain("1,317");
    expect(edit.at(progress).join("")).toBe(word.replace("1,317", "3,982"));
    words.add(word);
  }
  expect(words.size).toBe(3);
  run.advanceTo(4);
  expect(run.idle).toBe(true);
  expect(readable(live, meter, run.time)).toBe(true);
  expect(edit.at(1).join("").trim()).toBe("3,982 tokens");
});

test("a different fit can arrive during the cascade, only in vacated space", () => {
  const run = stage(service(false));
  const outgoing = run.current!;
  const next = service(true);
  run.play(shatter(), assemble(next));
  const live = run.current!;
  expect(next.sites.length).not.toBe(outgoing.item.sites.length);
  const closed = new Set(live.supports);
  let interleaved = false;
  while (run.time < 1.5 && closed.size) {
    run.advanceTo(run.time + step);
    const solid = outgoing.supports.filter(holds);
    if (solid.length && live.supports.some(holds)) interleaved = true;
    for (const s of closed) {
      if (s.start === undefined) continue;
      expect(solid.some((old) => overlaps(s.site, old.site))).toBe(false);
      closed.delete(s);
    }
  }
  expect(interleaved).toBe(true);
  expect(closed.size).toBe(0);
  run.advanceTo(4);
  expect(run.layers).toEqual([live]);
  expect(run.idle).toBe(true);
});

test("interrupting assembly releases motion, cancels unsupplied material and preserves older debris", () => {
  const run = stage(service(false, true));
  run.play(shatter(), assemble(service(true, true), { ink: scramble() }));
  run.advanceTo(.8);
  const incoming = run.current!, existing = run.layers[0]!;
  const chips = incoming.supports.flatMap((s) => s.chips);
  const flying = chips.find((p) => p.state === "arriving")!;
  const saved = { ...flying };
  const unborn = chips.filter((p) => p.state === "waiting");
  expect(unborn.length).toBeGreaterThan(0);
  run.play(shatter());
  expect(flying).toEqual({ ...saved, state: "debris" });
  expect(unborn.every((p) => p.state === "gone")).toBe(true);
  expect(run.layers[0]).toBe(existing);
  run.advanceTo(5);
  expect(run.layers).toHaveLength(0);
  expect(run.idle).toBe(true);
});

test("one custom duration controls both the live glyph and the action", () => {
  const art = service(true, true);
  const run = stage<typeof art>(null);
  run.play(assemble(art, { ink: scramble(2) }));
  const layer = run.current!;
  const s = layer.supports[art.meter]!;
  run.advanceTo(1);
  run.advanceTo(s.start! + 1.1);
  expect(seated(s)).toBe(true);
  expect(inkProgress(layer, s, run.time)).toBeCloseTo(.55);
  expect(readable(layer, s, run.time)).toBe(false);
  run.advanceTo(s.start! + 2.1);
  expect(inkProgress(layer, s, run.time)).toBeUndefined();
  expect(readable(layer, s, run.time)).toBe(true);
});

test("dated controls replay without altering earlier ink, even after an interruption", () => {
  const item = service(true, true);
  const demo = playback({ example: "assemble", source: item, next: item, seed: 41,
    reading: 1500, gravity: 1600, wait: false }, true);
  demo.seek(.35);
  const old = demo.world.current!;
  const section = old.supports[0]!;
  const progress = inkProgress(old, section, demo.world.time);
  demo.issue({ kind: "depart", reading: 2010 });
  demo.issue({ kind: "lettering", value: false });
  demo.issue({ kind: "gravity", value: 1970 });
  expect(() => demo.issue({ kind: "depart", reading: 2110 })).toThrow("Shatter needs a current item");
  demo.issue({ kind: "introduce" });
  expect(demo.tokensAt(old, 3333)).toBe(2010);
  expect(inkProgress(old, section, .8)).toBe(progress);
  expect(demo.code().split("\n")).toEqual([
    "stage.play(assemble(next, { ink: scramble() }))", "stage.play(shatter())", "stage.play(assemble(next))",
  ]);
  const pose = () => demo.world.layers.flatMap((l) => l.supports.flatMap((s) =>
    s.chips.map((p) => [p.state, p.x, p.y, p.heat])));
  demo.seek(.92);
  const at = pose();
  demo.seek(.24);
  expect(demo.world.gravity).toBe(1600);
  expect(demo.lettering).toBe(true);
  expect(demo.code()).not.toContain("shatter");
  demo.seek(.92);
  expect(demo.lettering).toBe(false);
  expect(demo.world.gravity).toBe(1970);
  expect(pose()).toEqual(at);
  demo.seek(5);
  expect(status(demo.world)).toBe("Ready");
});

// [LAW:composability] A second caller has one plain badge, then two.
// Its complete scene uses only the author entry, without any service fit.
test("a notification can arrive, leave, finish cooling and yield to two badges", () => {
  function badge(x: number) {
    const box = { x, y: 0, w: 68, h: 22 };
    return cut(box, Array.from({ length: box.h }, (_, y) => ({ ...box, y, h: 1 })), 91);
  }
  const notice = { sites: [badge(0)] }, pair = { sites: [badge(-34), badge(34)] };
  const run = stage<typeof notice>(null);
  run.play(assemble(notice, { ink: scramble() }), shatter(), waitForEffects(), assemble(pair));
  run.advanceTo(.82);
  expect(run.current?.item).toBe(notice);
  run.advanceTo(1.6);
  expect(run.current).toBeUndefined();
  expect(run.layers.map((l) => l.item)).toEqual([notice]);
  run.advanceTo(6);
  expect(run.idle).toBe(true);
  expect(run.layers).toHaveLength(1);
  expect(run.current?.item).toBe(pair);
  expect(run.current!.supports.every(seated)).toBe(true);
});
