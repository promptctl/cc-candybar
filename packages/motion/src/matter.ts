import type { Balance, Transport, Vec } from "./contract.js";
import type { Transfer } from "./values.js";

interface Distribution {
  readonly mass: number;
  readonly inertia: number;
}

interface Motion {
  readonly velocity: Vec;
  readonly spin: number;
}

export function transport(
  { mass, inertia }: Distribution,
  { velocity: [x, y], spin }: Motion,
): Transport {
  return {
    mass,
    momentum: [mass * x, mass * y],
    angularMomentum: inertia * spin,
    energy: (mass * (x * x + y * y) + inertia * spin * spin) / 2,
  };
}

// [LAW:one-source-of-truth] Removal carries its share of the old rigid motion.
// Incoming matter occupies the same footprint and sticks. Layout can change
// inertia without supplying any matter. All moments refer to the local centre.
export function redistribute(
  before: Distribution & Motion,
  after: Distribution & { velocity?: Vec },
  dynamic: boolean,
  supply?: { flow: Transfer; share: number },
): Motion & { balance: Balance } {
  const { add, remove } = supply?.flow ?? {};
  const share = supply?.share ?? 0;
  const lost =
    remove?.mass === "all" ? before.mass : (remove?.mass ?? 0) * share;
  const gained = (add?.mass ?? 0) * share;
  const removed = {
    mass: lost,
    inertia: before.inertia * (lost / before.mass),
  };
  const added = {
    mass: gained,
    inertia: after.inertia * (gained / after.mass),
  };
  const retained = {
    mass: before.mass - lost,
    inertia: before.inertia - removed.inertia,
  };
  const incoming = add && { source: add.from, ...transport(added, add) };
  const outgoing = remove && {
    destination: remove.to,
    ...transport(removed, before),
  };

  const [x, y] = before.velocity;
  const dx = (add?.velocity[0] ?? x) - x;
  const dy = (add?.velocity[1] ?? y) - y;
  const dw = (add?.spin ?? before.spin) - before.spin;
  const velocity: Vec = dynamic
    ? [x + dx * (gained / after.mass), y + dy * (gained / after.mass)]
    : (after.velocity ?? before.velocity);
  const spin = dynamic
    ? (retained.inertia * before.spin + (incoming?.angularMomentum ?? 0)) /
      after.inertia
    : before.spin;

  // A prescribed support absorbs the entire relative motion. For a free
  // receiver the reduced mass determines the part lost to mixing.
  const heat =
    (gained * (dynamic ? retained.mass / after.mass : 1) * (dx * dx + dy * dy) +
      added.inertia *
        (dynamic ? retained.inertia / after.inertia : 1) *
        dw *
        dw) /
    2;
  const end = transport(after, { velocity, spin });
  const balance: Balance = {
    incoming,
    outgoing,
    impulse: dynamic
      ? [0, 0]
      : [
          after.mass * (velocity[0] - x) - gained * dx,
          after.mass * (velocity[1] - y) - gained * dy,
        ],
    angularImpulse: dynamic
      ? 0
      : end.angularMomentum -
        retained.inertia * before.spin -
        (incoming?.angularMomentum ?? 0),
    work:
      end.energy -
      transport(retained, before).energy -
      (incoming?.energy ?? 0) +
      heat,
    heat,
  };
  return { velocity, spin, balance };
}

// Subpixel creep above 20 um/s (0.02 CSS px/s) is genuine motion below Rapier's
// 32 mm/s sleep threshold; smaller post-solve drift or <= 4 float32 coordinate
// ULPs is solver constraint jitter.
const creepSpeed = 2e-5;
const f32Jitter = 4 * 2 ** -23;

// [LAW:one-source-of-truth] Measure work over accepted CoM travel and gate
// sub-threshold wake on active force axes above 2D float32 coordinate jitter.
export function driveStep(
  force: { readonly x: number; readonly y: number },
  centre: () => { readonly x: number; readonly y: number },
  wake: () => void,
) {
  if (force.x === 0 && force.y === 0) return undefined;
  const start = centre();
  const jitter =
    f32Jitter * Math.max(1e-3, Math.abs(start.x), Math.abs(start.y));
  return (elapsed: number) => {
    const end = centre();
    const floor = Math.max(creepSpeed * elapsed, jitter);
    const dx = end.x - start.x,
      dy = end.y - start.y;
    if (
      (force.x !== 0 && Math.abs(dx) > floor) ||
      (force.y !== 0 && Math.abs(dy) > floor)
    )
      wake();
    return force.x * dx + force.y * dy;
  };
}
