import { uses, type Connection, type ConnectionId } from "./connection.js";
import { lever } from "./placement.js";
import { finite } from "./native.js";
import type { AppliedLoad, LoadReceiver } from "./loads.js";
import { captureQuantity, inUnit, type Point } from "./description.js";
import type { BodyId } from "./roster.js";

export type BodyImpulse = AppliedLoad<LoadReceiver<BodyId, "N s">>;
export type BodyForce = AppliedLoad<LoadReceiver<BodyId, "N">>;
export type BodyLoad = BodyImpulse | BodyForce;
export type Strike = BodyImpulse & { readonly at: Point<"world"> };

const firing = Symbol.for("@promptctl/candymotion/actuation");
type Link = Pick<Connection, "id" | "key">;
export interface Actuation {
  readonly [firing]: symbol;
  readonly force: BodyForce;
  readonly release?: Link;
}
export type AssemblyInput = BodyLoad | Actuation;

// A distinct actuation can be selected from this interval's result even
// when the forces on a body cancel before reaching the integrator.
export function actuation(
  id: symbol,
  force: BodyForce,
  release?: Link,
): Actuation {
  return {
    [firing]: id,
    force,
    release: release && { key: release.key, id: release.id },
  };
}

// Retain only the data declared by the load contract. In particular
// copying the point alone would still share a mutable local-frame object.
export function captureLoad(load: Strike): Strike;
export function captureLoad(load: BodyImpulse): BodyImpulse;
export function captureLoad(load: BodyForce): BodyForce;
export function captureLoad(load: BodyLoad): BodyLoad;
export function captureLoad(load: Actuation): Actuation;
export function captureLoad(load: AssemblyInput): AssemblyInput;
export function captureLoad(load: AssemblyInput): AssemblyInput {
  if (firing in load)
    return actuation(load[firing], captureLoad(load.force), load.release);
  const { id, accepts } = load.target;
  const x = captureQuantity(load.x),
    y = captureQuantity(load.y);
  const at = load.at;
  const frame = at.frame;
  return {
    target: { id, accepts },
    x,
    y,
    at: {
      frame: frame === "world" ? frame : { local: frame.local },
      x: at.x,
      y: at.y,
    },
  } as BodyLoad;
}

// Read the force that actually entered the reduction. Reusing a firing
// name alone cannot turn a different force into an accepted consequence.
export function deliveries(inputs: ReadonlyMap<symbol, Actuation>) {
  return (requested: Actuation) => {
    const actual = inputs.get(requested[firing]);
    if (
      !actual ||
      actual.release?.id !== requested.release?.id ||
      actual.release?.key !== requested.release?.key
    )
      return false;
    const a = actual.force,
      b = requested.force;
    const from = a.at.frame,
      to = b.at.frame;
    return (
      a.target.id === b.target.id &&
      b.target.accepts === "N" &&
      a.x.value === inUnit("N", b.x) &&
      a.y.value === inUnit("N", b.y) &&
      a.at.x === b.at.x &&
      a.at.y === b.at.y &&
      (from === "world"
        ? to === "world"
        : to !== "world" && from.local === to.local)
    );
  };
}

interface Load {
  readonly x: number;
  readonly y: number;
  readonly moment: number;
}
interface Applied {
  readonly x: number;
  readonly y: number;
  readonly arm: { readonly x: number; readonly y: number };
}
type Batch = Partial<Record<"N" | "N s", Applied[]>>;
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

// Dekker's product split. The operands are bounded by the native
// range, so splitting a double into two halves cannot overflow. Keep
// the low part until cancellation between all applied moments is over.
function product(terms: number[], a: number, b: number) {
  if (!a || !b) return;
  const value = a * b;
  const split = 2 ** 27 + 1;
  const ah = split * a - (split * a - a),
    al = a - ah;
  const bh = split * b - (split * b - b),
    bl = b - bh;
  const low = ah * bh - value + al * bh + ah * bl + al * bl;
  terms.push(value);
  if (low) terms.push(low);
}

function resultant(parts: Applied[] | undefined): Load | undefined {
  if (!parts) return;
  const moments: number[] = [];
  for (const { arm, x, y } of parts) {
    product(moments, arm.x, y);
    product(moments, -arm.y, x);
  }
  return {
    x: finite(total(parts.map((p) => p.x))),
    y: finite(total(parts.map((p) => p.y))),
    moment: finite(total(moments)),
  };
}

interface Pose {
  readonly id: symbol;
  readonly x: number;
  readonly y: number;
  readonly angle: number;
}
type Resolve = (id: BodyId) => { handle: number; pose: Pose } | undefined;
type FindLink = ((key: symbol) => Connection | undefined) | undefined;
export function command(
  request: AssemblyInput,
  resolve: Resolve,
  assembly: FindLink,
) {
  const selected = firing in request ? request : undefined;
  const input = firing in request ? request.force : request;
  const { id, accepts } = input.target;
  const dx = inUnit(accepts, input.x),
    dy = inUnit(accepts, input.y);
  const at = input.at;
  const body = resolve(id);
  if (
    !body ||
    (!assembly && (at.frame !== "world" || accepts !== "N s")) ||
    (accepts !== "N s" && accepts !== "N")
  )
    throw Error("expected a point load on a dynamic body");
  let release: ConnectionId | undefined;
  const token = selected?.[firing];
  if (selected && (!assembly || typeof token !== "symbol" || accepts !== "N"))
    throw RangeError("expected an identified force");
  const link = selected?.release;
  if (link !== undefined) {
    const live = assembly?.(link.key);
    if (!live || live.id !== link.id || !uses(live, id))
      throw RangeError("expected a force on a live connection endpoint");
    release = live.id;
  }
  const { handle, pose } = body;
  const arm = lever(pose, at);
  // Range-check the authored terms, but round just the final result.
  finite(dx);
  finite(dy);
  finite(arm.x);
  finite(arm.y);
  finite(arm.x * dy - arm.y * dx);
  return { handle, token, release, unit: accepts, load: { x: dx, y: dy, arm } };
}

export function combine(
  batch: readonly AssemblyInput[],
  resolve: Resolve,
  assembly: FindLink,
) {
  let releases: Set<ConnectionId> | undefined;
  let applied: Map<symbol, Actuation> | undefined;
  const grouped = new Map<number, Batch>();
  for (const kick of batch) {
    const captured = firing in kick ? captureLoad(kick) : kick;
    const { handle, token, release, unit, load } = command(
      captured,
      resolve,
      assembly,
    );
    if (token && firing in captured) {
      if (applied?.has(token)) throw RangeError("repeated actuation");
      (applied ??= new Map()).set(token, captured);
    }
    if (release) (releases ??= new Set()).add(release);
    let perBody = grouped.get(handle);
    if (!perBody) grouped.set(handle, (perBody = {}));
    (perBody[unit] ??= []).push(load);
  }
  const pushes: Loads = Array.from(grouped, ([handle, parts]) => ({
    handle,
    impulse: resultant(parts["N s"]),
    force: resultant(parts.N),
  }));
  return { pushes, releases, applied };
}
