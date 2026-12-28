import { seedByCodePoint } from "../../../src/utils/seed";
import { defaultScramble, type ShatterEffect, type AssembleEffect } from "./effects";
import { advance, cold, entryMotion, firstAlongRail, holds, mount, normalGravity, overlaps, railDistance, remove, seated, step, tickAt,
  type Blast, type Cloud, type ExitWave, type Site, type Support, type Wave } from "./matter";

export { cut, tickAt, type Site } from "./matter";
export const referenceSeed = 813;

export interface Item {
  readonly sites: readonly Site[];
}

type Exit = { effect?: "shatter"; wave?: ExitWave } | { effect?: ShatterEffect; wave: ExitWave };
export function shatter({ speed = 1, energy = 1, travel = 1, wave, effect }:
  Partial<Blast> & Exit = {}) {
  return { kind: "exit", speed, energy, travel, wave, effect } as const;
}
export const waitForLastBreak = () => ({ kind: "last-break" } as const);
export const waitForEffects = () => ({ kind: "settle" } as const);
export { defaultScramble };
export function scramble(seconds = defaultScramble.seconds, {
  rate = defaultScramble.rate, hold = defaultScramble.hold,
}: { rate?: number; hold?: number } = {}) {
  return { seconds, rate, hold };
}
export type Scramble = ReturnType<typeof scramble> & { overlay?: boolean };
// [LAW:one-source-of-truth] The scrubber, serial handoff and readable
// label must agree on the same tick, even for a fractional landing time.
export function scrambleTicks({ hold, seconds }: Scramble, speed = 1) {
  return tickAt((hold + seconds) / speed);
}
type InkClock = (base: Scramble) => ReturnType<typeof scramble>;
type Pickup = { speed: number; cloud?: Cloud; clock?: InkClock; effect?: AssembleEffect };
type Mounted = Support & {
  effect: AssembleEffect;
  clock?: InkClock;
  after?: Mounted;
};
export function assemble<T extends Item>(item: T, { speed = 1, ink, wave, oneAtATime, effect }:
  { speed?: number; ink?: Scramble; wave?: Wave<Pickup>; oneAtATime?: boolean; effect?: AssembleEffect } = {}) {
  return { kind: "enter", item, ink, speed, wave, oneAtATime, effect } as const;
}

export type Operation<T extends Item> =
  | ReturnType<typeof shatter>
  | ReturnType<typeof waitForLastBreak>
  | ReturnType<typeof waitForEffects>
  | ReturnType<typeof assemble<T>>;

export interface Layer<T extends Item> {
  readonly item: T;
  readonly supports: Mounted[];
  readonly ink?: Scramble;
  retired?: { time: number; ink?: Scramble; impression: T };
}

