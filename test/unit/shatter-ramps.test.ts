import { artwork, labels, rowHeight } from "../../site/ui/shatter/fit";
import { playback } from "../../site/ui/shatter/playback";
import { step } from "../../src/render/shatter/matter";
import { rampAt } from "../../site/ui/shatter/ramps";
import { inkFrame, readable, scramble } from "../../site/ui/shatter/sequence";

const tip = Array.from({ length: rowHeight }, (_, i) => Math.round(11 * Math.min(i + 1, rowHeight - i) / 15));
const service = (healthy: boolean) => artwork(healthy, 1317, false, 11, tip);
const demo = { source: service(false), next: service(true), seed: 813, gravity: 1600 } as const;
const linear = (to: number) => ({ to, curve: { kind: "cubic", x1: 0, y1: 0, x2: 1, y2: 1 } } as const);
const overshoot = { kind: "cubic", x1: .175, y1: .885, x2: .32, y2: 1.275 } as const;

test.each([false, true])("segment counts survive both service states, compact %s", (compact) => {
  for (const count of [12, 18, 24, 36, 48]) {
    for (const healthy of [false, true]) {
      const sections = labels(healthy, 1317, compact, 11, count);
      expect(sections).toHaveLength(count);
      expect(new Set(sections.map((section) => section.key)).size).toBe(count);
    }
  }
});

test.each([false, true])("48 segments assemble independently and keep the token meter live, returning %s", (returning) => {
  const dense = (healthy: boolean) => artwork(healthy, 1317, false, 11, tip, demo.seed, 48);
  const next = dense(!returning);
  const player = playback({ ...demo, source: dense(returning), next, effects: { scramble: { overlay: true } } });
  const world = player.seek(20);
  const layer = world.current!;
  expect(world.idle).toBe(true);
  expect(layer.supports).toHaveLength(48);
  const starts = new Set(layer.supports.map((s) => s.arrival!.start));
  expect(starts.size).toBe(48);
  expect(readable(layer, layer.supports[next.meter]!, world.time)).toBe(true);
  const updated = labels(!returning, 4096, false, 11, 48);
  expect(updated.map((section) => section.boxes[0])).toEqual(next.bounds);
  expect(updated[next.meter]!.glyphs.map((g) => g.text).join("")).toContain("4,096");
});

test("rising and falling values can anticipate the start and overshoot the target", () => {
  const anticipate = { kind: "cubic", x1: 1, y1: -.4, x2: .35, y2: .95 } as const;
  const spring = { kind: "spring", mass: 1, stiffness: 100, damping: 10 } as const;
  expect(rampAt(1, { curve: anticipate, to: 2 }, .25)).toBeLessThan(1);
  expect(rampAt(2, { curve: anticipate, to: 1 }, .25)).toBeGreaterThan(2);
  for (const curve of [overshoot, spring]) {
    expect(rampAt(1, { curve, to: 2 }, .5)).toBeGreaterThan(2);
    expect(rampAt(2, { curve, to: 1 }, .5)).toBeLessThan(1);
    expect(rampAt(1, { curve, to: 2 }, 1)).toBe(2);
  }
});

test("the seeded break throws intermediate segments past the final travel distance", () => {
  function throwsBySegment() {
    const player = playback({ ...demo, effects: { shatter: { travel: 1 } }, ramps: { travel: { curve: overshoot, to: 2 } } });
    return player.world.layers[0]!.supports.map(({ press }) => ({ at: press!.at, travel: press!.blast.travel }));
  }
  const launches = throwsBySegment();
  expect(throwsBySegment()).toEqual(launches);
  const distances = launches.sort((a, b) => a.at - b.at).map(({ travel }) => travel);
  expect(distances[0]).toBe(1);
  expect(Math.max(...distances)).toBeGreaterThan(2);
  expect(distances.at(-1)).toBe(2);
});

