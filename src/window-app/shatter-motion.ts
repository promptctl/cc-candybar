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

export interface Strip {
  readonly box: Rect;
  readonly segment: number;
}

function mounts(strips: readonly Strip[], seed: number, present: boolean) {
  return strips.map(({ box }, i) => {
    const key = seedByCodePoint(seed, (present ? "exit/" : "entry/") + i);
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
  });
}

// A whole wrapped segment receives one stroke. Bound the sweep on long
// statuslines without speeding up the motion of any individual fragment.
function sweep(strips: readonly Strip[]) {
  const spacing = Math.min(
    0.085,
    0.72 / Math.max(1, strips.at(-1)?.segment ?? 0),
  );
  return (index: number) => strips[index]!.segment * spacing;
}

interface Scene {
  outgoing: Support[];
  incoming: Support[];
}

function prepare(
  before: readonly Strip[],
  after: readonly Strip[],
  seed: number,
): Scene {
  const outgoing = mounts(before, seed, true);
  const incoming = mounts(after, seed, false);
  const strike = sweep(before);
  const gather = sweep(after);
  const blast = { speed: 1.5, energy: 1, travel: 0.74 };
  remove(outgoing, 0, blast, (i) => ({ ...blast, delay: strike(i) }));
  const openings = outgoing.map((s, i) =>
    clearTick(s.site, tickAt(strike(i)), blast.speed),
  );
  for (const [i, support] of incoming.entries()) {
    let start = tickAt(0.14 + gather(i));
    // [LAW:one-source-of-truth] Use the model's actual fracture front.
    // Falling debris no longer owns the footprint of the departing label.
    for (const [j, old] of outgoing.entries()) {
      if (openings[j]! > start && overlaps(old.site, support.site))
        start = openings[j]!;
    }
    support.arrival = { start: start * step };
  }
  return { outgoing, incoming };
}

export function inscription(support: Support, time: number) {
  const arrival = support.arrival;
  if (!arrival || time < arrival.start) return;
  return scrambleFrame(
    time - arrival.start,
    arrival.seatedAt === undefined ? undefined : time - arrival.seatedAt,
  );
}

// [LAW:effects-at-boundaries] Each accepted reading owns its changing
// poses and latches. The cuts and spring coefficients stay immutable.
function capture({ outgoing, incoming }: Scene): Scene {
  const copy = (s: Support): Support => ({
    ...s,
    chips: s.chips.map((p) => ({ ...p })),
    arrival: s.arrival && { ...s.arrival },
  });
  return { outgoing: outgoing.map(copy), incoming: incoming.map(copy) };
}

function read<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}

export function shatterMotion(
  before: readonly Strip[],
  after: readonly Strip[],
  seed: number,
) {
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
      advance([outgoing, incoming], time, normalGravity);
      const ready = incoming.every(
        (s) => s.arrival?.seatedAt !== undefined && !inscription(s, time),
      );
      const cleared = outgoing.every((s) =>
        s.chips.every((p) => p.state === "gone" || p.y - p.piece.h > 0),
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
