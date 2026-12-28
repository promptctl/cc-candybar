import {
  accepted,
  createWorld,
  type Outcome,
  type Participant,
} from "@promptctl/candymotion";
import { seedByCodePoint } from "../utils/seed.js";
import type { Rect } from "../render/picture.js";
import {
  advance,
  clearTick,
  cut,
  mount,
  normalGravity,
  overlaps,
  remove,
  step,
  tickAt,
  type Support,
} from "../render/shatter/matter.js";
import { scrambleFrame } from "../render/shatter/lettering.js";

type Layout = ReadonlyArray<{ readonly boxes: readonly Rect[] }>;

function mounts(layout: Layout, seed: number, present: boolean) {
  return layout.map(({ boxes }, segment) =>
    boxes.map((box, i) => {
      const key = seedByCodePoint(
        seed,
        (present ? "exit/" : "entry/") + segment + "/" + i,
      );
      const rows = Array.from({ length: box.h }, (_, y) => ({
        x: box.x,
        y: box.y + y,
        w: box.w,
        h: 1,
      }));
      const pieces = Math.min(24, Math.ceil((box.w * box.h) / 65));
      return mount(cut(box, rows, key, pieces), key, present, 1.55, {
        travel: 0.52,
        energy: 0.65,
      });
    }),
  );
}

// Bound the sweep on long statuslines without speeding up the motion of
// any individual fragment.
function sweep(count: number) {
  return Math.min(0.085, 0.72 / Math.max(1, count - 1));
}

interface Scene {
  outgoing: Support[][];
  incoming: Support[][];
}

function prepare(before: Layout, after: Layout, seed: number): Scene {
  const outgoing = mounts(before, seed, true);
  const incoming = mounts(after, seed, false);
  const blast = { speed: 1.5, energy: 1, travel: 0.74 };
  const openings = outgoing.flatMap((segment, i) => {
    const delay = i * sweep(outgoing.length);
    remove(segment, 0, blast, () => ({ ...blast, delay }));
    return segment.map(({ site }) => ({
      site,
      at: clearTick(site, tickAt(delay), blast.speed),
    }));
  });
  // [LAW:one-source-of-truth] All lines of a wrapped label share its
  // release. A flying chip no longer owns its original footprint.
  for (const [i, segment] of incoming.entries()) {
    let start = tickAt(0.14 + i * sweep(incoming.length));
    for (const { site, at } of openings) {
      if (at > start && segment.some((s) => overlaps(site, s.site))) start = at;
    }
    for (const s of segment) s.arrival = { start: start * step };
  }
  return { outgoing, incoming };
}

export function inscription(segment: readonly Support[], time: number) {
  const arrival = segment[0]?.arrival;
  if (!arrival || time < arrival.start) return;
  let seatedAt = 0;
  for (const s of segment) {
    const at = s.arrival?.seatedAt;
    if (at === undefined) return scrambleFrame(time - arrival.start, undefined);
    seatedAt = Math.max(seatedAt, at);
  }
  return scrambleFrame(time - arrival.start, time - seatedAt);
}

// [LAW:effects-at-boundaries] Each accepted reading owns its changing
// poses and latches. The cuts and spring coefficients stay immutable.
function capture({ outgoing, incoming }: Scene): Scene {
  const copy = (s: Support): Support => ({
    ...s,
    chips: s.chips.map((p) => ({ ...p })),
    arrival: s.arrival && { ...s.arrival },
  });
  return {
    outgoing: outgoing.map((group) => group.map(copy)),
    incoming: incoming.map((group) => group.map(copy)),
  };
}

function read<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}

export function shatterMotion(before: Layout, after: Layout, seed: number) {
  const world = createWorld(Symbol("Shatter"), {
    stepNs: BigInt(Math.round(step * 1e9)),
  });
  const active = [
    { kind: "advance", cause: "moving fragments or unresolved lettering" },
  ] as const;
  const model: Participant<symbol, null, { scene: Scene }, readonly [Scene]> = {
    id: Symbol("fragments"),
    initial: null,
    initialNeeds: active,
    evolution(_, { scene }, interval) {
      const time = interval.to.value * step;
      const { outgoing, incoming } = scene;
      advance([...outgoing, ...incoming], time, normalGravity);
      const ready = incoming.every(
        (segment) =>
          segment.every((s) => s.arrival?.seatedAt !== undefined) &&
          !inscription(segment, time),
      );
      const cleared = outgoing.every((group) =>
        group.every((s) =>
          s.chips.every((p) => p.state === "gone" || p.y - p.piece.h > 0),
        ),
      );
      return {
        kind: "advance",
        next: null,
        output: [scene],
        needs: ready && cleared ? [] : active,
      };
    },
  };
  const { scene } = read(
    world.edit((d) => {
      const scene = d.install({
        id: Symbol("bar"),
        initial: prepare(before, after, seed),
        capture,
      });
      d.evolve(model, { scene: accepted(scene) }, [scene]);
      return { scene };
    }),
  );
  let elapsed = 0n;
  return {
    sample(seconds: number) {
      const now = BigInt(Math.round(seconds * 1e9));
      const clock = read(world.elapse(now - elapsed));
      elapsed = now;
      return {
        ...read(world.read(scene)),
        time: clock.tick.value * step,
        done: !world.wake,
      };
    },
    dispose: () => world.dispose(),
  };
}
