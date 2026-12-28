import { entryEffects, exitEffects } from "../../site/ui/shatter/effects";
import { frames } from "../../site/ui/shatter/frame";
import { cut, holds, seated, step, tickAt, type Support } from "../../src/render/shatter/matter";
import { playback, status } from "../../site/ui/shatter/playback";
import { assemble, inkFrame, readable, shatter, stage } from "../../site/ui/shatter/sequence";

function row(count: number) {
  const bounds = Array.from({ length: count }, (_, i) => ({ x: i * 40, y: 0, w: 40, h: 20 }));
  const sites = bounds.map((box) => cut(box, Array.from({ length: box.h }, (_, y) => ({ ...box, y, h: 1 })), 813, 6));
  return { bounds, sites };
}
const bar = row(4);
const demo = { source: bar, next: bar, seed: 813, gravity: 1600, exit: { order: "rows" }, entry: { order: "rows" } } as const;

function exits(supports: readonly Support[]) {
  return supports.map(({ press }) => press?.kind === "effect" ? press.motion.effect : "shatter");
}

test.each(["auto", "random"] as const)("%s uses the allowed exits and keeps each pick through edits and replay", (shatterEffect) => {
  const exitPool = ["burn", "teleport"] as const;
  const options = { ...demo, effects: { exit: shatterEffect, exitPool } };
  const sequence = (seed: number, reverse = false) => Array.from({ length: 8 }, (_, pass) => {
    const player = playback({ ...options, seed, pass, exit: { order: reverse ? "right" : "rows", segmentSpeed: reverse ? 2 : 1 } });
    return exits(player.world.layers[0]!.supports);
  });
  const picks = sequence(813);
  expect(new Set(picks.flat())).toEqual(new Set(exitPool));
  expect(picks.every((pass) => new Set(pass).size === 1)).toBe(shatterEffect === "auto");
  expect(new Set(picks.map((pass) => pass.join())).size).toBeGreaterThan(1);
  expect(sequence(813, true)).toEqual(picks);
  expect(sequence(814)).not.toEqual(picks);
  const player = playback({ ...options, pass: 2 });
  player.seek(2);
  expect(exits(player.seek(0).layers[0]!.supports)).toEqual(picks[2]);
});

test("mixed exits release each footprint on its own clock and only shatter recuts the material", () => {
  // [LAW:behavior-not-structure] Three quarters of a second between exits and one tick
  // between pickups let assembly catch up before the ninth exit clears.
  // A single central chip leaves on the break tick.
  const line = row(16);
  const options = { ...demo, source: line, next: line, seed: 1317,
    effects: { exit: "random", shatter: { pieces: 1 }, entry: "scan", exitScramble: { seconds: .3, hold: .15 } },
    exit: { order: "rows", startRate: .2 }, entry: { order: "rows", startRate: 18, afterPercent: 50 } } as const;
  const player = playback(options);
  const old = player.world.layers[0]!.supports;
  const effects = exits(old);
  expect(new Set(effects)).toEqual(new Set(Object.keys(exitEffects)));
  const reordered = playback({ ...options, exit: { order: "right", stagger: 3, segmentSpeed: 2 } });
  expect(exits(reordered.world.layers[0]!.supports)).toEqual(effects);
  const releases = effects.map((effect, i) => {
    expect(old[i]!.chips).toHaveLength(effect === "shatter" ? 1 : line.sites[i]!.pieces.length);
    const start = tickAt(i * .75);
    if (effect === "shatter") return (start + tickAt(.1)) * step;
    const { clear, seconds } = effect === "scramble" ? { clear: .45, seconds: .45 } : exitEffects[effect];
    expect(old[i]!.press).toMatchObject({ motion: { effect, start, clear: start + tickAt(clear), end: start + tickAt(seconds) } });
    return (start + tickAt(clear)) * step;
  });
  expect(player.assembly.first).toBeCloseTo(releases[7]!, 8);
  const arrivals = player.seek(15).current!.supports;
  expect(arrivals[0]!.arrival!.start).toBe(player.assembly.first);
  for (let i = 8; i < arrivals.length; i++)
    expect(arrivals[i]!.arrival!.start).toBeCloseTo(releases[i]!, 8);
  expect(player.idle).toBe(true);
});

