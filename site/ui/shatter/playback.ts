import { draws } from "../../../src/utils/seed";
import type { artwork } from "./fit";
import { arrived, assemble, defaultScramble, scrambleTicks, shatter, stage, type Item, type Scramble, type Stage } from "./sequence";
import { breakTick, clearTick, cut, entryMotion, exitMotion, holds, normalGravity, overlaps, step, tickAt, type Support } from "./matter";
import { activeEffects, entryPicker, exitPicker, isRandomEffect, type Effect, type Lettering, type ShatterEffect } from "./effects";
import { activeRamps, type Parameters, type Timing } from "./parameters";
import { forwardRate, type Ramps } from "./ramps";
import { rampAt, type Ramp } from "../studio/easing";
import { resolveOrder, segmentOrder } from "./order";

type Bar = Pick<ReturnType<typeof artwork>, "sites" | "bounds">;

type Effects = Parameters["effects"];
type EffectGroup = "shatter" | "gather" | "scramble" | "exitScramble";
interface Demo<T extends Bar> {
  source: T;
  next: T;
  seed: number;
  pass?: number;
  gravity: number;
  exit?: Partial<Timing>;
  entry?: Partial<Parameters["entry"]>;
  effects?: Partial<Omit<Effects, EffectGroup>> & { [K in EffectGroup]?: Partial<Effects[K]> };
  ramps?: Ramps;
}

// A beat belongs to a position in the wave. Keep the result indexed by
// the fitted segment so that neither ordering nor stagger moves the art.
type Beat = { tick: number; progress: number; rate: number; motion: number; variation: number };
type Departure = Beat & { effect: ShatterEffect; ink?: Lettering };
const intervalTicks = tickAt(.15);

function letteringAt(base: Lettering, progress: number, rate?: Ramp, seconds?: Ramp, hold?: Ramp) {
  return {
    rate: rampAt(base.rate, rate, progress),
    seconds: Math.max(0, rampAt(base.seconds, seconds, progress)),
    hold: Math.max(0, rampAt(base.hold, hold, progress)),
  };
}

function timing(demo: Demo<Bar>) {
  const { source, next, seed, pass = 0, ramps = {} } = demo;
  const random = draws(seed);

  // [LAW:decomposition] Scheduling needs the layout and sequence controls
  // only. Assign an effect to each fitted position after ordering it.
  function schedule(phase: "exit" | "enter") {
    const leaving = phase === "exit";
    const bar = leaving ? source : next;
    const key = leaving ? "shatter" : "assemble";
    const serial = (leaving ? demo.exit : demo.entry)?.oneAtATime;
    const { order: pattern = "auto", startRate = 1, segmentSpeed = 1, stagger = 0 } =
      (leaving ? demo.exit : demo.entry) ?? {};
    const order = resolveOrder(pattern, seed, phase, pass);
    const remaining = segmentOrder(bar.sites, order, seed, phase);
    const count = remaining.length;
    const beats = new Array<Beat>(count);
    let elapsed = 0;
    for (let rank = 0; rank < count; rank++) {
      const progress = rank / Math.max(1, count - 1);
      const variation = Math.max(0, Math.round(rampAt(stagger, ramps[`${key}Stagger`], progress)));
      const choices = Math.min(remaining.length, variation + 1);
      const pick = Math.floor(random(phase + "/stagger/" + rank) * choices);
      const [index] = remaining.splice(pick, 1);
      // Round cumulative times before the handoff. In serial mode only
      // the first time matters, so keep the exact order even within a tick.
      const tick = serial ? rank : Math.round(elapsed);
      // Motion spans N segments. Start rate spans N − 1 gaps and
      // holds its target once the final segment has begun.
      const motion = forwardRate(segmentSpeed, ramps[`${key}Motion`], progress);
      const rate = forwardRate(startRate, ramps[key], Math.min(1, rank / Math.max(1, count - 2)));
      beats[index!] = { tick, progress, variation, motion, rate };
      if (!serial) elapsed += intervalTicks / rate;
    }
    return { beats, order };
  }
  const { beats: strikes, order: shatterOrder } = schedule("exit");
  const { beats: pickups, order: assembleOrder } = schedule("enter");
  const { exitPool, exitRoll, entryPool, entryRoll } = demo.effects ?? {};
  const outgoing = exitPicker(demo.effects?.exit ?? "shatter", seed, pass, exitPool, exitRoll);
  const incoming = entryPicker(demo.effects?.entry ?? "assemble", seed, pass, entryPool, entryRoll);
  const lettering = { ...defaultScramble, ...demo.effects?.exitScramble };
  const exit = strikes.map((beat, index) => {
    const effect = outgoing(index);
    const ink = effect === "scramble" || lettering.overlay
      ? letteringAt(lettering, beat.progress, ramps.exitScrambleSpeed, ramps.exitDuration, ramps.exitHold) : undefined;
    return { ...beat, effect, ink };
  });
  const enter = pickups.map((beat, index) => ({ ...beat, effect: incoming(index) }));
  return { exit, enter, shatterOrder, assembleOrder };
}

