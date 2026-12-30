import { worldComponents } from "./description.js";
import type { GrainId } from "./grains.js";
import type { Acceleration } from "./trajectory.js";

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

export type AppliedAccelerations = ReadonlyMap<
  number,
  { readonly x: number; readonly y: number }
>;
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