test("Scramble exits lose their lettering, hold at full speed and release the space on their own clock", () => {
  const player = playback({ ...demo, exit: { order: "rows", segmentSpeed: 2 },
    effects: { exit: "scramble", exitScramble: { rate: 40, seconds: .5, hold: .5 },
      entry: "scramble", scramble: { rate: 8, seconds: .75, hold: .25 } } });
  const layer = player.world.layers[0]!;
  const [first, second] = layer.supports;
  const changing = inkFrame(layer, first!, .125)!;
  expect(changing.resolved).toBeGreaterThan(0);
  expect(changing.resolved).toBeLessThan(1);
  expect(inkFrame(layer, second!, .125)).toBeUndefined();
  const held = inkFrame(layer, first!, .3)!;
  expect(held.resolved).toBe(0);
  expect(inkFrame(layer, first!, .425)!.draw).not.toBe(held.draw);
  expect(player.assembly.first).toBe(.5);
  expect(player.seek(.5 - step).current!.supports[0]!.arrival).toBeUndefined();
  expect(holds(first!)).toBe(true);
  const incoming = player.seek(.5).current!;
  expect(holds(first!)).toBe(false);
  expect(holds(second!)).toBe(true);
  expect(incoming.supports[0]!.arrival!.start).toBe(.5);
  expect(inkFrame(incoming, incoming.supports[0]!, .625)).toEqual({ draw: 1, resolved: 0 });
  expect(status(player.seek(3))).toBe("Ready");
  const replay = player.seek(.125).layers[0]!;
  expect(inkFrame(replay, replay.supports[0]!, .125)).toEqual(changing);
});

test("a zero-length Scramble exit still releases on the first tick", () => {
  const player = playback({ ...demo, effects: { exit: "scramble", exitScramble: { seconds: 0, hold: 0 }, entry: "scan" } });
  expect(player.assembly.first).toBe(step);
  expect(player.seek(step).current!.supports[0]!.arrival!.start).toBe(step);
  expect(player.seek(2).idle).toBe(true);
});

test("Scramble over a scan changes outgoing letters without delaying assembly or scrambling the new label", () => {
  const effects = { exit: "scan", entry: "scan" } as const;
  const plain = playback({ ...demo, effects });
  const layered = playback({ ...demo, effects: { ...effects, exitScramble: { overlay: true, seconds: .25, hold: 2 } } });
  const old = layered.seek(.125).layers[0]!;
  const frame = inkFrame(old, old.supports[0]!, .125)!;
  expect(frame.resolved).toBeGreaterThan(0);
  expect(frame.resolved).toBeLessThan(1);
  expect(layered.assembly.first).toBe(plain.assembly.first);
  expect(layered.estimatedExit).toBe(plain.estimatedExit);
  const next = layered.seek(layered.assembly.first + .125).current!;
  expect(inkFrame(next, next.supports[0]!, layered.world.time)).toBeUndefined();
});

test("a standalone Scramble seats the face immediately and hands off only after the letters resolve", () => {
  const player = playback({ ...demo,
    entry: { order: "rows", afterPercent: 100, segmentSpeed: 2, oneAtATime: true },
    effects: { exit: "teleport", entry: "scramble", scramble: { overlay: false, hold: .5, seconds: .5, rate: 37 } } });
  const first = player.assembly.first;
  const layer = player.seek(first).current!;
  const [face, next] = layer.supports;
  expect(seated(face!)).toBe(true);
  expect(readable(layer, face!, first)).toBe(false);
  // [LAW:behavior-not-structure] At double speed both half-second phases
  // last a quarter second. The segment stays busy despite the seated face.
  const held = player.seek(first + .125);
  expect(inkFrame(layer, face!, held.time)).toEqual({ draw: 9, resolved: 0 });
  const resolving = player.seek(first + .375);
  expect(inkFrame(layer, face!, resolving.time)!.resolved).toBeGreaterThan(.5);
  expect(status(resolving)).toBe("Assembling");
  player.seek(first + .5 - step);
  expect(next!.arrival).toBeUndefined();
  player.seek(first + .5);
  expect(readable(layer, face!, player.world.time)).toBe(true);
  expect(next!.arrival!.start).toBeCloseTo(first + .5, 8);
  expect(player.seek(first + 2).idle).toBe(true);
  const replay = player.seek(first + .125);
  expect(inkFrame(replay.current!, replay.current!.supports[0]!, replay.time)).toEqual({ draw: 9, resolved: 0 });
});

