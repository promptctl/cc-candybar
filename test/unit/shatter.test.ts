import { playback, status } from "../../site/ui/shatter/playback";
import { artwork, labels, letters, rowHeight } from "../../site/ui/shatter/fit";
import { attached, couple, holds, overlaps, principalAngle, seated, step } from "../../site/ui/shatter/matter";
import { assemble, cut, inkFrame, readable, scramble, shatter, stage, waitForEffects, waitForLastBreak } from "../../site/ui/shatter/sequence";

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
  // Catch the transmitted kick before the next press overcomes it.
  while (neighbor!.y > -1 && !neighbor!.rupture && run.time < .5)
    run.advanceTo(run.time + step);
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

test("changing one scramble control leaves the other clocks alone", () => {
  const item = service(true);
  const badge = { sites: [item.sites[item.meter]!] };
  const run = stage<typeof badge>(null);
  run.play(assemble(badge, { ink: scramble(1) }));
  const layer = run.current!, support = layer.supports[0]!;
  run.advanceTo(1);
  const landing = support.arrival!.seatedAt!;
  function sample(after: number, ink = layer.ink) {
    return inkFrame({ ...layer, ink }, support, landing + after)!;
  }
  const normal = sample(.5);
  const slower = sample(.5, scramble(1, { rate: 15 }));
  expect(slower.draw).toBeLessThan(normal.draw);
  expect(slower.resolved).toBe(normal.resolved);
  const steady = sample(.5, scramble(1, { speedEase: 0 }));
  expect(steady.draw).toBeGreaterThan(normal.draw);
  expect(steady.resolved).toBe(normal.resolved);
  const linear = sample(.5, scramble(1, { letterEase: 0 }));
  expect(linear.draw).toBe(normal.draw);
  expect(linear.resolved).toBeCloseTo(.5);
  expect(normal.resolved).toBeGreaterThan(.75);

  const early = sample(.25).draw - sample(0).draw;
  const late = sample(.99).draw - sample(.74).draw;
  expect(early).toBeGreaterThan(3 * late);
  expect(late).toBeGreaterThan(0);
  const label = letters(item.sections[item.meter]!, 813);
  expect(label.at(normal).join("").trim()).toMatch(/^1,317 tok/);
  expect(label.at(linear).join("")).not.toEqual(label.at(normal).join(""));
});

