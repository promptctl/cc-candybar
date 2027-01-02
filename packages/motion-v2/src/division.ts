import { siteCells, type MaterialSite } from "./site-cells.js";
import { cut, type CutPart } from "./cut.js";
import { connectedRegions, regionId, type RegionId } from "./bonds.js";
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

// Keep the complete partition with its source. A collection of individually
// valid pieces could overlap, omit material or belong to a different cut.
const partition = Symbol.for("@promptctl/candymotion/division");
type Piece<S extends symbol> = CutPart<S> & {
  readonly id: RegionId;
};

export interface FractureLayout {
  readonly kind: "through";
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
    throw RangeError("expected a through cut");
  const { kind, direction } = layout;
  if (kind !== "through") throw RangeError("expected a through cut");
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
    this.seams = alongGuides(pairedSeams(this.parts), guides);
    Object.freeze(this);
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
    const forward = trace(axis),
      backward = trace([-x, -y]);
    if (!forward.length && !backward.length) return undefined;
    const points = [
      ...backward.reverse(),
      ...(where === "boundary" || !forward.length || !backward.length
        ? [origin]
        : []),
      ...forward,
    ];
    const seams: Array<Seam<S>> = points
      .slice(1)
      .map((end, i) => ({ start: points[i]!, end }));
    const guides = [{ start: points[0]!.point, end: points.at(-1)!.point }];
    const parts = partitionSeams(source, seams);
    return parts && new Division(source, parts, guides);
  }

  // A failed wall can still have a path around its tip. Only walls
  // between different components become boundaries of rigid successors.
  static separated<S extends symbol>(
    mesh: Division<S>,
    failed: ReadonlySet<symbol>,
  ) {
    const groups = connectedRegions({
      regions: mesh.parts.map((p) => p.id),
      bonds: mesh.seams.filter((s) => !failed.has(s.key)),
    });
    if (groups.length === 1) return undefined;
    const owners = new Map(
      groups.flatMap((group) => group.map((id) => [id, group] as const)),
    );
    const walls = mesh.seams.filter((s) => owners.get(s.a) !== owners.get(s.b));
    const endAt = (point: Point<S>) => ({
      point,
      edges: [...rimAt(mesh.source, point)],
    });
    const parts = partitionSeams(
      mesh.source,
      walls.map((w) => ({
        start: endAt(w.start),
        end: endAt(w.end),
      })),
    );
    if (!parts) throw RangeError("expected connected sheet");
    const division = new Division(mesh.source, parts, []);
    // Follow an actual directed wall back to its left-hand material.
    // Even a piece with a hole need not contain its own centre of mass.
    const key = (a: Point<S>, b: Point<S>) => pointKey(a) + "|" + pointKey(b);
    const left = new Map<string, RegionId>();
    for (const { start, end, a, b } of walls) {
      left.set(key(start, end), a);
      left.set(key(end, start), b);
    }
    const members = division.parts.map(({ id, newEdges }) => {
      const { start, end } = newEdges[0]!;
      return { id, cells: owners.get(left.get(key(start, end))!)! };
    });
    return { division, members };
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

/** Author a local straight cut through a mark. Interior cuts default to vertical. */
export function fracturePlate<S extends symbol>(
  source: Region<S>,
  at: Point<NoInfer<S>>,
  layout?: FractureLayout,
) {
  return Division.strike(source, at, layout);
}

export const partitionAtSites = Division.sites;
