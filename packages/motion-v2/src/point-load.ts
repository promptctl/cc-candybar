import { Departure } from "./departure.js";
import { total } from "./total.js";
import { uses, type Connection, type ConnectionId } from "./connection.js";
import { Separation } from "./separation.js";
import { bodyArm, type MassReading } from "./body-mass.js";
import { finite } from "./native.js";
import type { AppliedLoad, LoadReceiver } from "./loads.js";
import { captureQuantity, inUnit, type Point } from "./description.js";
import type { BodyId, Roster } from "./roster.js";
import { capturePhysicalPoint } from "./physical-point.js";

export type BodyImpulse = AppliedLoad<LoadReceiver<BodyId, "N s">>;
export type BodyForce = AppliedLoad<LoadReceiver<BodyId, "N">>;
export type BodyLoad = BodyImpulse | BodyForce;
export type Strike = BodyImpulse & { readonly at: Point<"world"> };

const firing = Symbol.for("@promptctl/candymotion/actuation");
type Link = Pick<Connection, "id" | "key">;
type ActuationEnd =
  | { readonly kind: "release"; readonly link: Link }
  | {
      readonly kind: "separate";
      readonly split: Separation;
      readonly when?: (solved: SolvedPoints) => boolean;
    };
// Identity belongs to this particular captured command. Two equal
// firings can have independent physical and material consequences.
export class Actuation<Force extends BodyForce | undefined = BodyForce> {
  // Keep the identity on issued values across module copies. A spread or
  // Object.assign copy has no such identity and cannot bypass capture.
  readonly #issued = true;
  private get [firing]() {
    return this.#issued;
  }
  static is(input: AssemblyInput): input is AnyActuation {
    return firing in input && input[firing];
  }
  readonly force: Force;
  readonly end?: ActuationEnd;
  get release() {
    return this.end?.kind === "release" ? this.end.link : undefined;
  }
  constructor(
    force: Force,
    end: Force extends undefined
      ? Extract<ActuationEnd, { kind: "separate" }>
      : ActuationEnd | undefined,
  ) {
    // [LAW:types-are-the-program] Only a standalone separation may omit
    // its load. Ordinary actuations and releases always carry a force.
    if (force === undefined && end?.kind !== "separate")
      throw RangeError("expected an identified force");
    let captured: BodyForce | undefined;
    if (force !== undefined) {
      const value = captureLoad(force);
      Object.freeze(value.target);
      if (value.at.frame !== "world") Object.freeze(value.at.frame);
      Object.freeze(value.at);
      captured = Object.freeze(value);
    }
    this.force = captured as Force;
    if (end?.kind === "release") {
      const { key, id } = end.link;
      this.end = Object.freeze({
        kind: "release",
        link: Object.freeze({ key, id }),
      });
    } else if (end)
      this.end = Object.freeze({
        kind: "separate",
        split: Separation.require(end.split),
        when: end.when,
      });
    Object.freeze(this);
  }
}
type SeparateEnd = Extract<ActuationEnd, { kind: "separate" }>;
type LoadFreeSeparation = Actuation<undefined> & { readonly end: SeparateEnd };
export type AnyActuation = Actuation | LoadFreeSeparation;
export type PointCommand = BodyLoad | AnyActuation;
export type AssemblyInput = PointCommand | Departure;
export function actuation(force: BodyForce, release?: Link): Actuation {
  return new Actuation(
    force,
    release === undefined ? undefined : { kind: "release", link: release },
  );
}

export function separateWhen(
  split: Separation,
  when: NonNullable<SeparateEnd["when"]>,
): LoadFreeSeparation {
  return new Actuation(undefined, {
    kind: "separate",
    split,
    when,
  }) as LoadFreeSeparation;
}

export function separating(split: Separation): LoadFreeSeparation;
export function separating(force: BodyForce, split: Separation): Actuation;
export function separating(
  force: BodyForce | Separation,
  split?: Separation,
): AnyActuation {
  // [LAW:types-are-the-program] The call shape selects the load-free form.
  // A supplied invalid force must never become an unforced separation.
  if (arguments.length === 1)
    return new Actuation(undefined, {
      kind: "separate",
      split: Separation.require(force as Separation),
    }) as LoadFreeSeparation;
  if (force === undefined || split === undefined)
    throw RangeError("expected an identified force and separation");
  return new Actuation(force as BodyForce, { kind: "separate", split });
}

