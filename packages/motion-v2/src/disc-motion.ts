import type { GrainId } from "./grains.js";
import { inUnit, type Quantity } from "./description.js";
import { captureGrainImpulse, type GrainImpulse } from "./grain-impulse.js";
import { projectPlanar } from "./disc-projection.js";
import {
  addRatios,
  compareRatios,
  fraction,
  ratio,
  subtractRatios,
  type Ratio,
} from "./binary.js";

export interface DiscContact {
  readonly radius: Quantity<"m">;
  readonly restitution: number;
}
export interface DiscImpulse extends GrainImpulse {
  readonly kind: "impact" | "support";
}
export function captureDiscImpulse(value: DiscImpulse): DiscImpulse {
  if (value.kind !== "impact" && value.kind !== "support")
    throw RangeError("invalid disc impulse");
  return Object.freeze({ ...captureGrainImpulse(value), kind: value.kind });
}
export interface ContactPolicy {
  readonly radius: number;
  readonly restitution: number;
}
export function captureContact(options: DiscContact): ContactPolicy {
  if (!options) throw TypeError("expected disc contact options");
  const radius = inUnit("m", options.radius);
  const restitution = options.restitution;
  if (
    radius <= 0 ||
    !Number.isFinite(2 * radius) ||
    !Number.isFinite(restitution) ||
    restitution < 0 ||
    restitution > 1
  )
    throw RangeError("invalid disc contact options");
  return Object.freeze({ radius, restitution });
}

export interface DiscBody {
  readonly id: GrainId;
  readonly side: 0 | 1;
  readonly number: number;
  readonly mass: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  readonly ax: number;
  readonly ay: number;
}
interface WitnessBody {
  readonly id: GrainId;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
}
interface Witness {
  readonly a: WitnessBody;
  readonly b: WitnessBody;
  readonly error: number;
  readonly settled: boolean;
}
export type Witnesses = readonly Witness[];
// A burst can request many grains at one site. The grid bounds each query
// to the neighbouring cells, and a blocked batch needs no ordinal loop.
export function discSites(diameter: number) {
  const cells = new Map<
    number,
    Map<number, Array<readonly [number, number]>>
  >();
  function cell(value: number) {
    const index = Math.floor(value / diameter);
    if (!Number.isSafeInteger(index) || Math.abs(index) >= 2 ** 50)
      throw RangeError("unresolvable disc spacing");
    return index;
  }
  return {
    add(x: number, y: number) {
      const i = cell(x),
        j = cell(y);
      if (!cells.has(i)) cells.set(i, new Map());
      const column = cells.get(i)!;
      if (!column.has(j)) column.set(j, []);
      column.get(j)!.push([x, y]);
    },
    blocked(x: number, y: number) {
      const i = cell(x),
        j = cell(y);
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (const [u, v] of cells.get(i + dx)?.get(j + dy) ?? [])
            if (Math.hypot(x - u, y - v) < diameter) return true;
      return false;
    },
  };
}
interface Contact {
  readonly a: DiscBody;
  readonly b: DiscBody;
  readonly nx: number;
  readonly ny: number;
  readonly settled: boolean;
}
interface Bounds {
  readonly body: DiscBody;
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
  readonly top: number;
}
interface DiscWork {
  axisComparisons: number;
  boundChecks: number;
  candidatePairs: number;
  sweptPairs: number;
  projectionVisits: number;
  segments: number;
}

