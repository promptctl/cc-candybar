import { worldComponents } from "./description.js";
import type { GrainId } from "./grains.js";
import { total } from "./total.js";
import type { Acceleration } from "./trajectory.js";

export interface GrainAcceleration<P extends symbol = symbol> {
  readonly kind: "accelerate";
  readonly id: GrainId<P>;
  readonly value: Acceleration;
}

export function captureGrainAcceleration<P extends symbol>({
  kind,
  id,
  value,
}: GrainAcceleration<P>): GrainAcceleration<P> {
  if (kind !== "accelerate" || typeof id !== "symbol")
    throw RangeError("expected a live grain acceleration");
  const [x, y] = worldComponents("m/s²", value);
  return Object.freeze({
    kind,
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
  const terms = new Map<number, { x: number[]; y: number[] }>();
  for (const { id, value } of inputs) {
    const name = resolve(id);
    const [x, y] = worldComponents("m/s²", value);
    let group = terms.get(name);
    if (!group) terms.set(name, (group = { x: [], y: [] }));
    group.x.push(x);
    group.y.push(y);
  }
  const result = new Map<number, { x: number; y: number }>();
  for (const [name, group] of terms) {
    const x = total(group.x),
      y = total(group.y);
    if (!Number.isFinite(x) || !Number.isFinite(y))
      throw RangeError("unrepresentable grain acceleration");
    if (x || y) result.set(name, { x, y });
  }
  return result;
}