function inOrder<T extends Beat>(bar: Bar, beats: T[]) {
  return beats.map((beat, i) => ({ beat, site: bar.sites[i]! }))
    .sort((a, b) => a.beat.progress - b.beat.progress);
}

// Count ruptures on the outgoing fit, even when the return fit has a
// different number of segments. The same break ticks drive the presses.
function startAssembly(source: Bar, next: Bar, exit: Departure[], enter: Beat[], demo: Demo<Bar>) {
  const { afterPercent = 0, delayMs = 0 } = demo.entry ?? {};
  const count = Math.ceil(exit.length * afterPercent / 100);
  // Serial exits hand off when the last piece leaves the face. Smoke
  // and airborne debris may still be visible over the next segment.
  let previousClear = 0;
  const departures = inOrder(source, exit).map(({ beat, site }) => {
    if (demo.exit?.oneAtATime) beat.tick = previousClear;
    const { tick, motion, effect, ink } = beat;
    const visual = exitMotion(effect, tick, motion, ink);
    const clear = visual?.clear ?? clearTick(site, tick, motion);
    previousClear = clear;
    return { site, clear, release: visual?.clear ?? breakTick(tick),
      end: visual ? visual.end * step : breakTick(tick) * step + 2.4 / motion };
  });
  const breaks = departures.map((d) => d.release).sort((a, b) => a - b);
  const trigger = (count ? breaks[count - 1]! : 0) + tickAt(delayMs / 1000);
  const ordered = inOrder(next, enter);
  // Wait only when the next footprint is occupied. Carry that wait
  // forward to keep the spacing without postponing earlier pickups.
  let offset = trigger;
  for (const { beat, site } of ordered) {
    for (const departure of departures) {
      if (overlaps(departure.site, site)) offset = Math.max(offset, departure.clear - beat.tick);
    }
    beat.tick += offset;
  }
  const first = ordered[0]!.beat.tick;
  return { assembly: { count, first: first * step, wait: (first - trigger) * step },
    estimatedExit: Math.max(...departures.map((d) => d.end)) };
}

function call(demo: Demo<Bar>, gravity: number, ink: Scramble) {
  const { seed, pass, exit, entry } = demo;
  const { exit: out = "shatter", entry: into = "assemble", exitPool, exitRoll, entryPool, entryRoll, shatter, gather, exitScramble } = demo.effects ?? {};
  const active = activeEffects({ ...demo.effects, scramble: ink });
  const ramps = activeRamps(demo.ramps, active);
  const effects = {
    exit: out, entry: into,
    ...isRandomEffect(out) && { exitPool, exitRoll },
    ...isRandomEffect(into) && { entryPool, entryRoll },
    shatter: active.shatter ? shatter : undefined,
    gather: active.gather ? gather : undefined,
    exitScramble: active.exitScramble ? { ...defaultScramble, ...exitScramble, overlay: active.leaving.overlay,
      hold: active.leaving.standalone ? exitScramble?.hold ?? defaultScramble.hold : undefined } : undefined,
    scramble: active.scramble
      ? { overlay: active.arriving.overlay, rate: ink.rate, seconds: ink.seconds, hold: ink.hold } : undefined,
  };
  // [LAW:one-source-of-truth] The displayed example follows the parameter
  // tree, including the active pools. Keep object keys readable as JS.
  function fields(values: object) {
    return JSON.stringify(values).slice(1, -1).replace(/"(\w+)":/g, "$1: ").replaceAll(",", ", ");
  }
  const groups = [
    "source, next, " + fields({ seed, gravity, pass: pass || undefined }),
    exit && fields({ exit }), entry && fields({ entry }), fields({ effects }),
    Object.keys(ramps).length && fields({ ramps }),
  ];
  return "playback({\n  " + groups.filter(Boolean).join(",\n  ") + "\n})";
}