const dot = (x: number, y: number, u: number, v: number) => x * u + y * v;
function finite(n: number) {
  if (!Number.isFinite(n)) throw RangeError("unrepresentable disc motion");
  return n;
}
function extent(p: number, v: number, a: number, t: number) {
  const end = finite(p + t * (v + (t * a) / 2));
  const turn = a ? -v / a : -1;
  const peak =
    turn > 0 && turn < t ? finite(p + turn * (v + (turn * a) / 2)) : p;
  return [Math.min(p, end, peak), Math.max(p, end, peak)] as const;
}
function bounds(
  bodies: readonly DiscBody[],
  t: number,
  radius: number,
): Bounds[] {
  return bodies.map((body) => {
    const [l, r] = extent(body.x, body.vx, body.ax, t);
    const [b, u] = extent(body.y, body.vy, body.ay, t);
    return {
      body,
      left: finite(l - radius),
      right: finite(r + radius),
      bottom: finite(b - radius),
      top: finite(u + radius),
    };
  });
}
function order(a: DiscBody, b: DiscBody) {
  return (
    a.x - b.x ||
    a.y - b.y ||
    a.vx - b.vx ||
    a.vy - b.vy ||
    a.side - b.side ||
    a.number - b.number
  );
}
// Sweep the actual quadratic bounds, including a turn inside the interval.
function candidates(
  bodies: readonly DiscBody[],
  t: number,
  radius: number,
  visit: (a: DiscBody, b: DiscBody) => void,
  work?: DiscWork,
) {
  const boxes = bounds(bodies, t, radius);
  function sweep(axis: "x" | "y") {
    const start = (b: Bounds) => (axis === "x" ? b.left : b.bottom);
    const end = (b: Bounds) => (axis === "x" ? b.right : b.top);
    const sorted = [...boxes].sort((a, b) => {
      if (work) work.axisComparisons++;
      return start(a) - start(b) || order(a.body, b.body);
    });
    const ends = boxes.map(end).sort((a, b) => {
      if (work) work.axisComparisons++;
      return a - b;
    });
    let expired = 0,
      overlaps = 0;
    for (let i = 0; i < sorted.length; i++) {
      while (expired < ends.length && ends[expired]! < start(sorted[i]!))
        expired++;
      overlaps += i - expired;
    }
    return { sorted, start, end, overlaps };
  }
  // Count projected overlaps before scanning so vertical and horizontal
  // streams of the same density have the same cost.
  const x = sweep("x"),
    y = sweep("y");
  const { sorted, start, end } = x.overlaps <= y.overlaps ? x : y;
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]!;
    for (let j = i + 1; j < sorted.length; j++) {
      if (work) work.boundChecks++;
      const b = sorted[j]!;
      if (start(b) > end(a)) break;
      if (
        b.left <= a.right &&
        a.left <= b.right &&
        b.bottom <= a.top &&
        a.bottom <= b.top
      ) {
        if (work) work.candidatePairs++;
        if (order(a.body, b.body) <= 0) visit(a.body, b.body);
        else visit(b.body, a.body);
      }
    }
  }
}
function roundoff(a: DiscBody, b: DiscBody, diameter: number) {
  const scale = Math.max(diameter, Math.hypot(b.x - a.x, b.y - a.y));
  const tolerance = 8 * Number.EPSILON * scale;
  if (tolerance > diameter * 1e-6)
    throw RangeError("unresolvable disc spacing");
  return tolerance;
}
function arrivalError(a: DiscBody, b: DiscBody, t: number, diameter: number) {
  const dx = b.x - a.x + t * (b.vx - a.vx + (t * (b.ax - a.ax)) / 2);
  const dy = b.y - a.y + t * (b.vy - a.vy + (t * (b.ay - a.ay)) / 2);
  const distance = Math.hypot(dx, dy);
  const axis = (p: number, v: number, acc: number) =>
    Math.abs(p) + Math.abs(v * t) + Math.abs((acc * t * t) / 2);
  const x = axis(a.x, a.vx, a.ax) + axis(b.x, b.vx, b.ax);
  const y = axis(a.y, a.vy, a.ay) + axis(b.y, b.vy, b.ay);
  const error = finite(
    8 *
      Number.EPSILON *
      (diameter +
        (distance ? (Math.abs(dx) * x + Math.abs(dy) * y) / distance : 0)),
  );
  if (error > diameter * 1e-6) throw RangeError("unresolvable disc spacing");
  return error;
}
function witnessIndex(witnesses: Witnesses, bodies: readonly DiscBody[]) {
  interface Velocity {
    readonly vx: number;
    readonly vy: number;
  }
  interface Pair {
    readonly first: GrainId;
    error: number;
    solved?: { readonly first: Velocity; readonly second: Velocity };
  }
  const index = new Map<GrainId, Map<GrainId, Pair>>();
  const positions = new Map(bodies.map((b) => [b.id, b]));
  let padding = 0;
  function add(a: GrainId, b: GrainId, error: number) {
    if (!index.has(a)) index.set(a, new Map());
    if (!index.has(b)) index.set(b, new Map());
    let pair = index.get(a)!.get(b);
    if (!pair) {
      pair = { first: a, error };
      index.get(a)!.set(b, pair);
      index.get(b)!.set(a, pair);
    } else pair.error = Math.max(error, pair.error);
    padding = Math.max(padding, pair.error);
  }
  function settle(a: DiscBody, b: DiscBody) {
    const pair = index.get(a.id)?.get(b.id);
    if (!pair) throw Error("missing contact witness");
    const velocity = ({ vx, vy }: DiscBody): Velocity => ({ vx, vy });
    pair.solved =
      pair.first === a.id
        ? { first: velocity(a), second: velocity(b) }
        : { first: velocity(b), second: velocity(a) };
  }
  function settled(a: DiscBody, b: DiscBody) {
    const pair = index.get(a.id)?.get(b.id);
    if (!pair?.solved) return false;
    const [first, second] =
      pair.first === a.id
        ? ([pair.solved.first, pair.solved.second] as const)
        : ([pair.solved.second, pair.solved.first] as const);
    return (
      first.vx === a.vx &&
      first.vy === a.vy &&
      second.vx === b.vx &&
      second.vy === b.vy
    );
  }
  for (const { a, b, error, settled: resting } of witnesses) {
    const first = positions.get(a.id),
      second = positions.get(b.id);
    if (
      first?.x === a.x &&
      first.y === a.y &&
      second?.x === b.x &&
      second.y === b.y
    ) {
      add(a.id, b.id, error);
      if (
        resting &&
        first.vx === a.vx &&
        first.vy === a.vy &&
        second.vx === b.vx &&
        second.vy === b.vy
      )
        settle(first, second);
    }
  }
  return {
    get: (a: DiscBody, b: DiscBody) => index.get(a.id)?.get(b.id)?.error,
    get padding() {
      return padding;
    },
    add,
    settle,
    settled,
  };
}
function touching(
  a: DiscBody,
  b: DiscBody,
  diameter: number,
  witnessed: number | undefined,
  settled = false,
) {
  const x = b.x - a.x,
    y = b.y - a.y;
  const distance = finite(Math.hypot(x, y));
  const tolerance = witnessed ?? 0;
  if (diameter - distance > tolerance) throw RangeError("overlapping discs");
  if (distance - diameter > tolerance) return undefined;
  if (!distance) throw RangeError("coincident discs");
  return {
    a,
    b,
    nx: x / distance,
    ny: y / distance,
    settled,
  } satisfies Contact;
}
export function validateDiscs(
  bodies: readonly DiscBody[],
  policy: ContactPolicy,
  witnesses: Witnesses = [],
  work?: DiscWork,
) {
  const known = witnessIndex(witnesses, bodies);
  candidates(
    bodies,
    0,
    policy.radius,
    (a, b) => {
      touching(a, b, 2 * policy.radius, known.get(a, b));
    },
    work,
  );
}

