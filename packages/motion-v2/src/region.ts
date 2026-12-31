import type { Point } from "./description.js";
import {
  common,
  components,
  exactSquareRoot,
  fraction,
  gcd,
  ratio,
  rootRatio,
  squaredLength,
} from "./binary.js";
import { capturePoint, type Selection, type Matches } from "./geometry.js";

import {
  rightNormal,
  halfOpenCrossing,
  constructed,
  turn,
  order,
  compare,
  coordinates,
  displacement,
  between,
  onWall,
  rangesApart,
  segmentMeeting,
} from "./planar.js";

type Place = Point<symbol>;
// A collinear point is only on the finite wall between its endpoints.
function side(a: Place, b: Place, p: Place) {
  const orientation = turn(a, b, p);
  return !orientation && between(a, b, p) ? "wall" : orientation;
}

// Adjacent edges share one captured vertex. A second common point is
// an overlap, even when the shared vertex is the contour's first.
function overlaps(a: Place, b: Place, c: Place, d: Place): boolean {
  if (d === a) return overlaps(c, d, a, b);
  if (b === c) return !turn(a, b, d) && !between(a, d, b);
  return segmentMeeting(a, b, c, d) !== undefined;
}

export interface RimEdge<R extends symbol> {
  readonly start: Point<R>;
  readonly end: Point<R>;
}

export interface RimPoint<R extends symbol> extends Point<R> {
  readonly edges: readonly [RimEdge<R>, ...Array<RimEdge<R>>];
}

export function rimPoint<R extends symbol>(
  at: Point<R>,
  edges: [RimEdge<R>, ...Array<RimEdge<R>>],
): RimPoint<R> {
  for (const edge of edges) Object.freeze(edge);
  return Object.freeze({ ...at, edges: Object.freeze(edges) });
}

export function rimLength(numerator: bigint, denominator: bigint) {
  if (!numerator) return 0;
  const distance = rootRatio(numerator, denominator);
  if (!(distance > 0) || !Number.isFinite(distance))
    throw new RangeError("unrepresentable rim distance");
  return distance;
}

// [LAW:one-source-of-truth] Each contour owns its closed traversal and
// each corner is sampled once even though two edges use it.
function* edges<P, V>(loop: readonly P[], read: (point: P) => V) {
  if (!loop.length) return;
  const last = read(loop.at(-1)!);
  let start = last;
  for (let index = 0; index + 1 < loop.length; index++) {
    const end = read(loop[index]!);
    yield { start, end };
    start = end;
  }
  yield { start, end: last };
}

function check(loops: ReadonlyArray<readonly Place[]>) {
  if (!loops.length) throw new RangeError("empty region");
  const seen: Array<RimEdge<symbol>> = [];
  for (const loop of loops) {
    if (loop.length < 3) throw new RangeError("incomplete contour");
    for (const edge of edges(loop, (point) => point)) {
      const { start: a, end: b } = edge;
      if (!compare(a, b)) throw new RangeError("empty edge");
      for (const { start: c, end: d } of seen)
        if (overlaps(a, b, c, d)) throw new RangeError("intersecting contours");
      seen.push(edge);
    }
  }
}

// Count crossings of a ray to the right. The half-open y range attributes
// a vertex crossing to one edge, and a tangent contributes even parity.
export function contains(loop: readonly Place[], p: Place) {
  let inside = false;
  for (const { start: a, end: b } of edges(loop, (point) => point)) {
    if (p.x > Math.max(a.x, b.x) || rangesApart(a.y, b.y, p.y, p.y)) continue;
    const where = side(a, b, p);
    if (where === "wall") return "boundary";
    const crossing = halfOpenCrossing(order("y", a, p), order("y", b, p));
    if (crossing * where > 0) inside = !inside;
  }
  return inside;
}

function coverage(
  loops: ReadonlyArray<readonly Place[]>,
  p: Place,
  skip?: readonly Place[],
) {
  let depth = 0;
  for (const loop of loops) {
    if (loop === skip) continue;
    const covered = contains(loop, p);
    if (covered === "boundary") return covered;
    if (covered) depth++;
  }
  return depth % 2 ? "material" : depth ? "void" : "exterior";
}

// The lowest, leftmost extreme has a convex turn on a simple loop.
// Alternate winding with depth so material is always on the left.
export function winding(loop: readonly Place[]) {
  let pivot = 0;
  for (const [i, p] of loop.entries()) {
    const best = loop[pivot]!;
    if (compare(p, best) < 0) pivot = i;
  }
  const extreme = loop[pivot]!;
  const ccw =
    turn(loop.at(pivot - 1)!, extreme, loop[(pivot + 1) % loop.length]!) > 0;
  return { pivot, ccw };
}