test("the scramble keeps wide glyphs across both cells and leaves spaces clear", () => {
  const label = letters(labels(true, 1317, false, 11)[0]!, 813);
  const frame = { draw: 21, resolved: 0 };
  expect(label.at(frame).join("")).toMatch(/^ \S{2} \S{6} $/);
  expect(label.at().join("")).toBe(" 🍫 Juiced ");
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
    run.advanceTo(meter.arrival!.start + age);
    expect(holds(meter)).toBe(true);
    expect(seated(meter)).toBe(false);
    expect(readable(live, meter, run.time)).toBe(false);
    const frame = inkFrame(live, meter, run.time)!;
    expect(frame.resolved).toBe(0);
    expect(label.at(frame)).toEqual(edit.at(frame));
    words.add(label.at(frame).join(""));
  }
  expect(words.size).toBe(3);
  run.advanceTo(meter.arrival!.start + 1.2);
  const frame = inkFrame(live, meter, run.time)!;
  const word = label.at(frame).join("");
  expect(word).toContain("1,317");
  expect(edit.at(frame).join("")).toBe(word.replace("1,317", "3,982"));
  run.advanceTo(4);
  expect(run.idle).toBe(true);
  expect(readable(live, meter, run.time)).toBe(true);
  expect(edit.at().join("").trim()).toBe("3,982 tokens");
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
      if (!s.arrival) continue;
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

test.each([.5, 2])("full-speed scramble lasts until the last chip lands at %s× assembly", (speed) => {
  const art = service(true, true);
  const badge = { sites: [art.sites[art.meter]!] };
  const run = stage<typeof badge>(null);
  run.play(assemble(badge, { speed, ink: scramble(.2, { rate: 30 }) }));
  const layer = run.current!, s = layer.supports[0]!;
  while (!seated(s) && run.time < 3) run.advanceTo(run.time + step);
  expect(seated(s)).toBe(true);
  const landed = run.time;
  expect(inkFrame(layer, s, landed)).toEqual({ draw: Math.floor(30 * landed), resolved: 0 });
  run.advanceTo(landed + .1);
  expect(inkFrame(layer, s, run.time)!.resolved).toBeGreaterThan(.5);
  expect(readable(layer, s, run.time)).toBe(false);
  run.advanceTo(landed + .21);
  expect(inkFrame(layer, s, run.time)).toBeUndefined();
  expect(readable(layer, s, run.time)).toBe(true);
});

test("a rewind uses the latest scramble settings throughout the loop", () => {
  const item = service(true, true);
  const demo = playback({ source: item, next: item, seed: 41, gravity: 1600, handoff: "last" });
  function frame() {
    const world = demo.seek(2);
    const layer = world.current!;
    return inkFrame(layer, layer.supports[0]!, world.time);
  }
  expect(frame()).toBeUndefined();
  demo.tuneInk(scramble(2, { rate: 10, letterEase: 0 }));
  const tuned = frame();
  expect(tuned).toBeDefined();
  expect(demo.code()).toContain("rate: 10");
  demo.seek(0);
  expect(frame()).toEqual(tuned);
  demo.tuneInk(undefined);
  demo.seek(0);
  expect(frame()).toBeUndefined();
  expect(demo.code()).not.toContain("scramble");
  expect(status(demo.seek(5))).toBe("Ready");
});

test.each([false, true])("the fitted switch breaks and rebuilds locally in both directions, returning %s", (returning) => {
  const source = service(returning), next = service(!returning);
  const player = playback({ source, next, seed: 813, gravity: 1600, handoff: "first", ink: scramble() });
  const old = player.world.layers[0]!, incoming = player.world.current!;
  // At the reference strike, the two differently fitted bars start in
  // different places. A left-to-right sweep would break the renderer first.
  const opening = returning ? "context" : "tokens";
  const index = (item: typeof source) => item.sections.findIndex((s) => s.key === opening);
  player.seek(.27);
  expect(old.supports[index(source)]!.rupture).toBeDefined();
  expect(old.supports[0]!.rupture).toBeUndefined();
  const world = player.seek(.5);
  expect(status(world)).toBe("Handoff");
  expect(holds(old.supports[0]!)).toBe(true);
  expect(incoming.supports[index(next)]!.chips.some((p) => p.state === "arriving")).toBe(true);
  expect(incoming.supports[0]!.arrival).toBeUndefined();
  for (const s of incoming.supports.filter((s) => s.arrival))
    expect(old.supports.some((other) => holds(other) && overlaps(other.site, s.site))).toBe(false);

  player.seek(1.4);
  const early = inkFrame(incoming, incoming.supports[index(next)]!, world.time)!;
  const late = inkFrame(incoming, incoming.supports[0]!, world.time)!;
  expect(early.resolved).toBeGreaterThan(0);
  expect(late.resolved).toBe(0);
  expect(late.draw).toBeGreaterThan(0);
  player.seek(4);
  expect(world.idle).toBe(true);
  expect(world.layers).toEqual([incoming]);
});

test("a queued exit captures what is live at retirement, including the final edit", () => {
  const badge = { sites: [service(false).sites[0]!], reading: 1204 };
  let reading = badge.reading;
  const run = stage<typeof badge>(null, 87, (item) => ({ ...item, reading }));
  run.play(assemble(badge, { ink: scramble(1.2) }), shatter());
  run.advanceTo(.83);
  const live = run.current!;
  expect(live.retired).toBeUndefined();
  reading = 2944;
  run.advanceTo(live.supports[0]!.arrival!.seatedAt! + 1.21);
  reading = 3379;
  expect(run.current).toBeUndefined();
  expect(live.retired!.impression.reading).toBe(2944);
});

test("a partly occupied mount only gives launch work to chips it carries", () => {
  const item = { sites: [service(false).sites[0]!] };
  const run = stage<typeof item>(null);
  run.play(assemble(item));
  run.advanceTo(.39);
  const mount = run.current!.supports[0]!;
  const load = attached(mount);
  expect(load.count).toBeGreaterThan(0);
  expect(load.count).toBeLessThan(mount.chips.length);
  expect(load.mass).toBeGreaterThan(mount.carrier.mass);
  run.play(shatter());
  while (!mount.rupture && run.time < 1.4) run.advanceTo(run.time + step);
  expect(mount.rupture!.workPerChip * load.count).toBeCloseTo(.5 * load.payload * (mount.y * 115) ** 2);
  run.advanceTo(1.8);
  expect(attached(mount).mass).toBe(mount.carrier.mass);
});

test("the last break cues the first arrival across independently adjustable sweep speeds", () => {
  function timing(speed: number) {
    const run = stage(service(false));
    const source = run.current!;
    run.play(shatter({ speed }), waitForLastBreak(), assemble(service(true), { ink: scramble() }));
    while (!run.current && run.time < 5) run.advanceTo(run.time + step);
    const live = run.current!;
    const first = live.supports[0]!;
    const beats = source.supports.map((s) => s.rupture!.time);
    const last = new Map<number, number>();
    for (const s of source.supports) {
      const row = s.site.center.y;
      expect(s.rupture!.time).toBeGreaterThan(last.get(row) ?? 0);
      last.set(row, s.rupture!.time);
    }
    expect(beats[0]).toBe(Math.min(...beats));
    expect(beats.at(-1)).toBe(Math.max(...beats));
    expect(first.arrival!.start).toBe(Math.max(...beats));
    expect(holds(source.supports.at(-1)!)).toBe(true);
    expect(live.supports.at(-1)!.arrival).toBeUndefined();
    run.advanceTo(run.time + .04);
    expect(first.chips.some((p) => p.state === "arriving")).toBe(true);
    expect(run.layers).toHaveLength(2);
    return first.arrival!.start;
  }
  const slow = timing(.5);
  const fast = timing(2);
  expect(slow).toBeGreaterThan(2 * fast);
});

test.each([false, true])("the two staggers scale only their own start gaps, returning %s", (returning) => {
  const source = service(returning), next = service(!returning);
  function starts(shatterStagger: number, assembleStagger: number, speed = 1) {
    const player = playback({ source, next, seed: 813, gravity: 1600, handoff: "first",
      shatterStagger, assembleStagger, shatterSpeed: speed, assembleSpeed: speed });
    return {
      exit: player.world.layers[0]!.supports.map((s) => s.press!.at),
      enter: player.world.current!.supports.map((s) => s.opening!),
    };
  }
  const normal = starts(1, 1);
  expect(starts(1, 1, .5)).toEqual(normal);
  const first = Math.min(...normal.enter);
  expect(Math.max(...normal.enter)).toBeGreaterThan(first);
  expect(starts(0, 0)).toEqual({ exit: normal.exit.map(() => 0), enter: normal.enter.map(() => first) });
  const spread = starts(2, .5);
  expect(spread.exit).toEqual(normal.exit.map((time) => time * 2));
  spread.enter.forEach((time, index) => expect(time - first).toBeCloseTo((normal.enter[index]! - first) / 2));
});

test("a zero assembly stagger still waits for each occupied footprint", () => {
  const player = playback({ source: service(false), next: service(true), seed: 813, gravity: 1600,
    handoff: "first", shatterStagger: 4, assembleStagger: 0 });
  const world = player.seek(.8);
  const old = world.layers[0]!, incoming = world.current!;
  expect(status(world)).toBe("Handoff");
  for (const s of incoming.supports) {
    const blocked = old.supports.some((other) => holds(other) && overlaps(s.site, other.site));
    expect(!!s.arrival).toBe(!blocked);
  }
});

test("assembly speed changes the gathering time without moving the assembly starts or exits", () => {
  function arrival(assembleSpeed: number) {
    const source = { ...service(false, true), reading: 1550 };
    const next = { ...service(true, true), reading: 1902 };
    const player = playback({ source, next, seed: 813,
      gravity: 1600, handoff: "last", shatterSpeed: .75, assembleSpeed, energy: 1.15, ink: scramble(1.5) });
    const leaving = player.world.layers[0]!;
    player.seek(7);
    expect(player.idle).toBe(true);
    const layer = player.world.current!;
    expect(layer.ink?.seconds).toBe(1.5);
    expect(player.code()).toContain('handoff: "last", shatterSpeed: 0.75, energy: 1.15');
    const breakAt = leaving.supports.map((s) => s.rupture!.time);
    const starts = layer.supports.map((s) => s.arrival!.start);
    const landed = Math.max(...layer.supports.map((s) => s.arrival!.seatedAt!));
    return { breakAt, starts, landed };
  }
  const slow = arrival(.5), fast = arrival(1.5);
  expect(slow.breakAt).toEqual(fast.breakAt);
  expect(slow.starts).toEqual(fast.starts);
  expect(slow.landed).toBeGreaterThan(fast.landed);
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
  run.advanceTo(2);
  expect(run.current).toBeUndefined();
  expect(run.layers.map((l) => l.item)).toEqual([notice]);
  run.advanceTo(6);
  expect(run.idle).toBe(true);
  expect(run.layers).toHaveLength(1);
  expect(run.current?.item).toBe(pair);
  expect(run.current!.supports.every(seated)).toBe(true);
});