// Polynomial roots are isolated on monotone intervals, so a path which
// enters and exits between the endpoints cannot disappear from the sweep.
function roots(p: readonly number[], end: number): number[] {
  let degree = p.length - 1;
  while (degree > 0 && p[degree] === 0) degree--;
  if (degree <= 0) return [];
  const at = (t: number) => {
    let value = p[degree]!;
    for (let i = degree - 1; i >= 0; i--) value = finite(value * t + p[i]!);
    return value;
  };
  const derivative = Array.from(
    { length: degree },
    (_, i) => p[i + 1]! * (i + 1),
  );
  const knots = [0, ...roots(derivative, end), end];
  const found = new Set<number>();
  for (let i = 1; i < knots.length; i++) {
    let lo = knots[i - 1]!,
      hi = knots[i]!;
    let left = at(lo),
      right = at(hi);
    if (!left) found.add(lo);
    if (!right) found.add(hi);
    if (!left || !right || Math.sign(left) === Math.sign(right)) continue;
    for (;;) {
      const mid = lo + (hi - lo) / 2;
      if (mid === lo || mid === hi) break;
      const value = at(mid);
      if (!value) {
        lo = hi = mid;
        break;
      }
      if (Math.sign(value) === Math.sign(left)) {
        lo = mid;
        left = value;
      } else {
        hi = mid;
        right = value;
      }
    }
    found.add(hi);
  }
  return [...found].sort((a, b) => a - b);
}
function polynomial(
  x: number,
  y: number,
  u: number,
  v: number,
  h: number,
  k: number,
  diameter: number,
) {
  return [
    finite(dot(x, y, x, y) - diameter * diameter),
    finite(2 * dot(x, y, u, v)),
    finite(dot(u, v, u, v) + 2 * dot(x, y, h, k)),
    finite(2 * dot(u, v, h, k)),
    finite(dot(h, k, h, k)),
  ];
}
function encounter(
  a: DiscBody,
  b: DiscBody,
  t: number,
  diameter: number,
  known: number | undefined,
  settled: boolean,
) {
  const contact = touching(a, b, diameter, known, settled);
  if (contact && closingSpeed(contact)) return 0;
  const x = contact ? contact.nx * diameter : b.x - a.x,
    y = contact ? contact.ny * diameter : b.y - a.y;
  let u = b.vx - a.vx,
    v = b.vy - a.vy,
    h = (b.ax - a.ax) / 2,
    k = (b.ay - a.ay) / 2;
  if (contact) {
    // A witnessed contact starts on the boundary. Remove roundoff from
    // equal velocities and supported accelerations before predicting a root.
    if (contact.settled && Math.hypot(u, v) <= speedTolerance(contact))
      u = v = 0;
    const accelerationScale = Math.max(
      Math.hypot(a.ax, a.ay),
      Math.hypot(b.ax, b.ay),
      Number.MIN_VALUE,
    );
    if (Math.hypot(h, k) <= 32 * Number.EPSILON * accelerationScale) h = k = 0;
  }
  const p = polynomial(x, y, u, v, h, k, diameter);
  if (contact) {
    p[0] = 0;
    if (
      contact.settled &&
      Math.abs(normal(contact, velocityVector)) <= speedTolerance(contact)
    )
      p[1] = 0;
    const aScale = Math.max(Math.hypot(a.ax, a.ay), Math.hypot(b.ax, b.ay));
    const q2Scale = dot(u, v, u, v) + diameter * aScale;
    if (Math.abs(p[2]!) <= 64 * Number.EPSILON * q2Scale) p[2] = 0;
    const q3Scale = Math.hypot(u, v) * aScale;
    if (Math.abs(p[3]!) <= 64 * Number.EPSILON * q3Scale) p[3] = 0;
  }
  const gap = (at: number) => {
    let value = p[4]!;
    for (let i = 3; i >= 0; i--) value = finite(value * at + p[i]!);
    return value;
  };
  const distance = (at: number) =>
    Math.hypot(x + at * (u + at * h), y + at * (v + at * k));
  const slope = (at: number) =>
    contact
      ? (((4 * p[4]! * at + 3 * p[3]!) * at + 2 * p[2]!) * at + p[1]!) / 2
      : dot(
          x + at * (u + at * h),
          y + at * (v + at * k),
          u + 2 * at * h,
          v + 2 * at * k,
        );
  const critical = roots(
    p.slice(1).map((n, i) => n * (i + 1)),
    t,
  );
  const knots = [0, ...critical.filter((n) => n > 0 && n < t), t];
  for (let i = 1; i < knots.length; i++) {
    let lo = knots[i - 1]!,
      hi = knots[i]!;
    const endDistance = distance(hi);
    // A repeated root at the minimum is a graze. Inspect the geometry
    // there instead of interpreting a rounded polynomial sign as entry.
    const round = 8 * Number.EPSILON * diameter;
    if (
      contact ? gap(hi) >= -round * diameter : endDistance >= diameter - round
    ) {
      if (
        hi === t &&
        (contact
          ? Math.abs(gap(hi)) <= round * diameter
          : Math.abs(endDistance - diameter) <= round) &&
        slope(hi) < -round * Math.max(Math.hypot(u, v), Math.hypot(h, k) * t)
      )
        return hi;
      continue;
    }
    if (
      slope(hi) >= 0 &&
      (contact ? gap(lo) < -round * diameter : distance(lo) < diameter - round)
    )
      throw RangeError("unresolved disc entry");
    for (;;) {
      const mid = lo + (hi - lo) / 2;
      if (mid === lo || mid === hi) break;
      if (contact ? gap(mid) > 0 : distance(mid) > diameter) lo = mid;
      else hi = mid;
    }
    return hi;
  }
  return undefined;
}
function advance(
  bodies: readonly DiscBody[],
  t: number,
  accelerations?: ReadonlyArray<{ x: number; y: number }>,
) {
  for (const [i, b] of bodies.entries()) {
    const ax = accelerations?.[i]?.x ?? b.ax,
      ay = accelerations?.[i]?.y ?? b.ay;
    b.x = finite(b.x + t * (b.vx + (t * ax) / 2));
    b.y = finite(b.y + t * (b.vy + (t * ay) / 2));
    b.vx = finite(b.vx + t * ax);
    b.vy = finite(b.vy + t * ay);
  }
}
// Only motion that we just evaluated can justify recovering an overlap.
// A shared offset on the perpendicular axis contributes no error along the
// separation normal, and fresh authored positions still receive strict checks.
function recoverMotionRoundoff(
  bodies: readonly DiscBody[],
  before: ReadonlyMap<GrainId, DiscBody>,
  dt: number,
  radius: number,
  known: ReturnType<typeof witnessIndex>,
  work: DiscWork,
) {
  const diameter = 2 * radius;
  const scale = bodies.reduce(
    (m, b) => Math.max(m, Math.abs(b.x), Math.abs(b.y)),
    diameter,
  );
  candidates(
    bodies,
    0,
    radius + 32 * Number.EPSILON * scale,
    (a, b) => {
      const distance = Math.hypot(b.x - a.x, b.y - a.y);
      if (distance >= diameter || diameter - distance <= (known.get(a, b) ?? 0))
        return;
      const error = arrivalError(
        before.get(a.id)!,
        before.get(b.id)!,
        dt,
        diameter,
      );
      if (diameter - distance <= error) known.add(a.id, b.id, error);
    },
    work,
  );
}
function touchingSet(
  bodies: readonly DiscBody[],
  diameter: number,
  known: ReturnType<typeof witnessIndex>,
  work: DiscWork,
) {
  const result: Contact[] = [];
  const scale = bodies.reduce(
    (m, b) => Math.max(m, Math.abs(b.x), Math.abs(b.y)),
    diameter,
  );
  const padded =
    diameter / 2 + Math.max(known.padding, 64 * Number.EPSILON * scale);
  candidates(
    bodies,
    0,
    padded,
    (a, b) => {
      const c = touching(a, b, diameter, known.get(a, b), known.settled(a, b));
      if (c) result.push(c);
    },
    work,
  );
  return result.sort((a, b) => order(a.a, b.a) || order(a.b, b.b));
}
function normal(c: Contact, vector: (b: DiscBody) => { x: number; y: number }) {
  const a = vector(c.a),
    b = vector(c.b);
  return dot(b.x - a.x, b.y - a.y, c.nx, c.ny);
}
function speedTolerance(c: Contact) {
  return (
    4 *
    Number.EPSILON *
    Math.max(
      Math.abs(c.a.vx * c.nx),
      Math.abs(c.a.vy * c.ny),
      Math.abs(c.b.vx * c.nx),
      Math.abs(c.b.vy * c.ny),
      Number.MIN_VALUE,
    )
  );
}
function closingSpeed(c: Contact) {
  return normal(c, velocityVector) < -(c.settled ? speedTolerance(c) : 0);
}
// Reconstruct each value once from its original value and the net contact
// impulse. Only cancellation of actual corrections can erase a residual;
// a small independent velocity with no correction is preserved.
function corrected(
  contacts: readonly Contact[],
  input: ReadonlyMap<DiscBody, { x: number; y: number }>,
  impulses: readonly number[],
) {
  const sums = new Map<
    DiscBody,
    { x: number; y: number; ax: number; ay: number }
  >();
  for (const [i, c] of contacts.entries()) {
    const x = c.nx * impulses[i]!,
      y = c.ny * impulses[i]!;
    for (const [body, sign] of [
      [c.a, -1],
      [c.b, 1],
    ] as const) {
      const sum = sums.get(body) ?? { x: 0, y: 0, ax: 0, ay: 0 };
      sum.x += sign * x;
      sum.y += sign * y;
      sum.ax += Math.abs(x);
      sum.ay += Math.abs(y);
      sums.set(body, sum);
    }
  }
  const result = new Map(input);
  for (const [body, sum] of sums) {
    const prior = input.get(body)!;
    function component(value: number, impulse: number, magnitude: number) {
      const next = value + impulse / body.mass;
      const error =
        4 * Number.EPSILON * (Math.abs(value) + magnitude / body.mass);
      return magnitude && Math.abs(next) <= error ? 0 : next;
    }
    result.set(body, {
      x: component(prior.x, sum.x, sum.ax),
      y: component(prior.y, sum.y, sum.ay),
    });
  }
  return result;
}