function orient<P extends Place>(loop: P[], loops: P[][]) {
  const { pivot, ccw } = winding(loop);
  const outer = coverage(loops, loop[pivot]!, loop) !== "material";
  const start = outer === ccw ? pivot : loop.length - 1 - pivot;
  if (outer !== ccw) loop.reverse();
  return loop.slice(start).concat(loop.slice(0, start));
}

export class Region<R extends symbol> implements Selection<R, "shape"> {
  readonly domain = "shape";
  readonly #contours: ReadonlyArray<ReadonlyArray<Point<R>>>;
  constructor(
    readonly representation: R,
    source: Iterable<Iterable<Point<NoInfer<R>>>>,
  ) {
    const loops = Array.from(source, (loop) =>
      Array.from(loop, (p) => capturePoint(representation, p)),
    );
    check(loops);
    const ordered = loops.map((loop) => Object.freeze(orient(loop, loops)));
    this.#contours = Object.freeze(
      ordered.sort((a, b) => compare(a[0]!, b[0]!)),
    );
    Object.freeze(this);
  }
  get contours() {
    return this.#contours;
  }
}

// A consumer that needs all material walls need not recover them from
// individual contour layouts. Their direction leaves material on the left.
export function* mappedRim<R extends symbol, V>(
  region: Region<R>,
  read: (point: Point<R>) => V,
) {
  for (const loop of region.contours) yield* edges(loop, read);
}

export function rimEdges<R extends symbol>(region: Region<R>) {
  return mappedRim(region, (point) => point);
}

/** The source walls incident to a material point, including both at a corner. */
export function* rimAt<R extends symbol>(
  region: Region<R>,
  at: Point<NoInfer<R>>,
) {
  const point = capturePoint(region.representation, at);
  for (const edge of rimEdges(region))
    if (onWall(edge.start, edge.end, point)) yield edge;
}

// [LAW:one-source-of-truth] Retain the exact inward perpendicular, or the
// sum of unit normals at a corner when their lengths have a rational ratio.
export function inwardDirection<R extends symbol>(
  edges: ReadonlyArray<RimEdge<R>>,
) {
  const normals = edges.map(({ start, end }) => {
    const [x, y] = displacement(coordinates(start), coordinates(end));
    return [-y, x] as const;
  });
  const [a, b] = normals;
  if (!a) return undefined;
  if (!b) return a;
  const aa = squaredLength(...a),
    bb = squaredLength(...b);
  const scale = gcd(aa, bb);
  const ar = exactSquareRoot(aa / scale),
    br = exactSquareRoot(bb / scale);
  if (ar !== undefined && br !== undefined)
    return [a[0] * br + b[0] * ar, a[1] * br + b[1] * ar] as const;

  // Irrational length ratios need a rounded direction. Near opposing normals,
  // use the perpendicular difference to avoid cancellation in their sum.
  const unit = ([x, y]: readonly [bigint, bigint], length: bigint) => {
    const component = (v: bigint) =>
      (v < 0n ? -1 : 1) * rootRatio(v * v, length);
    return [component(x), component(y)] as const;
  };
  const u = unit(a, aa),
    v = unit(b, bb);
  const dot = a[0] * b[0] + a[1] * b[1];
  const cross = a[0] * b[1] - a[1] * b[0];
  const sign = cross < 0n ? -1 : 1;
  const x = dot < 0n ? -sign * (u[1] - v[1]) : u[0] + v[0];
  const y = dot < 0n ? sign * (u[0] - v[0]) : u[1] + v[1];
  const [dx, dy] = components(x, y);
  return [dx, dy] as const;
}

export function locate<R extends symbol>(
  region: Region<R>,
  at: Point<NoInfer<R>>,
) {
  const p = capturePoint(region.representation, at);
  return coverage(region.contours, p);
}

// A finite front includes its rim, even when the neighbouring face also
// owns that point. No finite region extends to an overflowing construction.
export function covers<R extends symbol>(
  region: Region<R>,
  at: Point<NoInfer<R>>,
) {
  if (!Number.isFinite(at.x) || !Number.isFinite(at.y)) return false;
  const where = locate(region, at);
  return where === "material" || where === "boundary";
}

export interface Normal<R extends symbol> {
  readonly frame: R;
  readonly x: number;
  readonly y: number;
}
function outward<R extends symbol>(frame: R, a: Place, b: Place): Normal<R> {
  return { frame, ...rightNormal(a, b) };
}

export function boundaryNormal<R extends symbol>(
  region: Region<R>,
  at: Point<NoInfer<R>>,
): Matches<Normal<R>> {
  const frame = region.representation;
  let first: RimEdge<R> | undefined;
  for (const edge of rimAt(region, at)) {
    const { start: a, end: b } = edge;
    if (!first) first = edge;
    else if (turn(first.start, first.end, a) || turn(first.start, first.end, b))
      return {
        kind: "shared",
        choices: [outward(frame, first.start, first.end), outward(frame, a, b)],
      };
  }
  return first
    ? { kind: "unique", value: outward(frame, first.start, first.end) }
    : { kind: "missing" };
}

