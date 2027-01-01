import type { Flow } from "./contribution.js";
import { total } from "./total.js";
import { scaledSum } from "./binary.js";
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
export function captureGrainImpulse(value: GrainImpulse): GrainImpulse {
  const { from, to, unit, frame, x, y } = value;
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

function impulseTerms(
  payments: ReadonlyArray<Flow<GrainImpulse>>,
  mass: (id: GrainId) => number,
  resolve: (id: GrainId) => number,
) {
  const terms = new Map<number, { x: number[]; y: number[]; kg: number }>();
  for (const { direction, amount } of payments) {
    const { from, to, x, y } = captureGrainImpulse(amount);
    const credit = direction === "credit";
    const id = credit ? to : from;
    const name = resolve(id);
    let v = terms.get(name);
    if (!v) terms.set(name, (v = { x: [], y: [], kg: mass(id) }));
    v.x.push(credit ? x : -x);
    v.y.push(credit ? y : -y);
  }
  return terms;
}

// A future wake needs only a representable change from rest. A hypothetical
// overflow must not reject an otherwise cancelling current interval.
export function hasImpelledVelocity(
  payments: ReadonlyArray<Flow<GrainImpulse>>,
  mass: (id: GrainId) => number,
  resolve: (id: GrainId) => number,
) {
  for (const group of impulseTerms(payments, mass, resolve).values())
    if (scaledSum(group.x, group.kg, 0) || scaledSum(group.y, group.kg, 0))
      return true;
  return false;
}

// Reduce the complete batch before selecting the active flight rows. A
// cancelling exchange still has its two receipts but starts no motion.
export function impelledVelocities(
  payments: ReadonlyArray<Flow<GrainImpulse>>,
  mass: (id: GrainId) => number,
  resolve: (id: GrainId) => number,
  velocity: (name: number) => { x: number; y: number } | undefined,
): ImpelledVelocities {
  const terms = impulseTerms(payments, mass, resolve);
  const changes = new Map<number, { x: number; y: number }>();
  for (const [name, group] of terms) {
    const prior = velocity(name);
    const vx = prior?.x ?? 0,
      vy = prior?.y ?? 0;
    const x = total(group.x, group.kg, vx),
      y = total(group.y, group.kg, vy);
    if (!Number.isFinite(x) || !Number.isFinite(y))
      throw Error("invalid velocity after impulse");
    if (x !== vx || y !== vy) changes.set(name, { x, y });
  }
  return changes;
}