test("mixed entrances keep their assigned segments through order, stagger and exit changes", () => {
  const line = row(16);
  const entryPool = ["scan", "scramble"] as const;
  const effects = { entry: "random", entryPool, scramble: { overlay: false, hold: .25, seconds: .75 } } as const;
  const options = { ...demo, source: line, next: line, effects };
  const player = playback(options);
  expect(new Set(player.entries)).toEqual(new Set(entryPool));
  const reordered = playback({ ...options, entry: { order: "right", stagger: 2, startRate: 2 },
    effects: { ...effects, exit: "burn" } });
  expect(reordered.entries).toEqual(player.entries);
  for (const run of [player, reordered]) {
    const layer = run.seek(8).current!;
    expect(run.idle).toBe(true);
    for (const [i, s] of layer.supports.entries()) {
      const { start, seatedAt } = s.arrival!;
      const letters = inkFrame(layer, s, start + .125);
      if (run.entries[i] === "scramble") {
        expect(seatedAt).toBe(start);
        expect(letters?.resolved).toBe(0);
        expect(readable(layer, s, start + .75)).toBe(false);
        expect(readable(layer, s, start + 1 + step)).toBe(true);
      } else {
        expect(tickAt(seatedAt! - start)).toBe(tickAt(entryEffects.scan.seconds));
        expect(letters).toBeUndefined();
        expect(readable(layer, s, seatedAt!)).toBe(true);
      }
    }
  }
});

test("mixed Burn in and Beam in entrances hand off on each segment's own landing", () => {
  const line = row(16);
  const entryPool = ["burn", "teleport"] as const;
  const player = playback({ ...demo, source: line, next: line,
    entry: { order: "rows", oneAtATime: true, afterPercent: 100, segmentSpeed: 2 },
    effects: { exit: "teleport", entry: "random", entryPool } });
  expect(new Set(player.entries)).toEqual(new Set(entryPool));
  // [LAW:behavior-not-structure] At double speed each segment gets half
  // of its own entrance duration before the next one can start.
  let tick = tickAt(player.assembly.first);
  for (const [index, effect] of player.entries.entries()) {
    const world = player.seek(tick * step);
    const layer = world.current!;
    const segment = layer.supports[index]!;
    const { start, motion } = segment.arrival!;
    expect(tickAt(start)).toBe(tick);
    expect(motion!.effect).toBe(effect);
    tick += tickAt(entryEffects[motion!.effect].seconds / 2);
    player.seek((tick - 1) * step);
    expect(readable(layer, segment, world.time)).toBe(false);
    player.seek(tick * step);
    expect(readable(layer, segment, world.time)).toBe(true);
  }
  expect(player.estimatedAssembly).toBe(tick * step);
  expect(status(player.world)).toBe("Ready");
});

test("the playback example includes only applicable settings and accounts for the last overlay", () => {
  const single = row(1);
  const effects = { exit: "burn", entry: "scan" } as const;
  const ramp = { to: 2, curve: { kind: "cubic", x1: 0, y1: 0, x2: 1, y2: 1 } } as const;
  const options = { ...demo, source: single, next: single, ramps: { energy: ramp, hold: ramp } };
  const plain = playback({ ...options, effects });
  expect(plain.code()).not.toMatch(/energy:|hold:/);
  const layered = playback({ ...options, effects: { ...effects, scramble: { overlay: true, hold: .5, seconds: .75 } } });
  expect(layered.code()).toContain("hold: 0.5");
  expect(layered.code()).not.toContain("energy:");
  expect(layered.estimatedAssembly).toBeCloseTo(plain.estimatedAssembly + 1.25, 8);
  expect(layered.seek(layered.estimatedAssembly).idle).toBe(true);
});

