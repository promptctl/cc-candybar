import { Division } from "./division.js";
import type { BodyId } from "./roster.js";
import type { RegionId } from "./bonds.js";

// A design can be installed twice. The mechanical names belong to one
// installation and the surviving material names belong to the division.
const bound = Symbol.for("@promptctl/candymotion/separation");
export class Separation<S extends symbol = symbol> {
  readonly #keys = new Map<RegionId, symbol>();
  private get [bound]() {
    return this.#keys.size;
  }
  static require(plan: Separation) {
    if (!plan[bound]) throw RangeError("expected a bound division");
    return plan;
  }
  constructor(
    readonly carrier: BodyId,
    readonly division: Division<S>,
  ) {
    Division.require(division);
    for (const part of division.parts) this.#keys.set(part.id, Symbol("piece"));
    Object.freeze(this);
  }
  key(id: RegionId) {
    const name = this.#keys.get(id);
    if (!name) throw RangeError("part outside this division");
    return name;
  }
}
export function onCarrier<S extends symbol>(
  carrier: BodyId,
  division: Division<S>,
) {
  return new Separation(carrier, division);
}
