import { cut, type CutPart } from "./cut.js";
import { regionId, type RegionId } from "./bonds.js";
import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { materialBoundary } from "./ray-exit.js";
import { boundaryNormal, locate, type Region } from "./region.js";
import { partitionSeams } from "./seams.js";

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
  private constructor(
    readonly source: Region<S>,
    cutParts: ReadonlyArray<CutPart<S>>,
  ) {
    const [first, second, ...others] = cutParts.map(({ region, newEdges }) =>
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

  static line<S extends symbol>(
    source: Region<S>,
    from: Point<S>,
    to: Point<S>,
  ) {
    return new Division(source, cut(source, from, to));
  }

  static strike<S extends symbol>(
    source: Region<S>,
    at: Point<S>,
    direction?: readonly [number, number],
  ) {
    const mark = capturePoint(source.representation, at);
    const where = locate(source, mark);
    if (where === "exterior" || where === "void") return undefined;
    let axis = direction;
    if (!axis && where === "boundary") {
      const normal = boundaryNormal(source, mark);
      if (normal.kind === "missing") throw RangeError("missing strike rim");
      const normals =
        normal.kind === "unique" ? [normal.value] : normal.choices;
      let x = 0,
        y = 0;
      for (const n of normals) {
        x -= n.x;
        y -= n.y;
      }
      axis = [x, y];
    }
    const [x, y] = axis ?? [0, 1];
    const forward = materialBoundary(source, mark, [x, y]);
    const backward = materialBoundary(source, mark, [-x, -y]);
    if (!forward && !backward) return undefined;
    const parts = partitionSeams(source, [
      {
        start: backward ?? mark,
        end: forward ?? mark,
      },
    ]);
    return parts && new Division(source, parts);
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
  return Division.line(source, from, to);
}

/** Preview a local through-strike. Interior strikes default to the Y axis. */
export function fracturePlate<S extends symbol>(
  source: Region<S>,
  at: Point<NoInfer<S>>,
  direction?: readonly [number, number],
) {
  return Division.strike(source, at, direction);
}
