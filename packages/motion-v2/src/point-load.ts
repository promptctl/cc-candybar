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
// Identity belongs to this particular captured command. Two equal
// firings can have independent physical and material consequences.
export class Actuation {
  // Keep the identity on issued values across module copies. A spread or
  // Object.assign copy has no such identity and cannot bypass capture.
  readonly #issued = true;
  private get [firing]() {
    return this.#issued;
  }
  static is(input: AssemblyInput): input is Actuation {
    return firing in input && input[firing];
  }
  readonly force: BodyForce;
  readonly release?: Link;
  constructor(force: BodyForce, release?: Link) {
    const value = captureLoad(force);
    Object.freeze(value.target);
    if (value.at.frame !== "world") Object.freeze(value.at.frame);
    Object.freeze(value.at);
    this.force = Object.freeze(value);
    if (release !== undefined)
      this.release = Object.freeze({ key: release.key, id: release.id });
    Object.freeze(this);
  }
}
export type AssemblyInput = BodyLoad | Actuation;
export function actuation(force: BodyForce, release?: Link): Actuation {
  return new Actuation(force, release);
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
  if (Actuation.is(load)) return load;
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
  const issued = Actuation.is(request);
  const selected = issued ? request : undefined;
  const input = issued ? request.force : request;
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
  if (selected && (!assembly || accepts !== "N"))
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
  return {
    handle,
    selected,
    release,
    unit: accepts,
    load: { x: dx, y: dy, arm },
  };
}

export function combine(
  batch: readonly AssemblyInput[],
  resolve: Resolve,
  assembly: FindLink,
) {
  let releases: Set<ConnectionId> | undefined;
  let applied: Set<Actuation> | undefined;
  const grouped = new Map<number, Batch>();
  for (const kick of batch) {
    const { handle, selected, release, unit, load } = command(
      kick,
      resolve,
      assembly,
    );
    if (selected) {
      if (applied?.has(selected)) throw RangeError("duplicate actuation");
      (applied ??= new Set()).add(selected);
    }
    if (release) {
      if (releases?.has(release)) throw RangeError("conflicting releases");
      (releases ??= new Set()).add(release);
    }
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
