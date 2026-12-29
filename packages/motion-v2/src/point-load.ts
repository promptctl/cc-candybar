import { rotated } from "./placement.js";
import { finite } from "./native.js";
import type { AppliedLoad, LoadReceiver } from "./loads.js";

declare const admitted: unique symbol;
export interface BodyIdentity {
  readonly [admitted]: true;
}
export type BodyId = symbol & BodyIdentity;
export type BodyImpulse = AppliedLoad<LoadReceiver<BodyId, "N s">>;
export type BodyForce = AppliedLoad<LoadReceiver<BodyId, "N">>;
export type BodyLoad = BodyImpulse | BodyForce;
export type Strike = AppliedLoad<LoadReceiver<symbol, "N s">>;

// Retain only the data declared by the load contract. In particular
// copying the point alone would still share a mutable local-frame object.
export function captureLoad(load: BodyImpulse): BodyImpulse;
export function captureLoad(load: BodyForce): BodyForce;
export function captureLoad(load: Strike): Strike;
export function captureLoad(load: BodyLoad): BodyLoad;
export function captureLoad({
  target,
  x,
  y,
  at,
}: Strike | BodyLoad): Strike | BodyLoad {
  const frame = at.frame;
  return {
    target: { id: target.id, accepts: target.accepts },
    x: { unit: x.unit, value: x.value },
    y: { unit: y.unit, value: y.value },
    at: {
      frame: frame === "world" ? frame : { local: frame.local },
      x: at.x,
      y: at.y,
    },
  } as Strike | BodyLoad;
}

interface Load {
  readonly x: number;
  readonly y: number;
  readonly moment: number;
}
type Batch = Partial<Record<"N" | "N s", Load[]>>;
interface MotionInput {
  readonly handle: number;
  readonly impulse?: Load;
  readonly force?: Load;
}
export type Loads = readonly MotionInput[];

// Reduce each component in a reproducible order before touching velocity.
// Retain small residuals even when two large terms cancel.
function total(terms: number[]) {
  let sum = 0,
    correction = 0;
  for (const term of terms.sort((a, b) => Math.abs(b) - Math.abs(a) || a - b)) {
    const next = sum + term;
    correction +=
      Math.abs(sum) >= Math.abs(term) ? sum - next + term : term - next + sum;
    sum = next;
  }
  return sum + correction;
}

function resultant(parts: Load[] | undefined) {
  if (!parts) return;
  if (parts.length === 1) {
    const { x, y, moment } = parts[0]!;
    return { x: finite(x), y: finite(y), moment: finite(moment) };
  }
  return {
    x: finite(total(parts.map((p) => p.x))),
    y: finite(total(parts.map((p) => p.y))),
    moment: finite(total(parts.map((p) => p.moment))),
  };
}

interface Pose {
  readonly x: number;
  readonly y: number;
  readonly angle: number;
}
type Resolve = (id: symbol) => { handle: number; pose: Pose } | undefined;
export function command(
  { target, at, x, y }: Strike | BodyLoad,
  resolve: Resolve,
  assembly: boolean,
) {
  const { id, accepts } = target;
  const { frame } = at;
  const body = resolve(id);
  if (
    !body ||
    (frame !== "world" && frame.local !== id) ||
    (!assembly && (frame !== "world" || accepts !== "N s")) ||
    (accepts !== "N s" && accepts !== "N") ||
    x.unit !== accepts ||
    y.unit !== accepts
  )
    throw Error("expected a point load on a dynamic body");
  const { handle, pose } = body;
  // Both supported shapes place the origin at their mass centre. Keep the
  // arm relative until after taking its moment, even far from world zero.
  const arm =
    frame === "world"
      ? { x: at.x - pose.x, y: at.y - pose.y }
      : rotated(at, pose.angle);
  // Range-check the authored terms, but round just the final result.
  const dx = x.value,
    dy = y.value;
  finite(dx);
  finite(dy);
  finite(arm.x);
  finite(arm.y);
  const moment = arm.x * dy - arm.y * dx;
  finite(moment);
  return { handle, unit: accepts, load: { x: dx, y: dy, moment } };
}

export function combine(
  batch: ReadonlyArray<BodyLoad | Strike>,
  resolve: Resolve,
  assembly: boolean,
): Loads {
  const grouped = new Map<number, Batch>();
  for (const kick of batch) {
    const { handle, unit, load } = command(kick, resolve, assembly);
    let perBody = grouped.get(handle);
    if (!perBody) grouped.set(handle, (perBody = {}));
    (perBody[unit] ??= []).push(load);
  }
  return Array.from(grouped, ([handle, parts]) => ({
    handle,
    impulse: resultant(parts["N s"]),
    force: resultant(parts.N),
  }));
}