// [LAW:single-enforcer] An impression freezes at retirement. The same
// lettering clock that the artist sees gates the live control.
export function inkFrame(layer: Layer<Item>, s: Mounted, time: number) {
  // An exit can animate the frozen impression on its own clock. A
  // layered scramble leaves the host effect's clearance tick untouched.
  const press = s.press;
  if (press?.ink && time >= press.at) {
    const { seconds, rate } = press.ink;
    const standalone = press.kind === "effect" && press.motion.effect === "scramble";
    const elapsed = (time - press.at) * (standalone ? press.blast.speed : 1);
    const p = seconds ? Math.min(1, elapsed / seconds) : 1;
    const cubic = 1 - (1 - p) ** 3;
    return {
      draw: Math.floor(rate * (elapsed - seconds * .9 * cubic / 3)),
      resolved: 1 - (p + .75 * (cubic - p)),
    };
  }
  if (!s.arrival) return undefined;
  const standalone = s.effect === "scramble";
  const ink = (layer.retired ?? layer).ink;
  if (!standalone && (!ink || ink.overlay === false)) return undefined;
  const base = ink ?? defaultScramble;
  const settings = s.clock?.(base) ?? base;
  const { seconds, rate, hold } = settings;
  const { start, seatedAt } = s.arrival;
  const now = layer.retired?.time ?? time;
  // [LAW:one-source-of-truth] For a standalone entrance this *is* the
  // segment motion. An overlay instead follows the actual physical landing.
  const speed = standalone ? s.pickupSpeed : 1;
  const elapsed = (now - start) * speed;
  if (seatedAt !== undefined && now >= (tickAt(seatedAt) + scrambleTicks(settings, speed)) * step) return undefined;
  if (seatedAt === undefined || (now - seatedAt) * speed <= hold || !seconds)
    return { draw: Math.floor(rate * elapsed), resolved: 0 };
  // Integrate the falling change rate from the start of resolution. Seeking
  // directly to a draw and advancing frame by frame visit the same letters.
  const p = Math.min(1, ((now - seatedAt) * speed - hold) / seconds);
  const cubic = 1 - (1 - p) ** 3;
  return {
    draw: Math.floor(rate * (elapsed + seconds * .9 * (cubic / 3 - p))),
    resolved: p + .75 * (cubic - p),
  };
}
export type InkFrame = NonNullable<ReturnType<typeof inkFrame>>;

export function arrived(layer: Layer<Item>, s: Mounted, time: number) {
  return s.arrival?.seatedAt !== undefined && (s.effect !== "scramble" || !inkFrame(layer, s, time));
}

export function readable(layer: Layer<Item>, s: Mounted, time: number) {
  return !layer.retired && seated(s) && inkFrame(layer, s, time) === undefined;
}

