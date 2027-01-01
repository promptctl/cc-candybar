import { deliveryDetails, type Flow } from "./contribution.js";
import { total } from "./total.js";
import {
  addRatios,
  compareRatios,
  fraction,
  scaledSum,
  type Ratio,
} from "./binary.js";
import type { GrainId } from "./grains.js";
import { springRoute, type SpringRoute } from "./cohesion.js";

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

// Only the supplied rule creates this internal notice. Participation travels
// with the delivery, so ordinary public impulses are never inspected for it.
export function springDetails(value: GrainImpulse) {
  return {
    route: (value as GrainImpulse & { readonly [springRoute]?: SpringRoute })[
      springRoute
    ],
  };
}
export function springFlow(
  direction: Flow<GrainImpulse>["direction"],
  amount: GrainImpulse,
): Flow<GrainImpulse> {
  const details = springDetails(amount);
  return {
    direction,
    amount: captureGrainImpulse(amount),
    [deliveryDetails]: details,
  };
}

// A linked route supplies a neighborhood lookup even when all its forces are
// zero. Its affected identities wake the local neighborhood for the bound.
export function springAffected(payments: ReadonlyArray<Flow<GrainImpulse>>) {
  const affected = new Set<GrainId>();
  for (const flow of payments) {
    const { direction, amount } = flow;
    const route = paymentDetails(flow);
    if (route)
      for (const id of direction === "credit" ? route.to : route.from)
        affected.add(id as GrainId);
    else affected.add(direction === "credit" ? amount.to : amount.from);
  }
  return affected;
}

function paymentDetails(flow: Flow<GrainImpulse>) {
  return (flow[deliveryDetails] as ReturnType<typeof springDetails> | undefined)
    ?.route;
}
export function isSpringFlow(flow: Flow<GrainImpulse>) {
  return flow[deliveryDetails] !== undefined;
}
export function scopedSpringFlow(flows: ReadonlyArray<Flow<GrainImpulse>>) {
  return flows.some((flow) => paymentDetails(flow)?.scoped);
}

// The receiver sees every route addressed to each issued life, including
// springs whose current force is zero. Check before reducing their impulses.
export function checkSpringLoads(
  payments: ReadonlyArray<Flow<GrainImpulse>>,
  mass: (id: GrainId) => number,
  milliseconds: number,
) {
  const routes: Array<{ route: SpringRoute; side: "from" | "to" }> = [];
  const affected = new Set<GrainId>();
  for (const flow of payments) {
    const { direction } = flow;
    const route = paymentDetails(flow);
    if (route) {
      const side = direction === "credit" ? "to" : "from";
      routes.push({ route, side });
      for (const id of route[side]) affected.add(id as GrainId);
    }
  }
  // Compare h²k + 2hc to the original mass on a common integer grid.
  // Summation and the conversion from milliseconds must not round in
  // registration order or move an exactly inclusive boundary.
  const [ms, scale] = fraction(milliseconds);
  const h = ms,
    denominator = scale * 1000n;
  for (const id of affected) {
    let stiffness: Ratio = [0n, 1n],
      damping: Ratio = [0n, 1n];
    for (const { route, side } of routes) {
      const count = route.load(id, side);
      if (!count) continue;
      const [k, kd] = fraction(route.coefficients.stiffness);
      const [c, cd] = fraction(route.coefficients.damping);
      stiffness = addRatios(stiffness, [k * BigInt(count), kd]);
      damping = addRatios(damping, [c * BigInt(count), cd]);
    }
    const [k, kd] = stiffness,
      [c, cd] = damping;
    const [kg, md] = fraction(mass(id));
    const cost = addRatios(
      [h * h * k, denominator * denominator * kd],
      [2n * h * c, denominator * cd],
    );
    if (compareRatios(cost, [kg, md]) > 0)
      throw RangeError(
        "cohesion step exceeds the per-grain stability bound; withdraw or replace spring links",
      );
  }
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
export function impelledNames(
  payments: ReadonlyArray<Flow<GrainImpulse>>,
  mass: (id: GrainId) => number,
  resolve: (id: GrainId) => number,
) {
  const names = new Set<number>();
  for (const [name, group] of impulseTerms(payments, mass, resolve))
    if (scaledSum(group.x, group.kg, 0) || scaledSum(group.y, group.kg, 0))
      names.add(name);
  return names;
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