// Retain only the data declared by the load contract. In particular
// copying the point alone would still share a mutable local-frame object.
export function captureLoad(load: Departure): Departure;
export function captureLoad(load: Strike): Strike;
export function captureLoad(load: BodyImpulse): BodyImpulse;
export function captureLoad(load: BodyForce): BodyForce;
export function captureLoad(load: BodyLoad): BodyLoad;
export function captureLoad(load: LoadFreeSeparation): LoadFreeSeparation;
export function captureLoad(load: Actuation): Actuation;
export function captureLoad<F extends BodyForce | undefined>(
  load: Actuation<F>,
): Actuation<F>;
export function captureLoad(load: AssemblyInput): AssemblyInput;
export function captureLoad(load: AssemblyInput): AssemblyInput {
  if (Departure.is(load) || Actuation.is(load)) return load;
  const { id, accepts } = load.target;
  const x = captureQuantity(load.x),
    y = captureQuantity(load.y);
  return {
    target: { id, accepts },
    x,
    y,
    at: capturePhysicalPoint(load.at),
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
interface BoundLoad<U extends "N" | "N s"> extends Load {
  readonly handle: number;
  readonly unit: U;
}
export type Forces = ReadonlyArray<BoundLoad<"N">>;
export interface Loads {
  readonly impulses: ReadonlyArray<BoundLoad<"N s">>;
  readonly forces: Forces;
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

// The force stays in the sampled coordinates. Move only the point about
// which its resultant moment was measured.
export function moveForceCentre(force: Forces[number], dx: number, dy: number) {
  const terms = [force.moment];
  product(terms, -dx, force.y);
  product(terms, dy, force.x);
  return { ...force, moment: finite(total(terms)) };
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
  readonly mass?: MassReading;
}
interface Destinations extends Pick<Roster, "canReceive" | "member"> {
  readonly get: (id: symbol) => Pose | undefined;
}
export type SolvedPoints = Pick<Destinations, "get">;
type FindLink = ((key: symbol) => Connection | undefined) | undefined;
function loadOn(input: BodyLoad, pose: Pose) {
  const { accepts: unit } = input.target;
  const x = inUnit(unit, input.x),
    y = inUnit(unit, input.y);
  const arm = bodyArm(pose, input.at);
  // Check authored terms without rounding the values used in the resultant.
  finite(x);
  finite(y);
  finite(arm.x);
  finite(arm.y);
  finite(arm.x * y - arm.y * x);
  return { unit, x, y, arm };
}
export function command(
  request: PointCommand,
  members: Destinations,
  assembly: FindLink,
) {
  const issued = Actuation.is(request);
  const selected = issued ? request : undefined;
  const input = issued ? request.force : request;
  const split =
    selected?.end?.kind === "separate" ? selected.end.split : undefined;
  const id = input ? input.target.id : split?.carrier;
  const accepts = input?.target.accepts;
  if (!id) throw RangeError("expected a force or separation");
  const pose = members.get(id);
  if (
    !pose ||
    !members.canReceive(id, split?.division.source) ||
    (!assembly && (input?.at.frame !== "world" || accepts !== "N s")) ||
    (input && accepts !== "N s" && accepts !== "N")
  )
    throw Error("expected a point load on a dynamic body");
  if (split) {
    if (split.carrier !== id) throw RangeError("wrong carrier");
    for (const part of split.successors())
      if (members.member(part.key)) throw RangeError("occupied piece key");
  }
  let release: ConnectionId | undefined;
  if (selected && (!assembly || (input && accepts !== "N")))
    throw RangeError("expected an identified force");
  const link = selected?.release;
  if (link !== undefined) {
    const live = assembly?.(link.key);
    if (!live || live.id !== link.id || !uses(live, id))
      throw RangeError("expected a force on a live connection endpoint");
    release = live.id;
  }
  return {
    id,
    selected,
    split,
    release,
    load: input && loadOn(input, pose),
  };
}

export function combine(
  batch: readonly PointCommand[],
  members: Destinations,
  assembly: FindLink,
  bodies: Pick<Roster, "require">,
) {
  let releases: Set<ConnectionId> | undefined;
  let applied: Set<AnyActuation> | undefined;
  let splits: Map<BodyId, Separation> | undefined;
  const grouped = new Map<number, Batch>();
  for (const kick of batch) {
    const { id, selected, release, load } = command(kick, members, assembly);
    const { handle } = bodies.require(id);
    if (selected) {
      if (applied?.has(selected)) throw RangeError("duplicate actuation");
      (applied ??= new Set()).add(selected);
      if (selected.end?.kind === "separate") {
        if (splits?.has(id)) throw RangeError("conflicting separations");
        (splits ??= new Map()).set(id, selected.end.split);
      }
    }
    if (release) {
      if (releases?.has(release)) throw RangeError("conflicting releases");
      (releases ??= new Set()).add(release);
    }
    if (!load) continue;
    let perBody = grouped.get(handle);
    if (!perBody) grouped.set(handle, (perBody = {}));
    (perBody[load.unit] ??= []).push(load);
  }
  const impulses: Array<BoundLoad<"N s">> = [];
  const forces: Array<BoundLoad<"N">> = [];
  for (const [handle, parts] of grouped) {
    const impulse = resultant(parts["N s"]);
    const force = resultant(parts.N);
    if (impulse) impulses.push({ handle, unit: "N s", ...impulse });
    if (force) forces.push({ handle, unit: "N", ...force });
  }
  return { pushes: { impulses, forces }, releases, applied, splits };
}