test("slow motion follows the same throw through a wrapped turn, a skipped frame and a rewind", () => {
  // This chip crosses π during the step from tick 35 to 36.
  const reference = playback(demo);
  const start = { ...reference.seek(35 * step).layers[0]!.supports[0]!.chips[0]! };
  const end = reference.seek(36 * step).layers[0]!.supports[0]!.chips[0]!;
  expect(start.angle - end.angle).toBeGreaterThan(Math.PI);
  const sample = frames(playback(demo).seek);
  for (const fraction of [0, .1, .2, .9, 1, .2]) {
    const at = (35 + fraction) * step;
    const frame = sample(at);
    expect(frame.time).toBe(at);
    const chip = frame.layers[0]!.supports[0]!.chips[0]!;
    for (const key of ["x", "y", "heat", "vx", "vy"] as const)
      expect(chip[key]).toBeCloseTo(start[key] + fraction * (end[key] - start[key]), 10);
    expect(Math.abs(chip.angle)).toBeGreaterThan(3);
  }
});

test("a frame just before a pickup or landing keeps the earlier state until the exact boundary", () => {
  const badge = row(1);
  const player = playback({ ...demo, source: badge, next: badge, effects: { exit: "teleport", entry: "scan" } });
  const sample = frames(player.seek);
  const start = player.assembly.first, end = (tickAt(start) + tickAt(entryEffects.scan.seconds)) * step;
  expect(sample(start - step / 10).current!.supports[0]!.arrival).toBeUndefined();
  expect(sample(start).current!.supports[0]!.arrival!.start).toBe(start);
  const almost = sample(end - step / 10);
  expect(almost.idle).toBe(false);
  expect(readable(almost.current!, almost.current!.supports[0]!, almost.time)).toBe(false);
  const landed = sample(end);
  expect(landed.idle).toBe(true);
  expect(readable(landed.current!, landed.current!.supports[0]!, landed.time)).toBe(true);
  expect(player.estimatedAssembly).toBe(end);
});

const timedSurfaces = ["smoke", "teleport", "scan", "burn"] as const;

test.each(timedSurfaces)("%s counts actual exits when faster segments overtake slower ones", (shatterEffect) => {
  const player = playback({ ...demo, effects: { exit: shatterEffect, entry: "scan" },
    exit: { order: "rows", startRate: 2, segmentSpeed: .25 },
    ramps: { shatterMotion: { to: 4, curve: { kind: "cubic", x1: 0, y1: 0, x2: 1, y2: 1 } } },
    entry: { afterPercent: 75, order: "right" } });
  // At .25×, 1.5×, 2.75× and 4×, the right pair clear first. The
  // second segment starts after 75 ms and is the third to free its space.
  const trigger = .075 + tickAt(exitEffects[shatterEffect].clear / 1.5) * step;
  const old = player.world.layers[0]!.supports;
  const before = player.seek(trigger - step).current!;
  expect(old.map(holds)).toEqual([true, true, false, false]);
  expect(before.supports.every((s) => !s.arrival)).toBe(true);
  const first = player.seek(trigger).current!.supports[3]!;
  expect(old.map(holds)).toEqual([true, false, false, false]);
  expect(first.arrival!.start).toBeCloseTo(trigger, 8);
  expect(player.assembly.first).toBe(first.arrival!.start);
  expect(old.every((s) => s.chips.every((p) => p.state !== "debris"))).toBe(true);
});

test.each(["smoke", "burn"] as const)("%s outlives the returning segment without delaying it or cutting the pass short", (exit) => {
  const badge = row(1);
  const player = playback({ ...demo, source: badge, next: badge, effects: { exit, entry: "scan" },
    entry: { segmentSpeed: 4 } });
  const clear = tickAt(exitEffects[exit].clear) * step;
  const end = tickAt(exitEffects[exit].seconds) * step;
  expect(player.seek(clear - step).current!.supports[0]!.arrival).toBeUndefined();
  const incoming = player.seek(clear).current!.supports[0]!;
  expect(incoming.arrival!.start).toBe(clear);
  const tail = player.seek(end - step);
  expect(seated(incoming)).toBe(true);
  expect(tail.layers).toHaveLength(2);
  expect(tail.idle).toBe(false);
  expect(player.seek(end).idle).toBe(true);
});

