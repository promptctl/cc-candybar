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

export const shatter = () => ({ kind: "exit" } as const);
export const waitForEffects = () => ({ kind: "settle" } as const);
export const scramble = (seconds = .94) => ({ seconds } as const);
export function assemble<T extends Item>(item: T, options: { ink?: ReturnType<typeof scramble> } = {}) {
  return { kind: "enter", item, ink: options.ink } as const;
}

export type Operation<T extends Item> =
  | ReturnType<typeof shatter>
  | ReturnType<typeof waitForEffects>
  | ReturnType<typeof assemble<T>>;

export interface Layer<T extends Item> {
  readonly item: T;
  readonly supports: Support[];
  ink?: ReturnType<typeof scramble>;
  retired?: { time: number; impression: T };
}

// [LAW:single-enforcer] An impression freezes at retirement. The same
// lettering clock that the artist sees gates the live control.
export function inkProgress(layer: Layer<Item>, s: Support, time: number) {
  const seconds = layer.ink?.seconds;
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
  function introduce(item: T, present: boolean, ink?: ReturnType<typeof scramble>) {
    const layerSeed = seedByCodePoint(seed, "layer/" + occurrence++);
    const first = firstAlongRail(item.sites, (site) => site);
    const supports = item.sites.map((site, index) => {
      const s = mount(site, seedByCodePoint(layerSeed, "section/" + index), present);
      if (!present) s.opening = now() + railDistance(site, first) / 610;
      return s;
    });
    layers.push({ item, supports, ink });
  }
  if (initial) introduce(initial, true);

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
      if (op.kind === "settle" && !settled()) break;
      queue.shift();
      interrupt = false;
      if (op.kind === "exit") {
        const layer = live()!;
        layer.retired = { time: now(), impression: snapshot(layer.item) };
        remove(layer.supports, now());
      }
      if (op.kind === "enter") introduce(op.item, false, op.ink);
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
      if (op.kind === "enter" && present) throw Error("Assemble needs a vacant stage");
      if (op.kind === "enter") check(op.item);
      if (op.kind !== "settle") present = op.kind === "enter";
    }
    const replaced = queue.length;
    queue = ops;
    dispatch(true);
    return replaced;
  }

  function setInk(ink?: ReturnType<typeof scramble>) {
    const current = live();
    if (current) current.ink = ink;
    queue = queue.map((op) => op.kind === "enter" ? assemble(op.item, { ink }) : op);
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
    play, setInk, advanceTo,
    get time() { return now(); },
    get idle() { return idle(); },
    get current() { return live(); },
    get layers(): readonly Layer<T>[] { return layers; },
    get gravity() { return gravity; },
    set gravity(value: number) { gravity = value; },
  };
}

export type Stage<T extends Item> = ReturnType<typeof stage<T>>;
