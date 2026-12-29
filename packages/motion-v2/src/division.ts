import { cut, type CutPart } from "./cut.js";
import { regionId, type RegionId } from "./bonds.js";
import type { Point } from "./description.js";
import type { Region } from "./region.js";

// Keep the complete partition with its source. A collection of individually
// valid pieces could overlap, omit material or belong to a different cut.
const partition = Symbol.for("@promptctl/candymotion/division");
type Piece<S extends symbol> = CutPart<S> & {
  readonly id: RegionId;
};

export class Division<S extends symbol = symbol> {
  readonly #issued = true;
  private get [partition]() {
    return this.#issued;
  }
  static require(value: Division) {
    if (!value[partition])
      throw RangeError("expected a complete plate division");
    return value;
  }
  readonly parts: readonly [Piece<S>, Piece<S>, ...Array<Piece<S>>];
  constructor(
    readonly source: Region<S>,
    from: Point<S>,
    to: Point<S>,
  ) {
    const [first, second, ...others] = cut(source, from, to).map(
      ({ region, newEdges }) =>
        Object.freeze({
          id: regionId(),
          region,
          newEdges,
        }),
    );
    if (!first || !second) throw RangeError("cut does not divide the plate");
    this.parts = Object.freeze([first, second, ...others] as const);
    Object.freeze(this);
  }

  // Correspondence returns the actual surviving region. A geometrically
  // equal region from another pattern has its own material name.
  idOf(region: Region<S>) {
    const part = this.parts.find((part) => part.region === region);
    if (!part) throw RangeError("region outside division");
    return part.id;
  }
}

export function dividePlate<S extends symbol>(
  source: Region<S>,
  from: Point<NoInfer<S>>,
  to: Point<NoInfer<S>>,
) {
  return new Division(source, from, to);
}