function product([a, b]: Ratio, [c, d]: Ratio): Ratio {
  return [a * c, b * d];
}
function quotient([a, b]: Ratio, [c, d]: Ratio): Ratio {
  return [a * d, b * c];
}

// On a straight chain, the contact constraints order the normal
// velocities. Pool adjacent violations in the mass metric. Exact moments
// retain a small common velocity even when large opposing velocities cancel.
function projectChains(
  contacts: readonly Contact[],
  input: ReadonlyMap<DiscBody, { x: number; y: number }>,
  work?: DiscWork,
) {
  if (!contacts.length) return undefined;
  const { nx, ny } = contacts[0]!;
  const direction = (c: Contact) =>
    c.nx === nx && c.ny === ny ? 1 : c.nx === -nx && c.ny === -ny ? -1 : 0;
  if (!contacts.every(direction)) return undefined;
  const ux = fraction(nx),
    uy = fraction(ny);
  const norm = addRatios(product(ux, ux), product(uy, uy));
  const along = (v: { x: number; y: number }) =>
    addRatios(product(fraction(v.x), ux), product(fraction(v.y), uy));
  const links = new Map<
    DiscBody,
    { previous?: DiscBody; next?: DiscBody; edge?: number }
  >();
  for (const [i, c] of contacts.entries()) {
    const [low, high] = direction(c) > 0 ? [c.a, c.b] : [c.b, c.a];
    const left = links.get(low!) ?? {},
      right = links.get(high!) ?? {};
    if (left.next || right.previous) return undefined;
    left.next = high;
    left.edge = i;
    right.previous = low;
    links.set(low!, left);
    links.set(high!, right);
  }
  const values = new Map(input);
  const exact = new Map<DiscBody, { x: Ratio; y: Ratio }>();
  const impulses = contacts.map(() => 0);
  for (const [start, link] of links) {
    if (link.previous) continue;
    const chain: DiscBody[] = [];
    for (
      let body: DiscBody | undefined = start;
      body;
      body = links.get(body)?.next
    )
      chain.push(body);
    const pools: Array<{
      start: number;
      end: number;
      mass: Ratio;
      moment: Ratio;
    }> = [];
    for (const [i, body] of chain.entries()) {
      const mass = fraction(body.mass);
      pools.push({
        start: i,
        end: i + 1,
        mass,
        moment: product(mass, along(input.get(body)!)),
      });
      while (pools.length > 1) {
        if (work) work.projectionVisits++;
        const right = pools[pools.length - 1]!,
          left = pools[pools.length - 2]!;
        if (
          compareRatios(
            quotient(left.moment, left.mass),
            quotient(right.moment, right.mass),
          ) <= 0
        )
          break;
        pools.splice(pools.length - 2, 2, {
          start: left.start,
          end: right.end,
          mass: addRatios(left.mass, right.mass),
          moment: addRatios(left.moment, right.moment),
        });
      }
    }
    for (const pool of pools) {
      const mean = quotient(pool.moment, pool.mass);
      let impulse: Ratio = [0n, 1n];
      for (let i = pool.start; i < pool.end; i++) {
        if (work) work.projectionVisits++;
        const body = chain[i]!,
          original = input.get(body)!;
        const speed = along(original);
        const delta = quotient(subtractRatios(mean, speed), norm);
        const projected = {
          x: addRatios(fraction(original.x), product(ux, delta)),
          y: addRatios(fraction(original.y), product(uy, delta)),
        };
        exact.set(body, projected);
        values.set(body, {
          x: ratio(...projected.x),
          y: ratio(...projected.y),
        });
        impulse = addRatios(
          impulse,
          product(fraction(body.mass), subtractRatios(speed, mean)),
        );
        if (i + 1 < pool.end)
          impulses[links.get(body)!.edge!] = ratio(...quotient(impulse, norm));
      }
    }
  }
  return { values, impulses, exact };
}
// Project one connected set of normal constraints in the mass metric.
function projectIsland(
  contacts: readonly Contact[],
  input: ReadonlyMap<DiscBody, { x: number; y: number }>,
  offset: (c: Contact) => number = () => 0,
  work?: DiscWork,
) {
  if (contacts.every((c) => offset(c) === 0)) {
    const chains = projectChains(contacts, input, work);
    if (chains) return chains;
  }
  // A touching neighbour may carry no impulse. Solve the largest straight
  // subset first, then check every remaining constraint against its exact
  // result. Feasibility plus the subset's nonnegative impulses proves the
  // full projection; a newly loaded neighbour instead goes to the full solve.
  const directions = new Map<string, number[]>();
  for (const [i, c] of contacts.entries()) {
    if (offset(c) !== 0) continue;
    const sign = c.nx < 0 || (c.nx === 0 && c.ny < 0) ? -1 : 1;
    const key = `${sign * c.nx},${sign * c.ny}`;
    const group = directions.get(key) ?? [];
    group.push(i);
    directions.set(key, group);
  }
  const largest = [...directions.values()].reduce<number[]>(
    (a, b) => (b.length > a.length ? b : a),
    [],
  );
  if (largest.length > 1 && largest.length < contacts.length) {
    const chains = projectChains(
      largest.map((i) => contacts[i]!),
      input,
      work,
    );
    if (chains) {
      const component = (b: DiscBody, axis: "x" | "y") =>
        chains.exact.get(b)?.[axis] ?? fraction(input.get(b)![axis]);
      const feasible = contacts.every((c) => {
        const x = subtractRatios(component(c.b, "x"), component(c.a, "x"));
        const y = subtractRatios(component(c.b, "y"), component(c.a, "y"));
        return (
          addRatios(
            addRatios(product(x, fraction(c.nx)), product(y, fraction(c.ny))),
            fraction(offset(c)),
          )[0] >= 0n
        );
      });
      if (feasible) {
        const impulses = contacts.map(() => 0);
        for (const [i, edge] of largest.entries())
          impulses[edge] = chains.impulses[i]!;
        return { ...chains, impulses };
      }
    }
  }
  const planar = projectPlanar(contacts, input, offset, () => {
    if (work) work.projectionVisits++;
  });
  if (planar) return planar;
  const values = new Map([...input].map(([b, v]) => [b, { ...v }]));
  const impulses = contacts.map(() => 0);
  for (let pass = 0; pass < 10000; pass++) {
    let converged = true;
    for (const [i, c] of contacts.entries()) {
      if (work) work.projectionVisits++;
      const a = values.get(c.a)!,
        b = values.get(c.b)!;
      const bias = offset(c);
      const speed = normal(c, (body) => values.get(body)!) + bias;
      const effective = 1 / c.a.mass + 1 / c.b.mass;
      const next = Math.max(0, impulses[i]! - speed / effective);
      const delta = next - impulses[i]!;
      impulses[i] = next;
      a.x -= (delta * c.nx) / c.a.mass;
      a.y -= (delta * c.ny) / c.a.mass;
      b.x += (delta * c.nx) / c.b.mass;
      b.y += (delta * c.ny) / c.b.mass;
      const initialA = input.get(c.a)!,
        initialB = input.get(c.b)!;
      const along = (v: { x: number; y: number }) =>
        Math.max(Math.abs(v.x * c.nx), Math.abs(v.y * c.ny));
      const scale = Math.max(
        along(initialA),
        along(initialB),
        along(a),
        along(b),
        Math.abs(bias),
        Number.MIN_VALUE,
      );
      if (Math.abs(delta) * effective > 2 * Number.EPSILON * scale)
        converged = false;
    }
    if (converged)
      return {
        values: corrected(contacts, input, impulses),
        impulses,
        exact: undefined,
      };
  }
  throw RangeError("disc contact projection did not converge");
}