test("fast pickups finish sooner, including segments that overshoot the speed target", () => {
  const player = playback({ ...demo, exit: { startRate: 5 }, entry: { segmentSpeed: 3, order: "rows" },
    ramps: { assembleMotion: { curve: overshoot, to: 12 } } });
  const world = player.seek(4);
  const supports = world.current!.supports;
  expect(world.idle).toBe(true);
  expect(supports.every((s) => s.chips.every((p) => p.state === "bonded"))).toBe(true);
  const first = supports[0]!, last = supports.at(-1)!;
  expect(first.pickupSpeed).toBe(3);
  expect(last.pickupSpeed).toBe(12);
  expect(supports.some((s) => s.pickupSpeed > 12)).toBe(true);
  expect(last.arrival!.seatedAt! - last.arrival!.start)
    .toBeLessThan(first.arrival!.seatedAt! - first.arrival!.start);
});

test("readouts wait for real pickups and keep the sampled speed through an overshoot", () => {
  const player = playback({ ...demo, entry: { order: "zigzag", oneAtATime: true }, effects: { scramble: { overlay: true } },
    ramps: { assembleMotion: { curve: overshoot, to: 3 }, assembleStagger: linear(2),
      scrambleSpeed: linear(90), hold: linear(.4), duration: linear(1.5), energy: linear(2) } });
  const supports = player.seek(12).current!.supports;
  const pickups = [...supports].sort((a, b) => a.arrival!.start - b.arrival!.start);
  expect(player.readouts()).toMatchObject({ energy: 2, assembleMotion: 3, assembleStagger: 2,
    scrambleSpeed: 90, hold: .4, duration: 1.5 });
  const i = pickups.findIndex((s) => s.pickupSpeed > 3);
  expect(i).toBeGreaterThan(0);
  const started = pickups[i]!.arrival!.start;
  expect(started).toBeGreaterThan(pickups[i]!.opening!);
  player.seek(started - step);
  expect(player.readouts().assembleMotion).toBe(pickups[i - 1]!.pickupSpeed);
  player.seek(started);
  expect(player.readouts().assembleMotion).toBe(pickups[i]!.pickupSpeed);
  expect(player.readouts().assembleStagger).toBe(Math.round(2 * i / (pickups.length - 1)));
  expect(player.readouts().scrambleSpeed).toBeCloseTo(60 + 30 * i / (pickups.length - 1));
  expect(player.readouts().hold).toBeCloseTo(.4 * i / (pickups.length - 1));
});

test("crossing zero cannot stall the break, erase a whole segment or leave its label settling forever", () => {
  const past = (to: number) => ({ to, curve: { ...overshoot, y1: 2, y2: 2 } });
  const player = playback({ ...demo, exit: { startRate: 2, stagger: 2 },
    effects: { shatter: { pieces: 16, energy: 2 }, scramble: { overlay: true, seconds: 2 } },
    ramps: { shatter: past(.25), pieces: past(1), duration: past(.2), energy: past(.2),
      shatterStagger: past(0), assembleMotion: past(2) } });
  const breaks = player.world.layers[0]!.supports;
  expect(breaks.some((s) => s.press!.blast.energy < 0)).toBe(true);
  expect(breaks.every((s) => s.chips.length >= 1 && s.chips.length <= 16)).toBe(true);
  expect(player.world.current!.supports.some((s) => s.pickupSpeed > 2)).toBe(true);
  expect(player.seek(40).idle).toBe(true);
});

