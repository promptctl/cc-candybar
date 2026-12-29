import type { CutPart } from "./cut.js";
import { compareContours } from "./region.js";
import { Division } from "./division.js";
import type { BodyId } from "./roster.js";
import type { RegionId } from "./bonds.js";

// A design can be installed twice. The mechanical names belong to one
// installation and the surviving material names belong to the division.
const bound = Symbol.for("@promptctl/candymotion/separation");
export class Separation<S extends symbol = symbol> {
  readonly #pieces = new Map<RegionId, CutPart<S> & { readonly key: symbol }>();
  private get [bound]() {
    return this.#pieces.size;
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
    // Reversing the same cut changes traversal order. Keep native insertion
    // stable without imposing that order on the material author.
    for (const { id, region, newEdges } of division.parts
      .slice()
      .sort((a, b) => compareContours(a.region, b.region)))
      this.#pieces.set(
        id,
        Object.freeze({ key: Symbol("piece"), region, newEdges }),
      );
    Object.freeze(this);
  }
  successors() {
    return this.#pieces.values();
  }
  key(id: RegionId) {
    const piece = this.#pieces.get(id);
    if (!piece) throw RangeError("part outside this division");
    return piece.key;
  }
}
export function onCarrier<S extends symbol>(
  carrier: BodyId,
  division: Division<S>,
) {
  return new Separation(carrier, division);
}
