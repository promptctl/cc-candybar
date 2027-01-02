import { Admissions } from "./admissions.js";
import type { BoxShape } from "./box.js";
import { plateFrame } from "./placement.js";
import type { Point } from "./description.js";
import { sameRegion, type Region } from "./region.js";
import type { SurfaceRim } from "./profile.js";
import type { Assignment } from "./plate-stock.js";

export interface PlateGeometry {
  readonly region: Region<symbol>;
  readonly metresPerUnit: number;
  readonly rim: SurfaceRim<symbol>;
}

export interface Plate extends PlateGeometry {
  readonly assignment?: Assignment;
  readonly density: number;
  readonly friction?: number;
  readonly restitution?: number;
  readonly sensor: boolean;
}

declare const admitted: unique symbol;
export interface BodyIdentity<S extends symbol = symbol> {
  readonly [admitted]: S;
}
export type BodyId<S extends symbol = symbol> = symbol & BodyIdentity<S>;

export type Profile =
  | BoxShape
  | { readonly kind: "plate"; readonly plate: Plate }
  | { readonly kind: "fixed plate"; readonly plate: PlateGeometry };

interface Member {
  readonly key: symbol;
  readonly handle: number;
  readonly dynamic: boolean;
  readonly profile?: Profile;
  readonly order: bigint;
  /** Only the fracture handoff can admit a member from this division. */
  readonly split?: symbol;
}

// Only membership edits replace this index. No native resource belongs to it.
export class Roster {
  readonly #bodies: Admissions<symbol, BodyId, Member>;
  readonly #handles: Map<number, BodyId>;
  #nextOrder: bigint;
  readonly member: (key: symbol) => BodyId | undefined;
  readonly has = (id: symbol) => this.#bodies.has(id);
  readonly successor = (split: symbol, key: symbol) => {
    const id = this.member(key);
    return id && this.get(id)?.split === split ? id : undefined;
  };
  readonly plate = (id: BodyId) => {
    const profile = this.get(id)?.profile;
    return profile?.kind === "plate" ? profile.plate : undefined;
  };
  readonly surface = (id: BodyId) => {
    const profile = this.get(id)?.profile;
    return profile?.kind === "plate" || profile?.kind === "fixed plate"
      ? profile.plate
      : undefined;
  };
  readonly canReceive = (id: symbol, source?: Region<symbol>) => {
    const member = this.get(id);
    if (!member?.dynamic) return false;
    if (!source) return true;
    const region =
      member.profile?.kind === "plate"
        ? member.profile.plate.region
        : undefined;
    return !!region && sameRegion(region, source);
  };

  constructor(prior?: Roster) {
    this.#bodies = prior
      ? prior.#bodies.copy()
      : new Admissions((body) => body.key);
    this.#handles = new Map(prior && prior.#handles);
    this.#nextOrder = prior ? prior.#nextOrder : 0n;
    this.member = this.#bodies.member;
  }

  identity(handle: number) {
    const id = this.#handles.get(handle);
    if (!id) throw Error("missing body identity");
    return id;
  }

  // [LAW:one-source-of-truth] Equal contacts use the roster's admission
  // order, independent of the native event order or reusable handles.
  precedes(a: BodyId, b: BodyId) {
    if (a === b) return 0;
    return this.require(a).order < this.require(b).order ? -1 : 1;
  }

  // Use the established roster order when several members leave together.
  // A single replacement needs no scan.
  *ordered<T>(changes: ReadonlyMap<BodyId, T>) {
    if (changes.size === 1) yield* changes;
    else
      for (const id of this.#handles.values()) {
        const change = changes.get(id);
        if (change !== undefined) yield [id, change] as const;
      }
  }

  get(id: symbol) {
    return this.#bodies.get(id);
  }

  require(id: symbol) {
    return this.#bodies.require(id);
  }

  onPlate(id: BodyId, at: Point<symbol>) {
    const plate = this.plate(id);
    if (!plate) throw RangeError("expected a live plate");
    return plateFrame(plate.region, plate.metresPerUnit).on(id, at);
  }

  add(body: Omit<Member, "order">) {
    const live = this.#bodies.add({ ...body, order: this.#nextOrder++ });
    this.#handles.set(body.handle, live);
    if (body.profile?.kind === "plate" || body.profile?.kind === "fixed plate")
      Object.freeze(body.profile.plate);
    return live;
  }

  remove(id: symbol) {
    const { handle } = this.#bodies.remove(id);
    this.#handles.delete(handle);
    return handle;
  }
}
