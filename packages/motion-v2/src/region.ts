import type { Point } from "./description.js";
import { capturePoint, type Selection, type Matches } from "./geometry.js";

type Place = Point<symbol>;
// A binary64 coordinate has at most 53 significant bits. Use an integer
// grid fine enough to keep all of them, down to the smallest subnormal.
function bits(n: number) {
  if (Number.isInteger(n)) return 0;
  return Math.min(1074, 53 - Math.floor(Math.log2(Math.abs(n))));
}
export function precision({ x, y }: Place) {
  return Math.max(bits(x), bits(y));
}
export function integer(n: number, shift: number) {
  const own = bits(n);
  // Scale the significand before shifting to the common grid. A single
  // floating-point multiplier cannot span the full range of exponents.
  const mantissa =
    own > 1023 ? n * 2 ** 1023 * 2 ** (own - 1023) : n * 2 ** own;
  return BigInt(mantissa) << BigInt(shift - own);
}
export function turn(a: Place, b: Place, p: Place) {
  if (a.x === b.x) return Math.sign(a.x - p.x) * Math.sign(b.y - a.y);
  if (a.y === b.y) return Math.sign(p.y - a.y) * Math.sign(b.x - a.x);
  const shift = Math.max(precision(a), precision(b), precision(p));
  const x = integer(a.x, shift),
    y = integer(a.y, shift);
  const cross =
    (integer(b.x, shift) - x) * (integer(p.y, shift) - y) -
    (integer(b.y, shift) - y) * (integer(p.x, shift) - x);
  return cross < 0n ? -1 : cross > 0n ? 1 : 0;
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

function disjoint(a: number, b: number, c: number, d: number) {
  return Math.max(a, b) < Math.min(c, d) || Math.max(c, d) < Math.min(a, b);
}

// Adjacent edges share one captured vertex. A second common point is
// an overlap, even when the shared vertex is the contour's first.
function overlaps(a: Place, b: Place, c: Place, d: Place): boolean {
  if (disjoint(a.x, b.x, c.x, d.x) || disjoint(a.y, b.y, c.y, d.y))
    return false;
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

export function* edges<P extends Place>(loop: readonly P[]) {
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
export function contains(loop: readonly Place[], p: Place) {
  let inside = false;
  for (const [a, b] of edges(loop)) {
    if (p.x > Math.max(a.x, b.x) || disjoint(a.y, b.y, p.y, p.y)) continue;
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

export function compare(a: Place, b: Place) {
  return a.y - b.y || a.x - b.x;
}

// The lowest, leftmost extreme has a convex turn on a simple loop.
// Alternate winding with depth so material is always on the left.
function orient<P extends Place>(loop: P[], loops: P[][]) {
  let pivot = 0;
  for (const [i, p] of loop.entries()) {
    const best = loop[pivot]!;
    if (compare(p, best) < 0) pivot = i;
  }
  const extreme = loop[pivot]!;
  const ccw =
    turn(loop.at(pivot - 1)!, extreme, loop[(pivot + 1) % loop.length]!) > 0;
  const outer = coverage(loops, extreme, loop) !== "material";
  if (outer !== ccw) {
    loop.reverse();
    pivot = loop.length - 1 - pivot;
  }
  return loop.slice(pivot).concat(loop.slice(0, pivot));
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
  let dx = b.x - a.x,
    dy = b.y - a.y;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    dx = b.x / 2 - a.x / 2;
    dy = b.y / 2 - a.y / 2;
  }
  const scale = Math.max(Math.abs(dx), Math.abs(dy));
  dx /= scale;
  dy /= scale;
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
      if (!between(a, b, p) || turn(a, b, p)) continue;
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

// A finite quotient can have two operands larger than Number.MAX_VALUE.
// Round once to the nearest binary64 significand, ties to even.
export function ratio(n: bigint, d: bigint): number {
  if (n < 0n) return -ratio(-n, d);
  if (!n) return 0;
  let power = Math.max(-1074, n.toString(2).length - d.toString(2).length - 52);
  if (power > 0) d <<= BigInt(power);
  else n <<= BigInt(-power);
  if (power > -1074 && n < d << 52n) {
    n *= 2n;
    power--;
  }
  const q = n / d,
    r = 2n * (n % d);
  const roundUp = r > d || (r === d && q % 2n === 1n);
  return Number(roundUp ? q + 1n : q) * 2 ** power;
}

// Keep products exact too. A compensated float sum alone loses material
// when nested contours have nearly equal areas.
function integrateArea(
  region: Region<symbol>,
  moment?: (weight: bigint, x: bigint, y: bigint) => void,
) {
  let shift = 0;
  for (const loop of region.contours)
    for (const point of loop) shift = Math.max(shift, precision(point));
  const scale = 1n << BigInt(shift);
  let twice = 0n;
  for (const contour of region.contours) {
    const last = contour.at(-1)!;
    let x = integer(last.x, shift),
      y = integer(last.y, shift);
    for (const p of contour) {
      const nextX = integer(p.x, shift),
        nextY = integer(p.y, shift);
      const weight = x * nextY - y * nextX;
      twice += weight;
      moment?.(weight, x + nextX, y + nextY);
      x = nextX;
      y = nextY;
    }
  }
  const area = ratio(twice, 2n * scale ** 2n);
  if (!(area > 0) || !Number.isFinite(area))
    throw new RangeError("unrepresentable area");
  return { area, twice, scale };
}

export function area(region: Region<symbol>) {
  return integrateArea(region).area;
}

export function measure<R extends symbol>(region: Region<R>) {
  let mx = 0n,
    my = 0n;
  const { area, twice, scale } = integrateArea(region, (weight, x, y) => {
    mx += weight * x;
    my += weight * y;
  });
  const denominator = 3n * twice * scale;
  const centroid: Point<R> = {
    frame: region.representation,
    x: ratio(mx, denominator),
    y: ratio(my, denominator),
  };
  if (!Number.isFinite(centroid.x) || !Number.isFinite(centroid.y))
    throw new RangeError("unrepresentable centroid");
  return { area, centroid };
}

// Rotation of a contour's starting row, winding and loop order are
// storage choices. A different selected vertex or frame is a new input.
export function sameRegion(a: Region<symbol>, b: Region<symbol>) {
  return (
    a.representation === b.representation &&
    a.contours.length === b.contours.length &&
    a.contours.every((loop, i) => {
      const other = b.contours[i]!;
      return (
        loop.length === other.length &&
        loop.every((p, j) => compare(p, other[j]!) === 0)
      );
    })
  );
}