// Independent contact islands cannot exchange momentum. Solve each with its
// own normals and offsets, then restore the original receipt order.
function project(
  contacts: readonly Contact[],
  input: ReadonlyMap<DiscBody, { x: number; y: number }>,
  offset: (c: Contact) => number = () => 0,
  work?: DiscWork,
) {
  const adjacent = new Map<DiscBody, number[]>();
  for (const [i, c] of contacts.entries())
    for (const b of [c.a, c.b]) {
      if (!adjacent.has(b)) adjacent.set(b, []);
      adjacent.get(b)!.push(i);
    }
  const values = new Map(input);
  const exact = new Map<DiscBody, { x: Ratio; y: Ratio }>();
  const impulses = contacts.map(() => 0);
  const visited = new Set<number>();
  for (let first = 0; first < contacts.length; first++) {
    if (visited.has(first)) continue;
    const edges: number[] = [],
      bodies = new Set<DiscBody>();
    const todo = [first];
    while (todo.length) {
      const i = todo.pop()!;
      if (visited.has(i)) continue;
      visited.add(i);
      edges.push(i);
      const c = contacts[i]!;
      for (const body of [c.a, c.b]) {
        if (bodies.has(body)) continue;
        bodies.add(body);
        todo.push(...adjacent.get(body)!);
      }
    }
    edges.sort((a, b) => a - b);
    const island = projectIsland(
      edges.map((i) => contacts[i]!),
      new Map([...bodies].map((b) => [b, input.get(b)!])),
      offset,
      work,
    );
    for (const [b, v] of island.values) values.set(b, v);
    if (island.exact) for (const [b, v] of island.exact) exact.set(b, v);
    for (const [i, edge] of edges.entries())
      impulses[edge] = island.impulses[i]!;
  }
  return { values, impulses, exact };
}
function velocityVector(b: DiscBody) {
  return { x: b.vx, y: b.vy };
}
function support(
  bodies: readonly DiscBody[],
  contacts: readonly Contact[],
  work: DiscWork,
) {
  const resting = contacts.filter(
    (c) =>
      Math.abs(normal(c, velocityVector)) <=
      (c.settled ? speedTolerance(c) : 0),
  );
  if (!resting.length) return undefined;
  const curvature = (c: Contact) => {
    const u = c.b.vx - c.a.vx,
      v = c.b.vy - c.a.vy;
    const tangent = dot(-c.ny, c.nx, u, v);
    return (tangent * tangent) / Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y);
  };
  // Include every resting constraint: another reaction can load a contact
  // whose free acceleration was zero or separating.
  const initial = new Map(bodies.map((b) => [b, { x: b.ax, y: b.ay }]));
  const projected = project(resting, initial, curvature, work);
  for (const [i, c] of resting.entries()) {
    const u = c.b.vx - c.a.vx,
      v = c.b.vy - c.a.vy;
    const a = projected.values.get(c.a)!,
      b = projected.values.get(c.b)!;
    const ax = b.x - a.x,
      ay = b.y - a.y;
    const tangentV = dot(-c.ny, c.nx, u, v);
    const tangentA = dot(-c.ny, c.nx, ax, ay);
    const q2 = dot(u, v, u, v) + dot(c.b.x - c.a.x, c.b.y - c.a.y, ax, ay);
    const q3 = dot(u, v, ax, ay);
    const distance = Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y);
    const scale = Math.max(
      dot(u, v, u, v),
      distance *
        Math.max(
          Math.hypot(c.a.ax, c.a.ay),
          Math.hypot(c.b.ax, c.b.ay),
          Math.hypot(a.x, a.y),
          Math.hypot(b.x, b.y),
          Math.hypot(ax, ay),
        ),
      Number.MIN_VALUE,
    );
    const zero = 64 * Number.EPSILON * scale;
    if (q2 < -zero) throw RangeError("disc support did not converge");
    const tangentMotion = Math.abs(tangentV) > speedTolerance(c);
    const tangentAcceleration =
      Math.abs(tangentA) >
      64 *
        Number.EPSILON *
        Math.max(
          Math.hypot(c.a.ax, c.a.ay),
          Math.hypot(c.b.ax, c.b.ay),
          Math.hypot(a.x, a.y),
          Math.hypot(b.x, b.y),
          Math.hypot(ax, ay),
          Number.MIN_VALUE,
        );
    if (
      (projected.impulses[i]! >
        64 *
          Number.EPSILON *
          Math.max(c.a.mass, c.b.mass) *
          Math.max(Math.abs(ax), Math.abs(ay), Number.MIN_VALUE) ||
        (Math.abs(q2) <= zero && q3 < 0)) &&
      (tangentMotion || tangentAcceleration)
    )
      throw RangeError("rotating sustained disc contact is unsupported");
  }
  return { ...projected, contacts: resting };
}
function payment(
  c: Contact,
  j: number,
  kind: DiscImpulse["kind"],
): DiscImpulse {
  return {
    kind,
    from: c.a.id,
    to: c.b.id,
    frame: "world",
    unit: "N s",
    x: finite(c.nx * j),
    y: finite(c.ny * j),
  };
}
function impact(
  bodies: readonly DiscBody[],
  closed: readonly Contact[],
  restitution: number,
  work: DiscWork,
) {
  if (!closed.some(closingSpeed)) return [];
  const before = new Map(bodies.map((b) => [b, velocityVector(b)]));
  const compressed = project(closed, before, undefined, work);
  const rebound = new Map(
    bodies.map((b) => {
      const v = before.get(b)!,
        c = compressed.values.get(b)!;
      const exact = compressed.exact?.get(b);
      function component(axis: "x" | "y") {
        if (!exact) return c[axis] + restitution * (c[axis] - v[axis]);
        return ratio(
          ...addRatios(
            exact[axis],
            product(
              fraction(restitution),
              subtractRatios(exact[axis], fraction(v[axis])),
            ),
          ),
        );
      }
      return [
        b,
        {
          x: component("x"),
          y: component("y"),
        },
      ] as const;
    }),
  );
  const final = project(closed, rebound, undefined, work);
  const payments: DiscImpulse[] = [];
  for (const [i, c] of closed.entries()) {
    const j = (1 + restitution) * compressed.impulses[i]! + final.impulses[i]!;
    const effective = 1 / c.a.mass + 1 / c.b.mass;
    if (j > (c.settled ? speedTolerance(c) / effective : 0))
      payments.push(payment(c, j, "impact"));
  }
  for (const b of bodies) {
    const v = final.values.get(b)!;
    b.vx = finite(v.x);
    b.vy = finite(v.y);
  }
  return payments;
}
export function moveDiscs(
  bodies: readonly DiscBody[],
  seconds: number,
  policy: ContactPolicy,
  witnesses: Witnesses = [],
) {
  const diameter = 2 * policy.radius,
    known = witnessIndex(witnesses, bodies);
  const work: DiscWork = {
    axisComparisons: 0,
    boundChecks: 0,
    candidatePairs: 0,
    sweptPairs: 0,
    projectionVisits: 0,
    segments: 0,
  };
  validateDiscs(bodies, policy, witnesses, work);
  const payments: DiscImpulse[] = [];
  let remaining = seconds,
    passes = 0;
  while (true) {
    if (++passes > 10000) throw RangeError("disc encounters did not advance");
    work.segments++;
    let closed = touchingSet(bodies, diameter, known, work);
    for (const c of closed)
      known.add(
        c.a.id,
        c.b.id,
        known.get(c.a, c.b) ?? roundoff(c.a, c.b, diameter),
      );
    const impacts = impact(bodies, closed, policy.restitution, work);
    payments.push(...impacts);
    if (impacts.length)
      for (const c of closed)
        if (Math.abs(normal(c, velocityVector)) <= speedTolerance(c))
          known.settle(c.a, c.b);
    if (impacts.length)
      closed = closed.map((c) => ({ ...c, settled: known.settled(c.a, c.b) }));
    if (!remaining) break;
    const supported = support(bodies, closed, work);
    const paths = supported
      ? bodies.map((b) => {
          const a = supported.values.get(b)!;
          return { ...b, ax: a.x, ay: a.y };
        })
      : bodies;
    let first: number | undefined;
    let events: Array<readonly [DiscBody, DiscBody, number]> = [];
    const originals = new Map(bodies.map((b) => [b.id, b]));
    candidates(
      paths,
      remaining,
      policy.radius,
      (a, b) => {
        work.sweptPairs++;
        const t = encounter(
          a,
          b,
          remaining,
          diameter,
          known.get(a, b),
          known.settled(a, b),
        );
        if (t === undefined) return;
        const tolerance =
          64 * Number.EPSILON * Math.max(t, first ?? t, Number.MIN_VALUE);
        if (first === undefined || t < first - tolerance) {
          first = t;
          events = [
            [
              originals.get(a.id)!,
              originals.get(b.id)!,
              arrivalError(a, b, t, diameter),
            ],
          ];
        } else if (Math.abs(t - first) <= tolerance) {
          first = Math.min(first, t);
          events.push([
            originals.get(a.id)!,
            originals.get(b.id)!,
            arrivalError(a, b, t, diameter),
          ]);
        }
      },
      work,
    );
    const dt = first ?? remaining;
    if (dt <= 0 || (first !== undefined && remaining - dt === remaining))
      throw RangeError("disc encounter cannot advance time");
    if (supported) {
      for (const [i, c] of supported.contacts.entries()) {
        const impulse = supported.impulses[i]! * dt;
        if (impulse > 0) payments.push(payment(c, impulse, "support"));
      }
    }
    const before = new Map(paths.map((b) => [b.id, { ...b }]));
    advance(
      bodies,
      dt,
      supported && bodies.map((b) => supported.values.get(b)!),
    );
    recoverMotionRoundoff(bodies, before, dt, policy.radius, known, work);
    if (supported)
      for (const c of supported.contacts)
        if (Math.abs(normal(c, velocityVector)) <= speedTolerance(c))
          known.settle(c.a, c.b);
    remaining = first === undefined ? 0 : Math.max(0, remaining - dt);
    for (const [a, b, error] of events) {
      // The selected sweep owns this pair even if world-space addition
      // rounded the centres just outside the radius at the event.
      if (!touching(a, b, diameter, error))
        throw RangeError("unresolved disc arrival");
      known.add(a.id, b.id, error);
    }
    if (first === undefined) break;
  }
  const saved: Array<Witnesses[number]> = [];
  const snapshot = ({ id, x, y, vx, vy }: DiscBody): WitnessBody => ({
    id,
    x,
    y,
    vx,
    vy,
  });
  for (const c of touchingSet(bodies, diameter, known, work))
    saved.push({
      a: snapshot(c.a),
      b: snapshot(c.b),
      error: known.get(c.a, c.b) ?? roundoff(c.a, c.b, diameter),
      settled: known.settled(c.a, c.b),
    });
  return { payments, witnesses: saved, work };
}
