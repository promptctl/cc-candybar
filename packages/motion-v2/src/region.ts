import type { Point } from "./description.js";
import type { Selection } from "./geometry.js";

type Place = Point<symbol>;
function point<R extends symbol>(
  expected: R,
  { frame, x, y }: Point<R>,
): Point<R> {
  if (frame !== expected) throw new RangeError("foreign planar frame");
  if (!Number.isFinite(x) || !Number.isFinite(y))
    throw new RangeError("non-finite coordinate");
  return Object.freeze({ frame, x, y });
}

function turn(a: Place, b: Place, p: Place) {
  const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  if (!Number.isFinite(cross))
    throw new RangeError("unrepresentable orientation");
  return Math.sign(cross);
}
function between(a: Place, b: Place, p: Place) {
  return (
    Math.min(a.x, b.x) <= p.x &&
    p.x <= Math.max(a.x, b.x) &&
    Math.min(a.y, b.y) <= p.y &&
    p.y <= Math.max(a.y, b.y)
  );
}

function crosses(a: Place, b: Place, c: Place, d: Place) {
  const first = turn(a, b, c),
    second = turn(a, b, d),
    third = turn(c, d, a),
    fourth = turn(c, d, b);
  return (
    (!first && between(a, b, c)) ||
    (!second && between(a, b, d)) ||
    (!third && between(c, d, a)) ||
    (!fourth && between(c, d, b)) ||
    (first * second < 0 && third * fourth < 0)
  );
}

function check(loops: readonly (readonly Place[])[]) {
  if (!loops.length) throw new RangeError("empty region");
  const edges: [Place, Place][] = [];
  for (const loop of loops) {
    if (loop.length < 3) throw new RangeError("incomplete contour");
    let a = loop.at(-1)!;
    for (const b of loop) {
      if (a.x === b.x && a.y === b.y) throw new RangeError("empty edge");
      for (const [c, d] of edges) {
        if (d === a || b === c) {
          if (
            !turn(a, b, d === a ? c : d) &&
            !between(d === a ? c : d, d === a ? b : a, d === a ? a : b)
          )
            throw new RangeError("overlapping adjacent edges");
        } else if (crosses(a, b, c, d))
          throw new RangeError("intersecting contours");
      }
      edges.push([a, b]);
      a = b;
    }
  }
}

// Count crossings of a ray to the right. The half-open y range attributes
// a vertex crossing to one edge, and a tangent contributes even parity.
function contains(loop: readonly Place[], p: Place) {
  let inside = false;
  let a = loop.at(-1)!;
  for (const b of loop) {
    const side = turn(a, b, p);
    if (!side && between(a, b, p)) return "boundary";
    if (a.y > p.y !== b.y > p.y && side > 0 === b.y > a.y) inside = !inside;
    a = b;
  }
  return inside;
}

export class Region<R extends symbol> implements Selection<R, "shape"> {
  readonly domain = "shape";
  readonly #contours: ReadonlyArray<readonly Point<R>[]>;
  constructor(
    readonly representation: R,
    source: Iterable<Iterable<Point<NoInfer<R>>>>,
  ) {
    const loops = Array.from(source, (loop) =>
      Object.freeze(Array.from(loop, (p) => point(representation, p))),
    );
    check(loops);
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
  const p = point(region.representation, at);
  let depth = 0;
  for (const loop of region.contours) {
    const covered = contains(loop, p);
    if (covered === "boundary") return covered;
    if (covered) depth++;
  }
  return depth % 2 ? "material" : depth ? "void" : "exterior";
}