// [LAW:locality-or-seam] Immutable items are already their own impression.
// Hosts with live state supply a snapshot at the actual instant of exit.
export function stage<T extends Item>(initial: T | null, seed = referenceSeed, snapshot = (item: T): T => item) {
  const layers: Layer<T>[] = [];
  let queue: Operation<T>[] = [];
  let tick = 0, occurrence = 0;
  let gravity = normalGravity;
  const now = () => tick * step;
  function check(item: T) {
    if (!item.sites.length) throw Error("An item needs at least one support");
    for (let i = 0; i < item.sites.length; i++) {
      for (let j = 0; j < i; j++) {
        if (overlaps(item.sites[i]!, item.sites[j]!)) throw Error("Two supports claim the same material");
      }
    }
  }
  if (initial) check(initial);
  function introduce(placement: { kind: "initial"; item: T } | ReturnType<typeof assemble<T>>) {
    const layerSeed = seedByCodePoint(seed, "layer/" + occurrence++);
    const { item } = placement;
    const present = placement.kind === "initial";
    const { speed = 1, ink, wave, oneAtATime, effect = "assemble" } = present ? {} : placement;
    const first = firstAlongRail(item.sites, (site) => site);
    const supports = item.sites.map((site, index) => {
      const cue = wave?.(index, { speed, effect });
      const s: Mounted = {
        ...mount(site, seedByCodePoint(layerSeed, "section/" + index), present, cue?.speed ?? speed, cue?.cloud),
        effect: cue?.effect ?? effect,
      };
      if (!present) {
        s.opening = now() + (cue?.delay ?? railDistance(site, first) / (610 * speed));
        s.clock = cue?.clock;
      }
      return s;
    });
    if (oneAtATime) {
      const ordered = [...supports].sort((a, b) => a.opening! - b.opening!);
      for (let i = 1; i < ordered.length; i++) ordered[i]!.after = ordered[i - 1]!;
    }
    layers.push({ item, supports, ink });
  }
  if (initial) introduce({ kind: "initial", item: initial });

  // [LAW:one-source-of-truth] The only live layer, if present, is last.
  const live = () => {
    const layer = layers.at(-1);
    return layer?.retired ? undefined : layer;
  };
  function available() {
    const current = live();
    return !current || current.supports.every((s) => readable(current, s, now()));
  }
  function settled() {
    return layers.every((layer) => layer.retired === undefined && layer.supports.every(cold));
  }

  // [LAW:composability] Release hands off each open region. The debris
  // belongs to the world. Only an explicit barrier waits for its retirement.
  // [LAW:domain-language] A fresh command can interrupt an entrance.
  // Within a composition each later command waits for the previous one.
  function dispatch(interrupt = false) {
    while (queue.length) {
      const op = queue[0]!;
      if (!(interrupt && op.kind === "exit") && !available()) break;
      // [LAW:dataflow-not-control-flow] The last support to fail releases
      // the cue. Distance, load and remaining mass determine the instant.
      if (op.kind === "last-break" && layers.some((layer) =>
        layer.retired && layer.supports.some((s) => !s.rupture && holds(s)))) break;
      if (op.kind === "settle" && !settled()) break;
      queue.shift();
      interrupt = false;
      if (op.kind === "exit") {
        const layer = live()!;
        layer.retired = { time: now(), ink: layer.ink && { ...layer.ink }, impression: snapshot(layer.item) };
        remove(layer.supports, now(), op, op.wave, op.effect);
      }
      if (op.kind === "enter") introduce(op);
    }
    const current = live();
    if (!current) return;
    for (const s of current.supports) {
      if (s.arrival || s.opening === undefined) continue;
      if (s.after) {
        if (!arrived(current, s.after, now())) continue;
      } else if (tick < tickAt(s.opening)) continue;
      const blocked = layers.some((old) => old !== current &&
        old.supports.some((other) => holds(other) && overlaps(s.site, other.site)));
      if (blocked) continue;
      if (s.effect === "scramble") {
        for (const p of s.chips) p.state = "bonded";
        s.arrival = { start: now(), seatedAt: now() };
      } else {
        s.arrival = { start: now(), motion: entryMotion(s.effect, tick, s.pickupSpeed) };
      }
    }
  }

  function play(...ops: Operation<T>[]) {
    // Validate before disturbing a running scene. A new play replaces
    // pending commands. Its first exit can cut short an unfinished entrance.
    let present = !!live();
    for (const op of ops) {
      if (op.kind === "exit" && !present) throw Error("Shatter needs a current item");
      if (op.kind === "exit" && [op.energy, op.travel].some((v) => !Number.isFinite(v) || v < 0))
        throw Error("Burst energy and travel must be finite and nonnegative");
      if (op.kind === "enter" && present) throw Error("Assemble needs a vacant stage");
      if (op.kind === "enter") check(op.item);
      if (op.kind === "exit" || op.kind === "enter") {
        if (!Number.isFinite(op.speed) || op.speed <= 0)
          throw Error("Effect speed must be finite and positive");
        present = op.kind === "enter";
      }
    }
    queue = ops;
    dispatch(true);
  }

  function advanceTo(time: number, gravityAt?: (base: number, time: number) => number) {
    const until = tickAt(time);
    while (tick < until && !idle()) {
      tick++;
      advance(layers.map((layer) => layer.supports), now(), gravityAt?.(gravity, now()) ?? gravity);
      for (let i = layers.length - 1; i >= 0; i--) {
        const layer = layers[i]!;
        if (layer.retired !== undefined && layer.supports.every((s) =>
          s.press?.kind === "effect" ? tick >= s.press.motion.end : s.chips.every((p) => p.state === "gone"))) layers.splice(i, 1);
      }
      dispatch();
    }
  }
  function idle() {
    return !queue.length && available() && settled();
  }
  return {
    play, advanceTo,
    get time() { return now(); },
    get idle() { return idle(); },
    get current() { return live(); },
    get layers(): readonly Layer<T>[] { return layers; },
    get gravity() { return gravity; },
    set gravity(value: number) { gravity = value; },
  };
}

export type Stage<T extends Item> = ReturnType<typeof stage<T>>;
