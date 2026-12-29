import type { Flow } from "./contribution.js";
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

export type Kicks = Map<number, { x: number[]; y: number[] }>;
export function collect(
  kicks: Kicks,
  { direction, amount }: Flow<GrainImpulse>,
  resolve: (id: GrainId) => number,
) {
  const { from, to, x, y } = captureGrainImpulse(amount);
  const credit = direction === "credit";
  const name = resolve(credit ? to : from);
  let terms = kicks.get(name);
  if (!terms) kicks.set(name, (terms = { x: [], y: [] }));
  terms.x.push(credit ? x : -x);
  terms.y.push(credit ? y : -y);
}
