import { seedByCodePoint } from "../../../src/utils/seed";
import { advance, cold, firstAlongRail, holds, mount, normalGravity, overlaps, railDistance, remove, seated, step,
  type Site, type Support, type Timing } from "./matter";

export { cut, type Site } from "./matter";
export const referenceSeed = 813;

// [LAW:one-source-of-truth] Replaying input and advancing use the same tick.
export const tickAt = (seconds: number) => Math.round(seconds / step);

export interface Item {
  readonly sites: readonly Site[];
}

export function shatter({ speed = 1, energy = 1, delay }: Partial<Timing> & { energy?: number } = {}) {
  return { kind: "exit", speed, energy, delay } as const;
}
export const waitForLastBreak = () => ({ kind: "last-break" } as const);
export const waitForEffects = () => ({ kind: "settle" } as const);
export function scramble(seconds = .9, { rate = 60, speedEase = .9, letterEase = .75 } = {}) {
  return { seconds, rate, speedEase, letterEase } as const;
}
export type Scramble = ReturnType<typeof scramble>;
export function assemble<T extends Item>(item: T, { speed = 1, ink, delay }: Partial<Timing> & { ink?: Scramble } = {}) {
  return { kind: "enter", item, ink, speed, delay } as const;
}

export type Operation<T extends Item> =
  | ReturnType<typeof shatter>
  | ReturnType<typeof waitForLastBreak>
  | ReturnType<typeof waitForEffects>
  | ReturnType<typeof assemble<T>>;

export interface Layer<T extends Item> {
  readonly item: T;
  readonly supports: Support[];
  readonly ink?: Scramble;
  retired?: { time: number; ink?: Scramble; impression: T };
}

// [LAW:single-enforcer] An impression freezes at retirement. The same
// lettering clock that the artist sees gates the live control.
export function inkFrame(layer: Layer<Item>, s: Support, time: number) {
  const ink = (layer.retired ?? layer).ink;
  if (!ink?.seconds || !s.arrival) return undefined;
  const { seconds, rate, speedEase, letterEase } = ink;
  const { start, seatedAt } = s.arrival;
  const now = layer.retired?.time ?? time;
  const p = seatedAt === undefined ? 0 : (now - seatedAt) / seconds;
  if (p >= 1) return undefined;
  // [LAW:no-ambient-temporal-coupling] Integrate the rate from the landing
  // so seeking and dropped frames give the same draw. At full ease the
  // rate falls as (1 - p)². Letter positions use their own cubic ease-out.
  const cubic = 1 - (1 - p) ** 3;
  const activeSeconds = now - start + seconds * speedEase * (cubic / 3 - p);
  return {
    draw: Math.floor(rate * activeSeconds),
    resolved: p + letterEase * (cubic - p),
  };
}
export type InkFrame = NonNullable<ReturnType<typeof inkFrame>>;

export function readable(layer: Layer<Item>, s: Support, time: number) {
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
    const { speed = 1, ink, delay } = present ? {} : placement;
    const first = firstAlongRail(item.sites, (site) => site);
    const supports = item.sites.map((site, index) => {
      const s = mount(site, seedByCodePoint(layerSeed, "section/" + index), present, speed);
      if (!present) s.opening = now() + (delay?.(index) ?? railDistance(site, first) / (610 * speed));
      return s;
    });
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
        remove(layer.supports, now(), op);
      }
      if (op.kind === "enter") introduce(op);
    }
    const current = live();
    if (!current) return;
    for (const s of current.supports) {
      if (s.arrival || s.opening === undefined || now() < s.opening) continue;
      const blocked = layers.some((old) => old !== current &&
        old.supports.some((other) => holds(other) && overlaps(s.site, other.site)));
      if (!blocked) s.arrival = { start: now() };
    }
  }

  function play(...ops: Operation<T>[]) {
    // Validate before disturbing a running scene. A new play replaces
    // pending commands. Its first exit can cut short an unfinished entrance.
    let present = !!live();
    for (const op of ops) {
      if (op.kind === "exit" && !present) throw Error("Shatter needs a current item");
      if (op.kind === "exit" && (!Number.isFinite(op.energy) || op.energy < 0))
        throw Error("Burst energy must be finite and nonnegative");
      if (op.kind === "enter" && present) throw Error("Assemble needs a vacant stage");
      if (op.kind === "enter") check(op.item);
      if (op.kind === "exit" || op.kind === "enter") {
        if (!Number.isFinite(op.speed) || op.speed <= 0 || op.speed > 2)
          throw Error("Effect speed must be positive and at most 2× for the fixed step");
        present = op.kind === "enter";
      }
    }
    queue = ops;
    dispatch(true);
  }

  function advanceTo(time: number) {
    const until = tickAt(time);
    while (tick < until && !idle()) {
      tick++;
      advance(layers.map((layer) => layer.supports), now(), gravity);
      for (let i = layers.length - 1; i >= 0; i--) {
        const layer = layers[i]!;
        if (layer.retired !== undefined && layer.supports.every((s) =>
          s.chips.every((p) => p.state === "gone"))) layers.splice(i, 1);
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
