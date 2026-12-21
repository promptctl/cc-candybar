import {
  add,
  difference,
  rotate,
  scale,
  type Box,
  type Point,
} from "./geometry.js";
import { siteAt, type BodyState } from "./loads.js";

type Pose = Pick<BodyState, "center" | "angle">;

// Intersect closed slabs in segment time. A
// stationary point already inside a refitted collector hits at time zero.
function entry(box: Box, a: Point, b: Point, pad: number) {
  let first = 0,
    last = 1;
  for (const axis of ["x", "y"] as const) {
    const low = box[axis] - pad,
      high = box[axis] + (axis === "x" ? box.width : box.height) + pad;
    const d = b[axis] - a[axis];
    if (!d) {
      if (a[axis] < low || a[axis] > high) return;
      continue;
    }
    const start = (low - a[axis]) / d,
      end = (high - a[axis]) / d;
    first = Math.max(first, Math.min(start, end));
    last = Math.min(last, Math.max(start, end));
    if (first > last) return;
  }
  return first;
}

export interface Collector {
  readonly order: number;
  readonly boxes: readonly Box[];
  readonly before: Pose;
  readonly after: Pose;
  /** Returns the actual impulse transferred to this body in N·s. */
  take(local: Point, speed: Point, mass: number): Point;
}

// [LAW:decomposition] Follow a straight flight in the moving body's
// coordinates. Over normalized time t, r(t) = R(-angle(t)) (p + t*d).
// The linear chord misses r by at most max|r''| * interval² / 8.
// Subdivide only where the expanded chord can touch a fitted span.
export function sweep(
  { before, after, boxes }: Pick<Collector, "before" | "after" | "boxes">,
  from: Point,
  to: Point,
) {
  const a = difference(from, before.center),
    b = difference(to, after.center);
  const change = after.angle - before.angle;
  const turn = Math.atan2(Math.sin(change), Math.cos(change));
  const delta = difference(b, a);
  const curve =
    2 * Math.abs(turn) * Math.hypot(delta.x, delta.y) +
    turn * turn * Math.max(Math.hypot(a.x, a.y), Math.hypot(b.x, b.y));
  if (!Number.isFinite(curve))
    throw new Error("Nonfinite solid or particle sweep");
  const tolerance = 1e-7; // metres of permitted local chord error
  function local(t: number) {
    return rotate(add(a, scale(delta, t)), -before.angle - turn * t);
  }
  function visit(
    start: number,
    end: number,
    p: Point,
    q: Point,
  ): number | undefined {
    const error = (curve * (end - start) ** 2) / 8;
    let at = Infinity;
    for (const box of boxes)
      at = Math.min(at, entry(box, p, q, error) ?? Infinity);
    if (at === Infinity) return;
    if (error <= tolerance) return start + at * (end - start);
    const mid = (start + end) / 2,
      point = local(mid);
    return visit(start, mid, p, point) ?? visit(mid, end, point, q);
  }
  const at = visit(0, 1, local(0), local(1));
  return at === undefined ? undefined : { at, local: local(at) };
}

// [LAW:composability] Perfectly inelastic collection. Equalize the two
// velocities at the struck point. The inverse mass along the tangent to
// the arm includes rotation. The collector can be translating and spinning.
export function capture(
  body: BodyState,
  local: Point,
  speed: Point,
  mass: number,
) {
  const site = siteAt(body, local);
  const u = difference(speed, site.speed);
  const { x, y } = site.arm;
  const inverse = 1 / body.mass + 1 / mass;
  const spin = (x * u.y - y * u.x) / (inverse * body.inertia + x * x + y * y);
  const impulse = {
    x: (u.x + y * spin) / inverse,
    y: (u.y - x * spin) / inverse,
  };
  return { point: site.point, impulse };
}