test.each(timedSurfaces)("%s duration is independent of the normal start rate", (assembleEffect) => {
  function timing(assembleMotion: number) {
    const player = playback({ ...demo, effects: { exit: "teleport", entry: assembleEffect },
      entry: { order: "rows", afterPercent: 100, startRate: 2, segmentSpeed: assembleMotion } });
    const layer = player.seek(5).current!;
    expect(player.idle).toBe(true);
    return layer.supports.map(({ arrival }) => {
      expect(tickAt(arrival!.seatedAt! - arrival!.start)).toBe(tickAt(entryEffects[assembleEffect].seconds / assembleMotion));
      return tickAt(arrival!.start);
    });
  }
  const starts = timing(.5);
  expect(timing(2)).toEqual(starts);
  expect(starts[1]! - starts[0]!).toBe(tickAt(.075));
});

test.each(timedSurfaces)("%s hands off to the next segment and starts resolving letters on landing", (assembleEffect) => {
  const player = playback({ ...demo, entry: { order: "rows", oneAtATime: true },
    effects: { exit: "burn", entry: assembleEffect, scramble: { overlay: true, seconds: .5 } } });
  const landing = player.assembly.first + tickAt(entryEffects[assembleEffect].seconds) * step;
  const before = player.seek(landing - step).current!;
  const [first, second] = before.supports;
  expect(second!.arrival).toBeUndefined();
  expect(first!.chips.every((p) => p.state !== "arriving")).toBe(true);
  expect(inkFrame(before, first!, player.world.time)?.resolved).toBe(0);
  player.seek(landing);
  expect(first!.arrival!.seatedAt).toBe(player.world.time);
  expect(second!.arrival!.start).toBe(player.world.time);
  player.seek(landing + .25);
  const frame = inkFrame(before, first!, player.world.time);
  expect(frame!.resolved).toBeGreaterThan(0);
  expect(readable(before, first!, player.world.time)).toBe(false);
  expect(status(player.seek(6))).toBe("Ready");
  const replay = player.seek(landing + .25).current!;
  expect(inkFrame(replay, replay.supports[0]!, player.world.time)).toEqual(frame);
});

test("interrupting a scan cancels its unfinished segment while the first segment breaks", () => {
  const badge = row(2);
  const world = stage<typeof badge>(null);
  world.play(assemble(badge, { effect: "scan", wave: (i) => ({ speed: 1, delay: i * .25 }) }));
  world.advanceTo(entryEffects.scan.seconds);
  expect(world.current!.supports.map(seated)).toEqual([true, false]);
  world.play(shatter());
  world.advanceTo(8);
  expect(world.layers).toHaveLength(0);
  expect(world.idle).toBe(true);
});

test("one-at-a-time exits follow the chosen wave and wait for each face to clear", () => {
  const line = row(16);
  const options = { ...demo, source: line, next: line, seed: 1317,
    effects: { exit: "random", entry: "scan", shatter: { pieces: 8 } },
    exit: { order: "right", oneAtATime: true, startRate: 8, segmentSpeed: 2 },
    entry: { order: "right", startRate: 1 } } as const;
  const player = playback(options);
  const old = [...player.world.layers[0]!.supports].reverse();
  expect(old[0]!.press!.at).toBe(0);
  for (const [i, previous] of old.slice(0, -1).entries()) {
    const start = old[i + 1]!.press!.at;
    player.seek(start - step);
    expect(holds(previous)).toBe(true);
    player.seek(start);
    expect(holds(previous)).toBe(false);
    expect(holds(old[i + 1]!)).toBe(true);
  }
  expect(player.assembly.first).toBe(old[1]!.press!.at);
  expect(player.seek(12).idle).toBe(true);
});
