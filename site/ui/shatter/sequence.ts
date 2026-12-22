import { seedByCodePoint } from "../../../src/utils/seed";
import { advance, cold, firstAlongRail, holds, mount, normalGravity, overlaps, railDistance, remove, seated, step,
  type Site, type Support } from "./matter";

export { cut, type Site } from "./matter";
export const referenceSeed = 813;

// [LAW:one-source-of-truth] Replaying input and advancing use the same tick.
export const tickAt = (seconds: number) => Math.round(seconds / step);

export interface Item {
  readonly sites: readonly Site[];
}

export function shatter({ speed = 1, energy = 1 } = {}) {
  return { kind: "exit", speed, energy } as const;
}
export const waitForLastBreak = () => ({ kind: "last-break" } as const);
export const waitForEffects = () => ({ kind: "settle" } as const);
export const scramble = (seconds = .94) => ({ seconds } as const);
export function assemble<T extends Item>(item: T, options: { ink?: ReturnType<typeof scramble>; speed?: number } = {}) {
  const { speed = 1, ink } = options;
  return { kind: "enter", item, ink, speed } as const;
}

export type Operation<T extends Item> =
  | ReturnType<typeof shatter>
  | ReturnType<typeof waitForLastBreak>
  | ReturnType<typeof waitForEffects>
  | ReturnType<typeof assemble<T>>;

export interface Layer<T extends Item> {
  readonly item: T;
  readonly supports: Support[];
  readonly ink?: ReturnType<typeof scramble>;
  retired?: { time: number; seconds: number; impression: T };
}

// [LAW:single-enforcer] An impression freezes at retirement. The same
// lettering clock that the artist sees gates the live control.
export function inkProgress(layer: Layer<Item>, s: Support, time: number) {
  const seconds = layer.retired?.seconds ?? layer.ink?.seconds;
  if (!seconds || s.start === undefined) return undefined;
  const elapsed = (layer.retired?.time ?? time) - s.start;
  return elapsed < seconds ? elapsed / seconds : undefined;
}

export function readable(layer: Layer<Item>, s: Support, time: number) {
  return !layer.retired && seated(s) && inkProgress(layer, s, time) === undefined;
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
  function introduce(item: T, present: boolean, speed: number, ink?: ReturnType<typeof scramble>) {
    const layerSeed = seedByCodePoint(seed, "layer/" + occurrence++);
    const first = firstAlongRail(item.sites, (site) => site);
    const supports = item.sites.map((site, index) => {
      const s = mount(site, seedByCodePoint(layerSeed, "section/" + index), present, speed);
      if (!present) s.opening = now() + railDistance(site, first) / (610 * speed);
      return s;
    });
    layers.push({ item, supports, ink });
  }
  if (initial) introduce(initial, true, 1);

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
        layer.retired = { time: now(), seconds: layer.ink?.seconds ?? 0, impression: snapshot(layer.item) };
        remove(layer.supports, now(), op);
      }
      if (op.kind === "enter") introduce(op.item, false, op.speed, op.ink);
    }
    const current = live();
    if (!current) return;
    for (const s of current.supports) {
      if (s.start !== undefined || s.opening === undefined || now() < s.opening) continue;
      const blocked = layers.some((old) => old !== current &&
        old.supports.some((other) => holds(other) && overlaps(s.site, other.site)));
      if (!blocked) s.start = now();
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
