import { seedByCodePoint } from "../../../src/utils/seed";
import { advance, cold, firstSite, holds, mount, normalGravity, overlaps, railDistance, remove, seated, step,
  type Site, type Support } from "./matter";

export { cut, type Site } from "./matter";

export interface Item {
  readonly sites: readonly Site[];
}

export const shatter = () => ({ kind: "exit" } as const);
export const waitForEffects = () => ({ kind: "settle" } as const);
export const scramble = (): { readonly seconds: number } => ({ seconds: .94 });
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
  readonly ink?: ReturnType<typeof scramble>;
  readonly born: number;
  retired?: number;
}

// [LAW:single-enforcer] An impression freezes at retirement. The same
// lettering clock that the artist sees gates the live control.
export function inkAge(layer: Layer<Item>, s: Support, time: number) {
  if (!layer.ink || s.start === undefined) return undefined;
  const age = (layer.retired ?? time) - s.start;
  return age < layer.ink.seconds ? age : undefined;
}

export function readable(layer: Layer<Item>, s: Support, time: number) {
  return layer.retired === undefined && seated(s) && inkAge(layer, s, time) === undefined;
}

export function stage<T extends Item>(initial: T | null, seed = 813) {
  const layers: Layer<T>[] = [];
  let queue: Operation<T>[] = [];
  let tick = 0;
  let gravity = normalGravity;
  const now = () => tick * step;
  function check(item: T) {
    if (!item.sites.length) throw Error("An item needs at least one support");
  }
  if (initial) check(initial);
  function introduce(item: T, present: boolean, ink?: ReturnType<typeof scramble>) {
    const born = now();
    const first = firstSite(item.sites);
    const supports = item.sites.map((site, index) => {
      const s = mount(site, seedByCodePoint(seed, "section/" + index), present);
      if (!present) s.opening = born + railDistance(site, first) / 610;
      return s;
    });
    const layer = { item, supports, born, ink };
    layers.push(layer);
    return layer;
  }
  let current: Layer<T> | undefined = initial === null ? undefined : introduce(initial, true);

  function available() {
    return !current || current.supports.every((s) => readable(current!, s, now()));
  }
  function settled() {
    return layers.every((layer) => layer.retired === undefined && layer.supports.every(cold));
  }

  // [LAW:composability] Release hands off each open region. The debris
  // belongs to the world. Only an explicit barrier waits for its retirement.
  function dispatch() {
    while (queue.length && available()) {
      const op = queue[0]!;
      if (op.kind === "settle" && !settled()) break;
      queue.shift();
      if (op.kind === "exit") depart();
      if (op.kind === "enter") current = introduce(op.item, false, op.ink);
    }
    if (!current) return;
    for (const s of current.supports) {
      if (s.start !== undefined || s.opening === undefined || now() < s.opening) continue;
      const blocked = layers.some((old) => old !== current &&
        old.supports.some((other) => holds(other) && overlaps(s.site, other.site)));
      if (!blocked) s.start = now();
    }
  }
  function depart() {
    const layer = current!;
    layer.retired = now();
    remove(layer.supports, now());
    current = undefined;
  }

  function play(...ops: Operation<T>[]) {
    // Validate before disturbing a running scene. A new play replaces
    // pending commands. Its first exit can cut short an unfinished entrance.
    let present = !!current;
    for (const op of ops) {
      if (op.kind === "exit" && !present) throw Error("Shatter needs a current item");
      if (op.kind === "enter" && present) throw Error("Assemble needs a vacant stage");
      if (op.kind === "enter") check(op.item);
      if (op.kind !== "settle") present = op.kind === "enter";
    }
    queue = ops;
    if (queue[0]?.kind === "exit") {
      queue.shift();
      depart();
    }
    dispatch();
  }

  function advanceTo(time: number) {
    const until = Math.round(time / step);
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
    get current() { return current; },
    get layers(): readonly Layer<T>[] { return layers; },
    get gravity() { return gravity; },
    set gravity(value: number) { gravity = value; },
  };
}

export type Stage<T extends Item> = ReturnType<typeof stage<T>>;