test.each([false, true])("segment settings follow the seeded strike even at zero stagger, returning %s", (returning) => {
  const pass = returning ? { ...demo, source: demo.next, next: demo.source } : demo;
  const normal = playback(pass).world;
  function progress(times: number[]) {
    const sorted = [...times].sort((a, b) => a - b);
    expect(new Set(times).size).toBe(times.length);
    return times.map((time) => sorted.indexOf(time) / (times.length - 1));
  }
  const strikes = progress(normal.layers[0]!.supports.map((s) => s.press!.at));
  const pickups = progress(normal.current!.supports.map((s) => s.opening!));
  const ramps = { pieces: linear(8), shatterMotion: linear(2), energy: linear(3),
    travel: linear(.5), assembleMotion: linear(.5) };
  const player = playback({ ...pass, exit: { stagger: 0 }, entry: { stagger: 0 }, ramps });
  for (const [name, ramp] of Object.entries(ramps))
    expect(player.code()).toContain(name + ": {to: " + ramp.to + ", curve:");
  const outgoing = player.world.layers[0]!.supports, incoming = player.world.current!.supports;
  expect(progress(outgoing.map((s) => s.press!.at))).toEqual(strikes);
  expect(progress(incoming.map((s) => s.opening!))).toEqual(pickups);
  for (const [i, support] of outgoing.entries()) {
    const p = strikes[i]!;
    const auto = pass.source.sites[i]!.pieces.length;
    expect(support.chips).toHaveLength(Math.round(auto + (8 - auto) * p));
    expect(support.press!.blast.speed).toBeCloseTo(1 + p);
    expect(support.press!.blast.energy).toBeCloseTo(1 + 2 * p);
    expect(support.press!.blast.travel).toBeCloseTo(1 - p / 2);
  }
  for (const [i, support] of incoming.entries()) {
    const p = pickups[i]!;
    expect(support.pickupSpeed).toBeCloseTo(1 - p / 2);
    expect(support.site).toBe(pass.next.sites[i]);
  }
});

test("a piece count ramp can end at the fitted segment's automatic cut", () => {
  const player = playback({ ...demo, effects: { shatter: { pieces: 4 } }, ramps: { pieces: linear(0) } });
  const outgoing = player.world.layers[0]!.supports;
  const starts = outgoing.map((s) => s.press!.at);
  const last = starts.indexOf(Math.max(...starts));
  expect(outgoing[starts.indexOf(0)]!.chips).toHaveLength(4);
  expect(outgoing[last]!.site).toBe(demo.source.sites[last]);
});

test("a shatter segment can finish cooling before the next starts or overlap it at the same start rate", () => {
  function burst(segmentSpeed: number) {
    const player = playback({ ...demo, exit: { order: "rows", startRate: .125, segmentSpeed } });
    const supports = player.world.layers[0]!.supports;
    const starts = supports.map((s) => s.press!.at);
    player.seek(starts[1]!);
    expect(player.code()).toContain("segmentSpeed: " + segmentSpeed);
    return { starts, flying: supports[0]!.chips.some((chip) => chip.state === "debris") };
  }
  const slow = burst(.5), fast = burst(4);
  expect(slow.starts).toEqual(fast.starts);
  expect(slow.flying).toBe(true);
  expect(fast.flying).toBe(false);
});

test("50% waits for the fifth of nine actual breaks under a curved start rate", () => {
  const player = playback({ ...demo, source: demo.next, next: demo.source,
    exit: { order: "rows" }, entry: { order: "rows", afterPercent: 50 },
    ramps: { shatter: { curve: overshoot, to: 3 } } });
  const outgoing = player.world.layers[0]!.supports;
  expect(outgoing).toHaveLength(9);
  const first = player.seek(2).current!.supports[0]!.arrival!.start;
  expect(first).toBe(outgoing[4]!.rupture!.time);
  expect(player.assembly).toEqual({ count: 5, first, wait: 0 });
  const before = player.seek(first - step);
  expect(before.current!.supports.every((s) => !s.arrival)).toBe(true);
  expect(before.layers[0]!.supports.filter((s) => s.rupture)).toHaveLength(4);
});

