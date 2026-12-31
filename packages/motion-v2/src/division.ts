import { cut, type CutPart } from "./cut.js";
import { regionId, type RegionId } from "./bonds.js";
import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { compare, onWall, order, pointKey } from "./planar.js";
import { captureDirection, materialBoundary } from "./ray-exit.js";
import {
  boundaryNormal,
  locate,
  rimEdges,
  type Region,
  type RimEdge,
  type RimPoint,
} from "./region.js";
import { partitionSeams, type Seam, type SeamEnd } from "./seams.js";

// Keep the complete partition with its source. A collection of individually
// valid pieces could overlap, omit material or belong to a different cut.
const partition = Symbol.for("@promptctl/candymotion/division");
type Piece<S extends symbol> = CutPart<S> & {
  readonly id: RegionId;
};

export type FractureLayout = {
  readonly kind: "through" | "cross";
  readonly direction: readonly [number, number];
};

// [LAW:parse-dont-validate] An omitted layout selects the default. An
// explicit layout always supplies both a recognized pattern and a direction.
function captureLayout(layout: FractureLayout | undefined) {
  if (layout === undefined) return undefined;
  if (!layout || typeof layout !== "object")
    throw RangeError("expected a through or cross fracture");
  const { kind, direction } = layout;
  if (kind !== "through" && kind !== "cross")
    throw RangeError("expected a through or cross fracture");
  return { kind, direction: captureDirection(direction) };
}

/** A directed fresh wall, with the material on its left and right. */
export interface DivisionSeam<S extends symbol> extends RimEdge<S> {
  readonly key: symbol;
  readonly a: RegionId;
  readonly b: RegionId;
}

// [LAW:one-source-of-truth] Every issued seam has exactly two opposing
// material owners. Its direction follows the author's line or ray.
function pairedSeams<S extends symbol>(
  parts: ReadonlyArray<Piece<S>>,
  guides: ReadonlyArray<RimEdge<S>>,
): ReadonlyArray<DivisionSeam<S>> {
  type Side = RimEdge<S> & { readonly owner: RegionId };
  const pending = new Map<string, Side>();
  const paired: { seam: DivisionSeam<S>; guide: number }[] = [];
  const complete = new Set<string>();
  for (const { id, newEdges } of parts)
    for (const { start, end } of newEdges) {
      const a = pointKey(start),
        b = pointKey(end);
      const key = a < b ? a + "|" + b : b + "|" + a;
      if (a === b || complete.has(key))
        throw RangeError("invalid material seam");
      const other = pending.get(key);
      if (!other) {
        pending.set(key, { start, end, owner: id });
        continue;
      }
      if (
        other.owner === id ||
        pointKey(other.start) !== b ||
        pointKey(other.end) !== a
      )
        throw RangeError("seam does not separate distinct material");
      pending.delete(key);
      complete.add(key);
      const guide =
        guides.length === 1
          ? 0
          : guides.findIndex(
              (g) =>
                onWall(g.start, g.end, start) && onWall(g.start, g.end, end),
            );
      if (guide < 0) throw RangeError("seam outside its authored ray");
      const { start: from, end: to } = guides[guide]!;
      const axis = order("x", from, to) ? "x" : "y";
      const forward =
        order(axis, other.start, other.end) === order(axis, from, to);
      const seam = Object.freeze({
        key: Symbol("seam"),
        start: forward ? other.start : other.end,
        end: forward ? other.end : other.start,
        a: forward ? other.owner : id,
        b: forward ? id : other.owner,
      });
      paired.push({ seam, guide });
    }
  if (pending.size) throw RangeError("unpaired material seam");
  paired.sort((a, b) => {
    if (a.guide !== b.guide) return a.guide - b.guide;
    const { start, end } = guides[a.guide]!;
    const axis = order("x", start, end) ? "x" : "y";
    return order(axis, start, end) * order(axis, b.seam.start, a.seam.start);
  });
  return Object.freeze(paired.map(({ seam }) => seam));
}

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
  readonly seams: ReadonlyArray<DivisionSeam<S>>;
  private constructor(
    readonly source: Region<S>,
    cutParts: ReadonlyArray<CutPart<S>>,
    guides: ReadonlyArray<RimEdge<S>>,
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
    this.seams = pairedSeams(this.parts, guides);
    Object.freeze(this);
  }

  static line<S extends symbol>(
    source: Region<S>,
    from: Point<S>,
    to: Point<S>,
  ) {
    const start = capturePoint(source.representation, from);
    const end = capturePoint(source.representation, to);
    return new Division(source, cut(source, start, end), [{ start, end }]);
  }

  static strike<S extends symbol>(
    source: Region<S>,
    at: Point<S>,
    layout?: FractureLayout,
  ) {
    const pattern = captureLayout(layout);
    const mark = capturePoint(source.representation, at);
    const where = locate(source, mark);
    if (where === "exterior" || where === "void") return undefined;
    let axis = pattern?.direction;
    if (!pattern && where === "boundary") {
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
    const origin: SeamEnd<S> = {
      point: mark,
      edges:
        where === "boundary"
          ? Array.from(rimEdges(source)).filter(({ start, end }) =>
              onWall(start, end, mark),
            )
          : [],
    };
    const endpoint = (point: RimPoint<S>): SeamEnd<S> => ({
      point,
      edges: point.edges,
    });
    let seams: Seam<S>[];
    if (pattern?.kind === "cross") {
      const left = materialBoundary(source, mark, [-y, x]);
      const right = materialBoundary(source, mark, [y, -x]);
      seams = [forward, left, backward, right].flatMap((end) =>
        end ? [{ start: origin, end: endpoint(end) }] : [],
      );
    } else {
      if (!forward && !backward) return undefined;
      seams = [
        {
          start: backward ? endpoint(backward) : origin,
          end: forward ? endpoint(forward) : origin,
        },
      ];
    }
    const guides = seams.map(({ start, end }) => ({
      start: start.point,
      end: end.point,
    }));
    const parts = partitionSeams(source, seams);
    return parts && new Division(source, parts, guides);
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

/** Preview a local strike. Interior strikes default to a vertical seam. */
export function fracturePlate<S extends symbol>(
  source: Region<S>,
  at: Point<NoInfer<S>>,
  layout?: FractureLayout,
) {
  return Division.strike(source, at, layout);
}
