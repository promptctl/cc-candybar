import { Admissions } from "./admissions.js";
import type { BoxShape } from "./box.js";
import { plateFrame } from "./placement.js";
import type { Point } from "./description.js";
import type { LocalFrame } from "./physical-point.js";
import { sameRegion, type Region } from "./region.js";

export interface Plate {
  readonly region: Region<symbol>;
  readonly metresPerUnit: number;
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
  | { readonly kind: "plate"; readonly plate: Plate };

interface Member {
  readonly key: symbol;
  readonly handle: number;
  readonly dynamic: boolean;
  readonly profile?: Profile;
}

// Only membership edits replace this index. No native resource belongs to it.
export class Roster {
  readonly #bodies: Admissions<symbol, BodyId, Member>;
  readonly #handles: Map<number, BodyId>;
  readonly member: (key: symbol) => BodyId | undefined;
  readonly has = (id: symbol) => this.#bodies.has(id);
  readonly plate = (id: BodyId) => {
    const profile = this.get(id)?.profile;
    return profile?.kind === "plate" ? profile.plate : undefined;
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
    this.member = this.#bodies.member;
  }

  identity(handle: number) {
    const id = this.#handles.get(handle);
    if (!id) throw Error("missing body identity");
    return id;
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

  inPlate(id: BodyId, at: Point<LocalFrame<BodyId>>) {
    const plate = this.plate(id);
    if (!plate) throw RangeError("expected a live plate");
    return plateFrame(plate.region, plate.metresPerUnit).fromOn(id, at);
  }

  add(body: Member) {
    const live = this.#bodies.add(body);
    this.#handles.set(body.handle, live);
    if (body.profile?.kind === "plate") Object.freeze(body.profile.plate);
    return live;
  }

  remove(id: symbol) {
    const { handle } = this.#bodies.remove(id);
    this.#handles.delete(handle);
    return handle;
  }
}
