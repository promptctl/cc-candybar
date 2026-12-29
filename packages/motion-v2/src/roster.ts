import { Admissions } from "./admissions.js";
import { plateFrame } from "./placement.js";
import type { Point } from "./description.js";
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

interface Member {
  readonly key: symbol;
  readonly handle: number;
  readonly dynamic: boolean;
  readonly plate?: Plate;
}

// Only membership edits replace this index. No native resource belongs to it.
export class Roster {
  readonly #bodies: Admissions<symbol, BodyId, Member>;
  readonly #handles: Map<number, BodyId>;
  readonly member: (key: symbol) => BodyId | undefined;
  readonly has = (id: symbol) => this.#bodies.has(id);
  readonly plate = (id: BodyId) => this.get(id)?.plate;
  readonly canReceive = (id: symbol, source?: Region<symbol>) => {
    const member = this.get(id);
    if (!member?.dynamic) return false;
    if (!source) return true;
    const region = member.plate?.region;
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
    const plate = this.require(id).plate;
    if (!plate) throw RangeError("expected a live plate");
    return plateFrame(plate.region, plate.metresPerUnit).on(id, at);
  }

  add(body: Member) {
    const live = this.#bodies.add(body);
    this.#handles.set(body.handle, live);
    if (body.plate) Object.freeze(body.plate);
    return live;
  }

  remove(id: symbol) {
    const { handle } = this.#bodies.remove(id);
    this.#handles.delete(handle);
    return handle;
  }
}
