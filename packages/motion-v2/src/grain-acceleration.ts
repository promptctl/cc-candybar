import { worldComponents } from "./description.js";
import type { GrainId } from "./grains.js";
import type { Acceleration } from "./trajectory.js";
import { total } from "./total.js";

export interface GrainAcceleration<P extends symbol = symbol> {
  readonly id: GrainId<P>;
  readonly value: Acceleration;
}

export function captureGrainAcceleration<P extends symbol>({
  id,
  value,
}: GrainAcceleration<P>): GrainAcceleration<P> {
  if (typeof id !== "symbol")
    throw RangeError("expected a live grain acceleration");
  const [x, y] = worldComponents("m/s²", value);
  return Object.freeze({
    id,
    value: Object.freeze({
      frame: "world" as const,
      x: Object.freeze({ unit: "m/s²" as const, value: x }),
      y: Object.freeze({ unit: "m/s²" as const, value: y }),
    }),
  });
}

export interface AccelerationComponents {
  readonly x: number;
  readonly y: number;
  /** Original independent contributions, retained through ballistic sampling. */
  readonly terms?: readonly [AccelerationComponents, AccelerationComponents];
}
export type AppliedAccelerations = ReadonlyMap<number, AccelerationComponents>;

// Independent forces may reach the same life through different routes.
export function combineAccelerations(
  first: AppliedAccelerations | undefined,
  second: AppliedAccelerations | undefined,
): AppliedAccelerations | undefined {
  if (!first?.size) return second;
  if (!second?.size) return first;
  const result = new Map(first);
  for (const [number, b] of second) {
    const a = result.get(number);
    if (!a) result.set(number, b);
    else {
      const x = total([a.x, b.x]),
        y = total([a.y, b.y]);
      if (x || y) result.set(number, { x, y, terms: [a, b] });
      else result.delete(number);
    }
  }
  return result;
}
export function appliedAccelerations<P extends symbol>(
  inputs: ReadonlyArray<GrainAcceleration<P>>,
  resolve: (id: GrainId<P>) => number,
): AppliedAccelerations {
  const result = new Map<number, { x: number; y: number }>();
  for (const { id, value } of inputs) {
    const name = resolve(id);
    const [x, y] = worldComponents("m/s²", value);
    if (result.has(name)) throw Error("conflicting grain accelerations");
    result.set(name, { x, y });
  }
  for (const [name, { x, y }] of result) if (!x && !y) result.delete(name);
  return result;
}