test("a 1× to 9× start rate accelerates both effects independently of their segment speeds", () => {
  const player = playback({ ...demo, exit: { order: "rows", stagger: 0, startRate: 1 },
    entry: { order: "rows", stagger: 0, startRate: 1, afterPercent: 100, oneAtATime: false },
    ramps: { shatter: linear(9), assemble: linear(9), assembleMotion: linear(.5) } });
  function check(starts: number[]) {
    const gaps = starts.slice(1).map((start, i) => start - starts[i]!);
    expect(Math.min(...gaps)).toBeGreaterThan(0);
    expect(gaps[0]! / gaps.at(-1)!).toBeCloseTo(9);
  }
  const outgoing = player.world.layers[0]!.supports;
  check(outgoing.map((s) => s.press!.at));
  expect(outgoing.every((s) => s.press!.blast.speed === 1)).toBe(true);
  expect(player.readouts()).toMatchObject({ shatter: 1, shatterMotion: 1 });
  const incoming = player.seek(10).current!.supports;
  check(outgoing.map((s) => s.rupture!.time));
  check(incoming.map((s) => s.opening!));
  check(incoming.map((s) => s.arrival!.start));
  expect(incoming[0]!.pickupSpeed).toBe(1);
  expect(incoming.at(-1)!.pickupSpeed).toBe(.5);
  expect(player.readouts()).toMatchObject({ shatter: 9, shatterMotion: 1, assemble: 9, assembleMotion: .5 });
  // The second start opens interval two of N−1 while its pieces use
  // the motion value for segment two of N.
  player.seek(incoming[1]!.arrival!.start);
  expect(player.readouts().assemble).toBeCloseTo(1 + 8 / (incoming.length - 2));
  expect(player.readouts().assembleMotion).toBeCloseTo(1 - .5 / (incoming.length - 1));
});

test("a fast assembly after the last break keeps every interval in both directions", () => {
  for (const returning of [false, true]) {
    const source = service(returning), next = service(!returning);
    const player = playback({ ...demo, source, next, exit: { order: "rows", startRate: .5 },
      entry: { order: "rows", afterPercent: 100 }, ramps: { assemble: linear(9) } });
    const starts = player.seek(8).current!.supports.map((s) => s.arrival!.start);
    let elapsed = 0;
    for (let i = 0; i < starts.length - 1; i++) {
      const speed = 1 + 8 * i / (starts.length - 2);
      elapsed += 18 / speed;
      expect(Math.round((starts[i + 1]! - starts[0]!) / step)).toBe(Math.round(elapsed));
    }
  }
});

test("editing the scramble while paused changes the starting rate, hold and duration while keeping the targets", () => {
  const player = playback({ ...demo, effects: { scramble: { overlay: true, rate: 20, seconds: 1, hold: .5 } },
    ramps: { scrambleSpeed: linear(70), hold: linear(.25), duration: linear(.5) } });
  const layer = player.seek(6).current!;
  const ordered = [...layer.supports].sort((a, b) => a.opening! - b.opening!);
  const first = ordered[0]!, last = ordered.at(-1)!;
  function check(s: typeof first, rate: number, hold: number, seconds: number) {
    const { start, seatedAt } = s.arrival!;
    const midpoint = seatedAt! + hold / 2;
    expect(inkFrame(layer, s, midpoint)).toEqual({ draw: Math.floor(rate * (midpoint - start)), resolved: 0 });
    const end = seatedAt! + hold + seconds;
    expect(inkFrame(layer, s, end - step)!.resolved).toBeGreaterThan(.9);
    expect(inkFrame(layer, s, end + step)).toBeUndefined();
  }
  check(first, 20, .5, 1);
  check(last, 70, .25, .5);
  player.tuneInk(scramble(2, { rate: 40, hold: .75 }));
  check(first, 40, .75, 2);
  check(last, 70, .25, .5);
  player.tuneInk(scramble(0, { rate: 40 }));
  expect(inkFrame(layer, first, first.arrival!.start)).toBeDefined();
  expect(inkFrame(layer, first, first.arrival!.seatedAt!)).toBeUndefined();
  check(last, 70, .25, .5);
  player.tuneInk();
  expect(inkFrame(layer, last, last.arrival!.seatedAt!)).toBeUndefined();
});

