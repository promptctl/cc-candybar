import type { Flow } from "./contribution.js";
import { total } from "./total.js";
import type { GrainId } from "./grains.js";

// The credit receives (x,y). The debit receives its negative.
export interface GrainImpulse {
  readonly from: GrainId;
  readonly to: GrainId;
  readonly unit: "N s";
  readonly frame: "world";
  readonly x: number;
  readonly y: number;
}
export function captureGrainImpulse({
  from,
  to,
  unit,
  frame,
  x,
  y,
}: GrainImpulse): GrainImpulse {
  if (
    typeof from !== "symbol" ||
    typeof to !== "symbol" ||
    from === to ||
    unit !== "N s" ||
    frame !== "world" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  )
    throw Error("invalid grain impulse");
  return { from, to, unit, frame, x, y };
}

export type ImpelledVelocities = ReadonlyMap<number, { x: number; y: number }>;

// Reduce the complete batch before selecting the active flight rows. A
// cancelling exchange still has its two receipts but starts no motion.
export function impelledVelocities(
  payments: ReadonlyArray<Flow<GrainImpulse>>,
  kg: number,
  resolve: (id: GrainId) => number,
  velocity: (name: number) => { x: number; y: number } | undefined,
): ImpelledVelocities {
  const terms = new Map<number, { x: number[]; y: number[] }>();
  for (const { direction, amount } of payments) {
    const { from, to, x, y } = captureGrainImpulse(amount);
    const credit = direction === "credit";
    const name = resolve(credit ? to : from);
    let v = terms.get(name);
    if (!v) terms.set(name, (v = { x: [], y: [] }));
    v.x.push(credit ? x : -x);
    v.y.push(credit ? y : -y);
  }
  const changes = new Map<number, { x: number; y: number }>();
  for (const [name, group] of terms) {
    const prior = velocity(name);
    const vx = prior?.x ?? 0,
      vy = prior?.y ?? 0;
    const x = total(group.x, kg, vx),
      y = total(group.y, kg, vy);
    if (!Number.isFinite(x) || !Number.isFinite(y))
      throw Error("invalid velocity after impulse");
    if (x !== vx || y !== vy) changes.set(name, { x, y });
  }
  return changes;
}