// Cut only the segments using a physical effect. Both bars keep their
// original fitted geometry for the next pass and for Auto endpoints.
function fragments<T extends Bar>(bar: T, beats: (Beat & { effect: Effect })[], effect: "shatter" | "assemble",
  seed: number, pieces = 0, ramp?: Ramp): T {
  if (!pieces && !ramp) return bar;
  const sites = bar.sites.map((site, i) => {
    const beat = beats[i]!;
    if (beat.effect !== effect) return site;
    const auto = site.pieces.length;
    const target = ramp?.to === 0 ? { ...ramp, to: auto } : ramp;
    const count = Math.max(1, Math.round(rampAt(pieces || auto, target, beat.progress)));
    if (count === auto && (!pieces || ramp?.to === 0)) return site;
    return cut(bar.bounds[i]!, site.rows, seed, count);
  });
  return { ...bar, sites };
}

// [LAW:one-source-of-truth] Every pass and every seek use the current
// settings. Only the simulation clock rewinds.
export function playback<T extends Bar>(demo: Demo<T>) {
  const { exit, enter, shatterOrder, assembleOrder } = timing(demo);
  const { source, entry, effects, ramps = {} } = demo;
  const ink = { ...defaultScramble, overlay: false, ...effects?.scramble };
  const { pieces, energy, travel } = effects?.shatter ?? {};
  const outgoing = fragments(source, exit, "shatter", demo.seed, pieces, ramps.pieces);
  const incoming = fragments(demo.next, enter, "assemble", demo.seed, effects?.gather?.pieces, ramps.gatherPieces);
  const { assembly, estimatedExit } = startAssembly(outgoing, incoming, exit, enter, demo);
  const remove = shatter({
    energy, travel,
    wave(i, base) {
      const { tick, progress, motion, effect, ink } = exit[i]!;
      return {
        effect, ink, delay: tick * step, speed: motion,
        energy: rampAt(base.energy, ramps.energy, progress),
        travel: rampAt(base.travel, ramps.travel, progress),
      };
    },
  });
  const entryLetters = (settings: Lettering, progress: number) =>
    letteringAt(settings, progress, ramps.scrambleSpeed, ramps.duration, ramps.hold);
  const gather = assemble(incoming, {
    ink, oneAtATime: entry?.oneAtATime,
    wave(i) {
      const { tick, progress, motion, effect } = enter[i]!;
      return {
        delay: tick * step, speed: motion, effect,
        cloud: effect === "assemble" ? {
          travel: rampAt(effects?.gather?.travel ?? 1, ramps.gatherTravel, progress),
          energy: rampAt(effects?.gather?.energy ?? 1, ramps.gatherEnergy, progress),
        } : undefined,
        clock: ramps.scrambleSpeed || ramps.hold || ramps.duration ? (settings) => entryLetters(settings, progress) : undefined,
      };
    },
  });

  const gravityAt = ramps.gravity && ((base: number, elapsed: number) =>
    normalGravity * rampAt(base / normalGravity, ramps.gravity, elapsed));
  function begin() {
    const world = stage<T>(outgoing, demo.seed);
    world.gravity = demo.gravity;
    world.play(remove, gather);
    return world;
  }
  let world = begin();
  // The outgoing layer retires before the pass ends. Keep its scheduled
  // strikes so the readouts can still show the last one while the bar settles.
  const strikes = world.layers[0]!.supports.map((s, i) => ({
    ...exit[i]!, blast: s.press!.blast, pieces: s.chips.length,
  })).sort((a, b) => a.progress - b.progress);
  function readouts(frame: Pick<Stage<T>, "time" | "current"> = world) {
    const hit = strikes.findLast(({ tick }) => tick * step <= frame.time)!;
    const burst = strikes.findLast(({ tick, effect }) => effect === "shatter" && tick * step <= frame.time);
    const leaving = strikes.findLast(({ tick, ink }) => ink && tick * step <= frame.time)?.ink;
    const supports = frame.current?.supports;
    // Scheduled pickups can wait for clearance or an earlier landing.
    // Use the latest actual start, breaking ties by position in the wave.
    let latest = -1, time = -1, letters = -1, cloud = -1;
    if (supports) for (const [i, support] of supports.entries()) {
      const start = support.arrival?.start;
      if (start === undefined) continue;
      if (support.effect === "assemble" && (cloud < 0 || enter[i]!.progress > enter[cloud]!.progress)) cloud = i;
      if ((ink.overlay || support.effect === "scramble") && (letters < 0 || enter[i]!.progress > enter[letters]!.progress)) letters = i;
      if (start < time) continue;
      if (start === time && enter[i]!.progress < enter[latest]!.progress) continue;
      latest = i;
      time = start;
    }
    const pickup = supports?.[latest], gathering = supports?.[cloud];
    const clock = supports?.[letters]?.clock?.(ink);
    return {
      pieces: burst?.pieces, energy: burst?.blast.energy, travel: burst?.blast.travel,
      shatter: hit.rate, shatterMotion: hit.blast.speed, shatterStagger: hit.variation,
      assemble: enter[latest]?.rate, assembleMotion: pickup?.pickupSpeed, assembleStagger: enter[latest]?.variation,
      gatherPieces: gathering?.chips.length, gatherTravel: gathering?.cloud.travel, gatherEnergy: gathering?.cloud.energy,
      exitScrambleSpeed: leaving?.rate, exitDuration: leaving?.seconds, exitHold: leaving?.hold,
      scrambleSpeed: clock?.rate, duration: clock?.seconds, hold: clock?.hold,
    };
  }
  // A serial pickup includes the flight of every earlier segment. Estimate
  // those flights at their own speeds so the full pass fits the scrubber.
  const serial = entry?.oneAtATime ? [...enter].sort((a, b) => a.progress - b.progress) : undefined;
  return {
    readouts, shatterOrder, assembleOrder, assembly, exits: exit.map(({ effect }) => effect),
    entries: enter.map(({ effect }) => effect), estimatedExit,
    get estimatedAssembly() {
      let landing = tickAt(assembly.first), end = 0;
      for (const { tick, motion, effect, progress } of serial ?? enter) {
        const start = serial ? landing : tick;
        const letters = entryLetters(ink, progress);
        // A text overlay extends the tail but never postpones the next
        // serial pickup. A Scramble entrance owns its whole time slot.
        landing = effect === "scramble" ? start + scrambleTicks(letters, motion)
          : entryMotion(effect, start, motion)?.end ?? start + tickAt((serial ? .85 : 1.4) / motion);
        const overlay = ink.overlay && effect !== "scramble" ? scrambleTicks(letters) : 0;
        end = Math.max(end, landing + overlay);
      }
      return end * step;
    },
    seek(at: number) {
      if (tickAt(at) * step < world.time) world = begin();
      world.advanceTo(at, gravityAt);
      return world;
    },
    tuneInk(settings?: Scramble) {
      Object.assign(ink, settings, { overlay: settings?.overlay ?? !!settings });
    },
    get world() { return world; },
    get idle() { return world.idle; },
    code() { return call(demo, world.gravity, ink); },
  };
}

export function status(world: Pick<Stage<Item>, "current" | "layers" | "idle" | "time">) {
  const outgoing = world.layers.filter((l) => l.retired);
  const breaking = outgoing.some((l) => l.supports.some(holds));
  const supports = world.current?.supports;
  const arriving = supports?.some((s) => s.arrival) && supports.some((s) => !arrived(world.current!, s, world.time));
  if (arriving && breaking) return "Handoff";
  if (arriving) return "Assembling";
  if (breaking) {
    const { supports } = outgoing[0]!;
    const effect = ({ press }: Support) => press?.kind === "effect" ? press.motion.effect : "shatter";
    const first = effect(supports[0]!);
    if (supports.some((s) => effect(s) !== first)) return "Exiting";
    return { shatter: "Shattering", burn: "Burning", teleport: "Teleporting",
      smoke: "Dissipating", scan: "Scanning", scramble: "Scrambling" }[first];
  }
  if (supports?.every((s) => s.opening !== undefined && !s.arrival)) return "Waiting";
  if (outgoing.length) return "Cooling";
  if (!world.current) return "Empty";
  return world.idle ? "Ready" : "Settling";
}