test("gravity changes on simulation ticks and reproduces the same flight after rewinding", () => {
  const player = playback({ ...demo, ramps: { gravity: linear(2) } });
  function flight(world: typeof player.world) {
    return world.layers[0]!.supports.flatMap((s) => s.chips.filter((p) => p.state === "debris").map((p) => p.y));
  }
  const direct = flight(player.seek(.4));
  expect(direct.length).toBeGreaterThan(0);
  expect(direct).not.toEqual(flight(playback(demo).seek(.4)));
  player.seek(.23);
  player.seek(.31);
  expect(flight(player.seek(.4))).toEqual(direct);
});

test("each direction cuts its own pieces and samples the controls in that direction's order", () => {
  const player = playback({ ...demo, exit: { order: "rows" }, entry: { order: "rows" },
    effects: { shatter: { pieces: 3 }, gather: { pieces: 5, travel: .25, energy: .5 } },
    ramps: { gatherPieces: linear(17), gatherTravel: linear(1.5), gatherEnergy: linear(2) } });
  expect(player.world.layers[0]!.supports.every((s) => s.chips.length === 3)).toBe(true);
  const supports = player.world.current!.supports;
  expect(supports[0]!.chips).toHaveLength(5);
  expect(supports.at(-1)!.chips).toHaveLength(17);
  expect(player.readouts().gatherPieces).toBeUndefined();
  player.seek(player.assembly.first);
  expect(player.readouts()).toMatchObject({ gatherPieces: 5, gatherTravel: .25, gatherEnergy: .5 });
  player.seek(8);
  expect(player.readouts()).toMatchObject({ gatherPieces: 17, gatherTravel: 1.5, gatherEnergy: 2 });
  expect(player.idle).toBe(true);
});

test("gather distance moves the starting cloud, while its energy drives tumble", () => {
  function sample(travel: number, energy: number) {
    const player = playback({ ...demo, exit: { order: "rows" }, entry: { order: "rows" },
      effects: { exit: "scan", gather: { pieces: 1, travel, energy } } });
    const chip = player.world.current!.supports[0]!.chips[0]!;
    player.seek(player.assembly.first + chip.delay + step);
    expect(chip.state).toBe("arriving");
    return { x: chip.x, spin: chip.spin };
  }
  const near = sample(.25, 1), far = sample(1.5, 1), quiet = sample(.25, 0);
  expect(Math.abs(far.x - near.x)).toBeGreaterThan(1);
  expect(far.spin).toBeCloseTo(near.spin);
  expect(quiet.spin).not.toBeCloseTo(near.spin);
});

test("exit Scramble samples its own curves and only its own segments set their clearance", () => {
  const player = playback({ ...demo, exit: { order: "rows" }, entry: { order: "rows", afterPercent: 100 },
    effects: { exit: "scramble", exitScramble: { rate: 10, seconds: .2, hold: .1 }, entry: "scan" },
    ramps: { exitScrambleSpeed: linear(80), exitDuration: linear(.7), exitHold: linear(.3),
      gatherPieces: linear(25), hold: linear(.5) } });
  expect(player.readouts()).toMatchObject({ exitScrambleSpeed: 10, exitHold: .1, exitDuration: .2 });
  const last = (demo.source.sites.length - 1) * .15;
  expect(player.assembly.first).toBeCloseTo(last + 1);
  player.seek(player.assembly.first);
  const readings = player.readouts();
  expect(readings.exitScrambleSpeed).toBe(80);
  expect(readings.exitDuration).toBeCloseTo(.7);
  expect(readings.exitHold).toBeCloseTo(.3);
  expect(player.code()).not.toMatch(/gatherPieces:|scramble: \{|\bhold: \{to:/);
});
