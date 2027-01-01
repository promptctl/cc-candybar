import {
  whole,
  type Flight,
  type GrainId,
  type Grains,
  type Velocity,
} from "@promptctl/candymotion";

// A passive provider only needs the public position and velocity contract.
export function passive<P extends symbol>(
  positions: Grains<P>,
  velocities: ReadonlyMap<GrainId<P>, Velocity>,
): Flight<P> {
  return {
    ...positions,
    velocity: (id) => velocities.get(id),
    needsFlight: velocities.size > 0,
  };
}

export function publicWhole(target: Parameters<typeof whole>[0]) {
  whole(target, Object.is);
  // @ts-expect-error Load recording belongs to the flight solver.
  whole(target, Object.is, undefined, true);
}
