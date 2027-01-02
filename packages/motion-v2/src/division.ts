import { siteCells, type MaterialSite } from "./site-cells.js";
import { cut, type CutPart } from "./cut.js";
import { regionId, type RegionId } from "./bonds.js";
import type { Point } from "./description.js";
import { capturePoint } from "./geometry.js";
import { onWall, order, pointKey } from "./planar.js";
import {
  captureDirection,
  directionVector,
  materialTrace,
  type ExactDirection,
} from "./ray-exit.js";
import {
  inwardDirection,
  locate,
  rimAt,
  type Region,
  type RimEdge,
  type RimPoint,
} from "./region.js";
import { partitionSeams, type Seam, type SeamEnd } from "./seams.js";
import { support } from "./support.js";

// Keep the complete partition with its source. A collection of individually
// valid pieces could overlap, omit material or belong to a different cut.
const partition = Symbol.for("@promptctl/candymotion/division");
export type Piece<S extends symbol> = CutPart<S> & {
  readonly id: RegionId;
};

export interface FractureLayout {
  readonly kind: "through" | "cross";
  readonly direction: readonly [number, number];
}

// [LAW:parse-dont-validate] An omitted layout selects the default. An
// explicit layout always supplies both a recognized pattern and a direction.
export function captureLayout(layout: FractureLayout | undefined) {
  if (layout === undefined) return undefined;
  if (
    layout === null ||
    (typeof layout !== "object" && typeof layout !== "function")
  )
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

// [LAW:one-source-of-truth] Every issued seam has two opposing material
// owners, independent of whether the author supplied a direction of travel.
function pairedSeams<S extends symbol>(
  parts: ReadonlyArray<Piece<S>>,
): ReadonlyArray<DivisionSeam<S>> {
  type Side = RimEdge<S> & { readonly owner: RegionId };
  const pending = new Map<string, Side>();
  const paired: Array<DivisionSeam<S>> = [];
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
      paired.push(
        Object.freeze({
          key: Symbol("seam"),
          start,
          end,
          a: id,
          b: other.owner,
        }),
      );
    }
  if (pending.size) throw RangeError("unpaired material seam");
  return Object.freeze(paired);
}

function alongGuides<S extends symbol>(
  seams: ReadonlyArray<DivisionSeam<S>>,
  guides: ReadonlyArray<RimEdge<S>>,
) {
  if (!guides.length) return seams;
  const paired = seams.map((seam) => {
    const { start, end, a, b } = seam;
    const guide =
      guides.length === 1
        ? 0
        : guides.findIndex(
            (g) => onWall(g.start, g.end, start) && onWall(g.start, g.end, end),
          );
    if (guide < 0) throw RangeError("seam outside its authored ray");
    const { start: from, end: to } = guides[guide]!;
    const axis = order("x", from, to) ? "x" : "y";
    const forward = order(axis, start, end) === order(axis, from, to);
    return {
      guide,
      seam: forward
        ? seam
        : Object.freeze({ key: seam.key, start: end, end: start, a: b, b: a }),
    };
  });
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
    identify: (index: number) => RegionId = regionId,
  ) {
    const [first, second, ...others] = cutParts.map(({ region, newEdges }, i) =>
      Object.freeze({
        id: identify(i),
        region,
        newEdges,
      }),
    );
    if (!first || !second) throw RangeError("cut does not divide the plate");
    this.parts = Object.freeze([first, second, ...others] as const);
    this.seams = alongGuides(pairedSeams(this.parts), guides);
    Object.freeze(this);
  }

  // [LAW:single-enforcer] Only a contraction of an issued partition can
  // carry material names into a new division of the remaining plate.
  static support<S extends symbol>(pattern: Division<S>) {
    Division.require(pattern);
    return support(
      pattern,
      (source, pieces) =>
        new Division(source, pieces, [], (i) => pieces[i]!.id),
    );
  }

  static sites<S extends symbol, const T extends MaterialSite<NoInfer<S>>>(
    source: Region<S>,
    sites: Iterable<T>,
  ) {
    const result = siteCells<S, T["id"]>(source, sites);
    const parts = result.cells.flatMap((cell) => cell.parts);
    const division =
      parts.length > 1 ? new Division(source, parts, []) : undefined;
    return Object.freeze({ ...result, division });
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
    const origin: SeamEnd<S> = {
      point: mark,
      edges: where === "boundary" ? Array.from(rimAt(source, mark)) : [],
    };
    const endpoint = (point: RimPoint<S>): SeamEnd<S> => ({
      point,
      edges: point.edges,
    });
    const axis = pattern
      ? directionVector(pattern.direction)
      : where === "boundary"
        ? inwardDirection(origin.edges)
        : ([0n, 1n] as const);
    if (!axis) throw RangeError("missing strike rim");
    const [x, y] = axis;
    const trace = (direction: ExactDirection) =>
      materialTrace(source, mark, direction).map(endpoint);
    const seams: Array<Seam<S>> = [];
    const guides: Array<RimEdge<S>> = [];
    function chain(points: ReadonlyArray<SeamEnd<S>>) {
      if (points.length < 2) return;
      guides.push({ start: points[0]!.point, end: points.at(-1)!.point });
      for (let i = 1; i < points.length; i++)
        seams.push({ start: points[i - 1]!, end: points[i]! });
    }
    if (pattern?.kind === "cross") {
      for (const direction of [axis, [-y, x], [-x, -y], [y, -x]] as const)
        chain([origin, ...trace(direction)]);
    } else {
      const forward = trace(axis),
        backward = trace([-x, -y]);
      if (!forward.length && !backward.length) return undefined;
      chain([
        ...backward.reverse(),
        ...(where === "boundary" || !forward.length || !backward.length
          ? [origin]
          : []),
        ...forward,
      ]);
    }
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

export const partitionAtSites = Division.sites;
