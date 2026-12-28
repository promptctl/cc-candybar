import { Sum } from "./sum.js";
import { orient2d } from "robust-predicates";
import type { Point } from "./description.js";
import { capturePoint, type Selection, type Matches } from "./geometry.js";

type Place = Point<symbol>;
function signedArea2(a: Place, b: Place, p: Place) {
  // orient2d uses a downward y axis. Here counterclockwise is positive.
  const cross = -orient2d(a.x, a.y, b.x, b.y, p.x, p.y);
  if (!Number.isFinite(cross))
    throw new RangeError("unrepresentable orientation");
  return cross;
}
function turn(a: Place, b: Place, p: Place) {
  return Math.sign(signedArea2(a, b, p));
}
function between(a: Place, b: Place, p: Place) {
  return (
    Math.min(a.x, b.x) <= p.x &&
    p.x <= Math.max(a.x, b.x) &&
    Math.min(a.y, b.y) <= p.y &&
    p.y <= Math.max(a.y, b.y)
  );
}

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
  const abC = side(a, b, c),
    abD = side(a, b, d);
  if (abC === "wall" || abD === "wall") return true;
  if (abC * abD > 0) return false;
  const cdA = side(c, d, a),
    cdB = side(c, d, b);
  return cdA === "wall" || cdB === "wall" || (abC * abD < 0 && cdA * cdB < 0);
}

function* edges(loop: readonly Place[]) {
  let a = loop.at(-1)!;
  for (const b of loop) {
    yield [a, b] as const;
    a = b;
  }
}

function check(loops: ReadonlyArray<readonly Place[]>) {
  if (!loops.length) throw new RangeError("empty region");
  const seen: Array<readonly [Place, Place]> = [];
  for (const loop of loops) {
    if (loop.length < 3) throw new RangeError("incomplete contour");
    for (const edge of edges(loop)) {
      const [a, b] = edge;
      if (a.x === b.x && a.y === b.y) throw new RangeError("empty edge");
      for (const [c, d] of seen)
        if (overlaps(a, b, c, d)) throw new RangeError("intersecting contours");
      seen.push(edge);
    }
  }
}

// Count crossings of a ray to the right. The half-open y range attributes
// a vertex crossing to one edge, and a tangent contributes even parity.
function contains(loop: readonly Place[], p: Place) {
  let inside = false;
  for (const [a, b] of edges(loop)) {
    const where = side(a, b, p);
    if (where === "wall") return "boundary";
    const ascending = a.y <= p.y && b.y > p.y;
    const descending = a.y > p.y && b.y <= p.y;
    if ((ascending && where > 0) || (descending && where < 0)) inside = !inside;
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
function orient(loop: Place[], loops: Place[][]) {
  let pivot = 0;
  for (const [i, p] of loop.entries()) {
    const best = loop[pivot]!;
    if (p.y < best.y || (p.y === best.y && p.x < best.x)) pivot = i;
  }
  const extreme = loop[pivot]!;
  const ccw =
    turn(loop.at(pivot - 1)!, extreme, loop[(pivot + 1) % loop.length]!) > 0;
  const outer = coverage(loops, extreme, loop) !== "material";
  if (outer !== ccw) loop.reverse();
}

export class Region<R extends symbol> implements Selection<R, "shape"> {
  readonly domain = "shape";
  readonly #contours: ReadonlyArray<ReadonlyArray<Point<R>>>;
  constructor(
    readonly representation: R,
    source: Iterable<Iterable<Point<NoInfer<R>>>>,
  ) {
    const loops = Array.from(source, (loop) =>
      Array.from(loop, (p) => Object.freeze(capturePoint(representation, p))),
    );
    check(loops);
    for (const loop of loops) {
      orient(loop, loops);
      Object.freeze(loop);
    }
    this.#contours = Object.freeze(loops);
    Object.freeze(this);
  }
  get contours() {
    return this.#contours;
  }
}

export function locate<R extends symbol>(
  region: Region<R>,
  at: Point<NoInfer<R>>,
) {
  const p = capturePoint(region.representation, at);
  return coverage(region.contours, p);
}

export interface Normal<R extends symbol> {
  readonly frame: R;
  readonly x: number;
  readonly y: number;
}
function outward<R extends symbol>(frame: R, a: Place, b: Place): Normal<R> {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  return { frame, x: dy / length, y: -dx / length };
}

export function boundaryNormal<R extends symbol>(
  region: Region<R>,
  at: Point<NoInfer<R>>,
): Matches<Normal<R>> {
  const frame = region.representation;
  const p = capturePoint(frame, at);
  let first: readonly [Place, Place] | undefined;
  for (const loop of region.contours)
    for (const edge of edges(loop)) {
      const [a, b] = edge;
      if (side(a, b, p) !== "wall") continue;
      if (!first) first = edge;
      else if (turn(...first, a) || turn(...first, b))
        return {
          kind: "shared",
          choices: [outward(frame, ...first), outward(frame, a, b)],
        };
    }
  return first
    ? { kind: "unique", value: outward(frame, ...first) }
    : { kind: "missing" };
}

// Holes have the opposite winding, so the same signed sum accounts
// for them and for concavities. Each contour has its own local origin.
function integrateArea(
  region: Region<symbol>,
  moment?: (weight: number, o: Place, a: Place, b: Place) => void,
) {
  const twice = new Sum();
  for (const contour of region.contours) {
    const o = contour[0]!;
    for (const [a, b] of edges(contour)) {
      const weight = signedArea2(a, b, o);
      twice.add(weight);
      moment?.(weight, o, a, b);
    }
  }
  const result = twice.value / 2;
  if (!(result > 0) || !Number.isFinite(result))
    throw new RangeError("unrepresentable area");
  return result;
}

export function area(region: Region<symbol>) {
  return integrateArea(region);
}

export function measure<R extends symbol>(region: Region<R>) {
  const mx = new Sum(),
    my = new Sum();
  const area = integrateArea(region, (weight, o, a, b) => {
    // Translate each local moment separately. Folding the offset into
    // the local coordinates loses small shapes on widely spaced islands.
    mx.add(weight * (a.x - o.x + (b.x - o.x)));
    my.add(weight * (a.y - o.y + (b.y - o.y)));
    mx.add(weight * 3 * o.x);
    my.add(weight * 3 * o.y);
  });
  const centroid: Point<R> = {
    frame: region.representation,
    x: mx.value / (2 * area) / 3,
    y: my.value / (2 * area) / 3,
  };
  if (!Number.isFinite(centroid.x) || !Number.isFinite(centroid.y))
    throw new RangeError("unrepresentable first moment");
  return { area, centroid };
}