// Keep products exact too. A compensated float sum alone loses material
// when nested contours have nearly equal areas.
function integrateArea(
  region: Region<symbol>,
  moment?: (weight: bigint, x: bigint, y: bigint, u: bigint, v: bigint) => void,
) {
  let scale = 1n;
  const loops = region.contours.map((loop) =>
    loop.map((point) => {
      const value = coordinates(point);
      scale = common(scale, value[2]);
      return value;
    }),
  );
  function lift([x, y, z]: ReturnType<typeof coordinates>) {
    const multiplier = scale / z;
    return [x * multiplier, y * multiplier] as const;
  }
  let twice = 0n;
  for (const contour of loops)
    for (const {
      start: [x, y],
      end: [u, v],
    } of edges(contour, lift)) {
      const weight = x * v - y * u;
      twice += weight;
      moment?.(weight, x, y, u, v);
    }
  return { twice, scale };
}

export function measuredArea(twice: bigint, squareScale: bigint) {
  const area = ratio(twice, 2n * squareScale);
  if (!(area > 0) || !Number.isFinite(area))
    throw new RangeError("unrepresentable area");
  return area;
}

function squareUnits({ twice, scale }: { twice: bigint; scale: bigint }) {
  return measuredArea(twice, scale ** 2n);
}

export function area(region: Region<symbol>) {
  return squareUnits(integrateArea(region));
}

function moments<R extends symbol>(region: Region<R>, polar: boolean) {
  let mx = 0n,
    my = 0n,
    second = 0n;
  const { twice, scale } = integrateArea(region, (weight, x, y, u, v) => {
    mx += weight * (x + u);
    my += weight * (y + v);
    if (polar)
      second +=
        weight * (squaredLength(x, y) + x * u + y * v + squaredLength(u, v));
  });
  const denominator = 3n * twice * scale;
  const centroid = constructed(region.representation, mx, my, denominator);
  if (!Number.isFinite(centroid.x) || !Number.isFinite(centroid.y))
    throw new RangeError("unrepresentable centroid");
  return { centroid, twice, scale, mx, my, second };
}

export function centroid<R extends symbol>(region: Region<R>) {
  return moments(region, false).centroid;
}

export function measure<R extends symbol>(region: Region<R>) {
  const values = moments(region, false);
  return { area: squareUnits(values), centroid: values.centroid };
}

// The origin moment is second / 12. Subtract area times the squared
// centroid distance on the same exact grid before returning to metres.
export function plateMass<R extends symbol>(
  region: Region<R>,
  {
    metresPerUnit: unit,
    kilogramsPerSquareMetre: density,
  }: {
    readonly metresPerUnit: number;
    readonly kilogramsPerSquareMetre: number;
  },
) {
  if (
    !Number.isFinite(unit) ||
    !Number.isFinite(density) ||
    !(unit > 0) ||
    !(density > 0)
  )
    throw RangeError("expected positive scale and density");
  const { centroid, twice, scale, mx, my, second } = moments(region, true);
  const [factor, denominator] = fraction(unit);
  const grid = scale * denominator;
  // Keep density in the exact product too. A fourth power can underflow
  // even when the actual mass and moment both fit.
  const [kg, area] = fraction(density);
  const mass = ratio(kg * twice * factor ** 2n, 2n * area * grid ** 2n);
  const inertia = ratio(
    kg * (3n * twice * second - 2n * squaredLength(mx, my)) * factor ** 4n,
    36n * area * twice * grid ** 4n,
  );
  if (
    !(
      mass > 0 &&
      inertia > 0 &&
      Number.isFinite(mass) &&
      Number.isFinite(inertia)
    )
  )
    throw RangeError("unrepresentable mass properties");
  return { mass, centroid, inertia };
}

// Rotation of a contour's starting row, winding and loop order are
// storage choices. A different selected vertex or frame is a new input.
export function compareContours(a: Region<symbol>, b: Region<symbol>) {
  if (a === b) return 0;
  const left = a.contours,
    right = b.contours;
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const x = left[i]!,
      y = right[i]!;
    for (let j = 0; j < Math.min(x.length, y.length); j++) {
      const order = compare(x[j]!, y[j]!);
      if (order) return order;
    }
    if (x.length !== y.length) return x.length - y.length;
  }
  return left.length - right.length;
}

export function sameRegion(a: Region<symbol>, b: Region<symbol>) {
  return a.representation === b.representation && compareContours(a, b) === 0;
}
