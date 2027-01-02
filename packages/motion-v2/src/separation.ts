import type { CutPart } from "./cut.js";
import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { compareContours, locate } from "./region.js";
import { Division, fracturePlate, type FractureLayout } from "./division.js";
import type { Region } from "./region.js";
import type { BodyId } from "./roster.js";
import type { RegionId } from "./bonds.js";
import type { Assignment, PlateStock } from "./plate-stock.js";

type Successor<S extends symbol> = CutPart<S> & {
  readonly key: symbol;
  readonly assignment?: Assignment<S>;
};

export interface Destination<S extends symbol = symbol> {
  readonly split: Separation<S>;
  readonly part: RegionId;
  readonly at: Point<S>;
}

// A design can be installed twice. The mechanical names belong to one
// installation and the surviving material names belong to the division.
const bound = Symbol.for("@promptctl/candymotion/separation");
export class Separation<S extends symbol = symbol> {
  /** A small identity for the handoff, independent of its geometry graph. */
  readonly identity = Symbol("separation");
  readonly stock?: PlateStock<S>;
  readonly #pieces = new Map<RegionId, Successor<S>>();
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
    selection?: {
      readonly stock: PlateStock<S>;
      readonly assign: (id: RegionId) => Assignment<S>;
    },
  ) {
    Division.require(division);
    this.stock = selection?.stock;
    // Reversing the same cut changes traversal order. Keep native insertion
    // stable without imposing that order on the material author.
    for (const { id, region, newEdges } of division.parts
      .slice()
      .sort((a, b) => compareContours(a.region, b.region))) {
      const assignment = selection?.assign(id);
      const key =
        assignment?.kind === "support"
          ? assignment.stock.key
          : (assignment?.member ?? Symbol("piece"));
      this.#pieces.set(
        id,
        Object.freeze({ key, region, newEdges, assignment }),
      );
    }
    Object.freeze(this);
  }
  successors() {
    return this.#pieces.values();
  }
  #part(id: RegionId) {
    const piece = this.#pieces.get(id);
    if (!piece) throw RangeError("part outside this division");
    return piece;
  }
  key(id: RegionId) {
    return this.#part(id).key;
  }
  // [LAW:one-source-of-truth] A shared boundary needs an explicit
  // destination. Only a unique material owner can be selected automatically.
  owner(point: Point<S>): RegionId | undefined {
    const at = capturePoint(this.division.source.representation, point);
    let owner: RegionId | undefined;
    for (const { id, region } of this.division.parts) {
      const where = locate(region, at);
      if (where !== "boundary" && where !== "material") continue;
      if (owner) return undefined;
      owner = id;
    }
    return owner;
  }
  destination(part: RegionId, point: Point<S>): Destination<S> {
    const { region } = this.#part(part);
    const at = capturePoint(region.representation, point);
    const where = locate(region, at);
    if (where !== "boundary" && where !== "material")
      throw RangeError("point outside successor");
    return Object.freeze({ split: this, part, at });
  }
}
export function onCarrier<S extends symbol>(
  carrier: BodyId,
  division: Division<S>,
): Separation<S>;
export function onCarrier<S extends symbol>(
  carrier: BodyId,
  source: Region<S>,
  at: Point<NoInfer<S>>,
  layout?: FractureLayout,
): Separation<S> | undefined;
export function onCarrier<S extends symbol>(
  carrier: BodyId,
  source: Division<S> | Region<S>,
  at?: Point<NoInfer<S>>,
  layout?: FractureLayout,
) {
  // [LAW:single-enforcer] Prepared patterns are always validated by
  // Separation. Only a geometric strike can miss the material.
  if (arguments.length === 2)
    return new Separation(carrier, source as Division<S>);
  const division = fracturePlate(source as Region<S>, at!, layout);
  return division && new Separation(carrier, division);
}
