import { hotMetal } from "../../../src/render/metal";
import type { Rect } from "../../../src/render/picture";
import { draws, seedByCodePoint } from "../../../src/utils/seed";

// Fitted pixels, seconds and relative mass. A support is a sprung fixture.
// The press supplies fracture work. The pickup supplies incoming matter and work.
export const floor = 158;
export const step = 1 / 120;
export const normalGravity = 1600;
const conduction = Math.exp(-1.5 * step);

export interface Site {
  readonly center: { x: number; y: number };
  // One occupied interval per raster row, in the host's coordinates.
  readonly rows: readonly Rect[];
  readonly pieces: readonly Piece[];
}

interface Piece extends Readonly<Rect> {
  readonly cx: number;
  readonly cy: number;
  readonly mass: number;
  readonly contactY: number;
  readonly retained: number;
}

// [LAW:one-source-of-truth] Clip a sheet to its actual material. The same
// scan lines give the painter the contour and the host its clearance test.
export function cut(bounds: Rect, rows: readonly Rect[], seed: number): Site {
  const random = draws(seed);
  const pieces: Piece[] = [];
  function divide(p: Rect) {
    const key = [p.x, p.y, p.w, p.h].join("/");
    const horizontal = p.w > p.h;
    const length = horizontal ? p.w : p.h;
    if (length > 13 || p.w * p.h > 17 + 120 * random("grain/" + key) ** 3) {
      const a = Math.round(length * (.34 + .32 * random("cut/" + key)));
      divide(horizontal ? { ...p, w: a } : { ...p, h: a });
      divide(horizontal ? { ...p, x: p.x + a, w: p.w - a } : { ...p, y: p.y + a, h: p.h - a });
      return;
    }
    let area = 0;
    for (let i = p.y - bounds.y; i < p.y + p.h - bounds.y; ++i) {
      const r = rows[i]!;
      area += Math.max(0, Math.min(r.x + r.w, p.x + p.w) - Math.max(r.x, p.x));
    }
    if (area === 0) return;
    const mass = area / 32;
    pieces.push({ ...p, mass, cx: p.x + p.w / 2, cy: p.y + p.h / 2,
      contactY: floor - Math.hypot(p.w, p.h) / 2,
      retained: Math.exp(-(1.32 + .76 / Math.max(.42, Math.sqrt(mass))) * step) });
  }
  divide(bounds);
  if (!pieces.length) throw Error("A support needs material");
  return { pieces, rows, center: { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 } };
}

export function overlaps(a: Site, b: Site) {
  const y = b.rows[0]!.y;
  return a.rows.some((r) => {
    const other = b.rows[r.y - y];
    return other && r.x < other.x + other.w && other.x < r.x + r.w;
  });
}

export interface Chip {
  readonly piece: Piece;
  readonly delay: number;
  state: "waiting" | "arriving" | "bonded" | "debris" | "gone";
  x: number; y: number;
  vx: number; vy: number;
  angle: number; spin: number;
  heat: number;
  ax: number; ay: number;
}

interface Pulse { at: number; impulse: number; arm: number }

export interface Support {
  readonly site: Site;
  readonly chips: Chip[];
  readonly mass: number;
  readonly inertia: number;
  angle: number; spin: number;
  readonly failure: number;
  readonly pulses: Pulse[];
  readonly seed: number;
  // Normal travel of the mount and velocity relative to the fixed rail.
  y: number; vy: number;
  loadAt?: number;
  rupture?: { time: number; work: number };
  opening?: number;
  start?: number;
}

export function mount(site: Site, seed: number, present: boolean): Support {
  const noise = draws(seed);
  const chips = site.pieces.map((piece, i): Chip => ({
    piece, delay: .44 * noise("feed/" + i) ** 2,
    state: present ? "bonded" : "waiting",
    x: piece.cx, y: piece.cy, vx: 0, vy: 0, angle: 0, spin: 0, heat: 0, ax: 0, ay: 0,
  }));
  return { site, chips, seed, pulses: [], mass: site.pieces.reduce((m, p) => m + p.mass, 0),
    inertia: site.pieces.reduce((sum, p) => sum + p.mass * ((p.cx - site.center.x) ** 2
      + (p.cy - site.center.y) ** 2 + (p.w ** 2 + p.h ** 2) / 12), 0),
    angle: 0, spin: 0, failure: 3.5 + noise("strength") * 2.4, y: 0, vy: 0 };
}

export const holds = (s: Support) => s.chips.some((p) => p.state === "bonded");
export const seated = (s: Support) => s.chips.every((p) => p.state === "bonded");
export const cold = (s: Support) => !s.vy && !s.y && !s.spin && !s.angle &&
  s.chips.every((p) => p.state === "gone" || (p.state === "bonded" && !p.heat));

// A pressure front travels along the rail, then across to other rows.
// Each individual break still propagates from its own point of contact.
export function railDistance(a: Site, b: Site) {
  return Math.abs(a.center.x - b.center.x) + 2.4 * Math.abs(a.center.y - b.center.y);
}

export function firstAlongRail<T>(items: readonly T[], siteOf: (item: T) => Site) {
  return items.reduce((a, b) => siteOf(a).center.x < siteOf(b).center.x ? a : b);
}

// [LAW:domain-language] On removal a waiting chip has never entered the
// world. An incoming one loses only its attachment. Neither is a new spark.
export function remove(supports: Support[], now: number) {
  for (const s of supports) {
    for (const p of s.chips) {
      if (p.state === "waiting") p.state = "gone";
      if (p.state === "arriving") p.state = "debris";
    }
  }
  const solid = supports.filter(holds);
  if (solid.length) firstAlongRail(solid, (s) => s.site).loadAt = now;
}

function fracture(s: Support, neighbors: Support[], time: number) {
  // Charge in the compressed layer. A share of the work heats the cut
  // and a share launches its pieces. The mount takes the reaction.
  const work = .5 * s.mass * (115 * s.y) ** 2;
  s.rupture = { time, work };
  s.vy *= -.45;
  const weights = neighbors.map((n) => Math.exp(-railDistance(s.site, n.site) / 85));
  const total = weights.reduce((a, b) => a + b, 0);
  for (const [i, n] of neighbors.entries()) {
    const gap = railDistance(s.site, n.site);
    const due = time + gap / 970;
    // Twelve percent of the work goes into a kick through the frame.
    // An off-center strike produces both translation and rotation.
    const energy = .12 * work * weights[i]! / total;
    const arm = Math.sign(s.site.center.x - n.site.center.x) * .65 * Math.sqrt(n.inertia / n.mass);
    const kick = Math.sqrt(2 * energy / (1 / n.mass + arm * arm / n.inertia));
    n.pulses.push({ at: due, impulse: -kick, arm });
  }
}

function release(s: Support, chip: Chip, i: number) {
  const draw = draws(seedByCodePoint(s.seed, "cut/" + i));
  const dx = chip.x - s.site.center.x, dy = chip.y - (s.site.center.y + s.y);
  const direction = Math.atan2(dy, dx) + (draw("spray") - .5) * 3.55;
  // A clipped sliver intercepts only part of its share of the blast.
  const share = Math.min(1, chip.piece.mass / .34) * (.12 + .74 * draw("energy"));
  const speed = Math.sqrt(2 * s.rupture!.work * share / (s.chips.length * chip.piece.mass));
  chip.state = "debris";
  chip.vx += Math.cos(direction) * speed;
  chip.vy += Math.sin(direction) * speed;
  chip.spin += (draw("spin") - .5) * speed / 6;
  chip.heat = 1;
}

// Each incoming charge is supplied from an independent cloud. From here
// on only acceleration changes the trajectory, including a mid-air release.
function supply(s: Support, p: Chip, i: number) {
  const draw = draws(seedByCodePoint(s.seed, "cloud/" + i));
  const angle = 2 * Math.PI * draw("bearing");
  const radius = 50 + 170 * draw("reach");
  p.x = s.site.center.x + radius * Math.cos(angle);
  p.y = Math.min(p.piece.contactY, s.site.center.y + radius * Math.sin(angle) * .78);
  p.vx = -135 * Math.sin(angle);
  p.vy = 135 * Math.cos(angle) - 55;
  p.angle = angle;
  p.spin = (draw("spin") - .5) * 46;
  p.state = "arriving";
  p.heat = .5;
}

function fixture(s: Support, time: number) {
  // [LAW:no-ambient-temporal-coupling] Transfer impulse at arrival on
  // the same front that starts loading the next press.
  for (let i = s.pulses.length - 1; i >= 0; i--) {
    const pulse = s.pulses[i]!;
    if (pulse.at > time) continue;
    s.pulses.splice(i, 1);
    if (s.rupture) continue;
    s.vy += pulse.impulse / s.mass;
    s.spin += pulse.impulse * pulse.arm / s.inertia;
    s.loadAt ??= pulse.at;
  }
  const loading = s.loadAt !== undefined && time >= s.loadAt && !s.rupture;
  const force = loading ? 600000 * (time - s.loadAt!) / .18 : 0;
  // The same ramp deflects a narrower, lighter body sooner.
  s.vy += (force / s.mass - 24 ** 2 * s.y - 25 * s.vy) * step;
  s.y += s.vy * step;
  if (Math.abs(s.y) < .006 && Math.abs(s.vy) < .1 && !loading) s.vy = s.y = 0;
  s.spin -= (30 ** 2 * s.angle + 31 * s.spin) * step;
  s.angle += s.spin * step;
  if (Math.abs(s.angle) < .00005 && Math.abs(s.spin) < .001) s.angle = s.spin = 0;
  return loading && s.y >= s.failure;
}

function material(s: Support, time: number) {
  const c = Math.cos(s.angle), sin = Math.sin(s.angle);
  for (const [i, p] of s.chips.entries()) {
    const { piece } = p;
    if (p.state === "waiting" && s.start !== undefined && time - s.start >= p.delay) supply(s, p, i);
    if (p.state !== "bonded") continue;
    const dx = piece.cx - s.site.center.x, dy = piece.cy - s.site.center.y;
    const x = c * dx - sin * dy, y = sin * dx + c * dy;
    p.x = s.site.center.x + x;
    p.y = s.site.center.y + s.y + y;
    p.angle = s.angle; p.spin = s.spin;
    p.vx = -y * s.spin;
    p.vy = s.vy + x * s.spin;
    if (!s.rupture) continue;
    const radius = Math.hypot(piece.cx - s.site.center.x, piece.cy - s.site.center.y);
    if (time - s.rupture.time >= radius / 1200) release(s, p, i);
  }
}

// [LAW:no-ambient-temporal-coupling] Nearby airborne chips exchange momentum. Accumulate
// equal and opposite impulses from one instant before moving either side.
export function couple(poses: Chip[]) {
  const range = 13;
  const cells = new Map<number, number[]>();
  for (const p of poses) p.ax = p.ay = 0;
  for (const [i, a] of poses.entries()) {
    const key = Math.floor(a.x / range) + Math.floor(a.y / range) * 65536;
    for (let row = -65536; row <= 65536; row += 65536) {
      for (let col = -1; col <= 1; col++) {
        const neighbors = cells.get(key + row + col);
        if (!neighbors) continue;
        for (const j of neighbors) {
          const b = poses[j]!;
          const dx = a.x - b.x, dy = a.y - b.y;
          const w = 1 - (dx * dx + dy * dy) / (range * range);
          if (w <= 0) continue;
          const reduced = 1 / (1 / a.piece.mass + 1 / b.piece.mass);
          const k = 1.6 * reduced * w * w;
          const x = (b.vx - a.vx) * k, y = (b.vy - a.vy) * k;
          a.ax += x / a.piece.mass; b.ax -= x / b.piece.mass;
          a.ay += y / a.piece.mass; b.ay -= y / b.piece.mass;
        }
      }
    }
    const bin = cells.get(key);
    if (bin) bin.push(i);
    else cells.set(key, [i]);
  }
}

// Use the shortest turn for both capture torque and alignment.
export function principalAngle(angle: number) {
  const turn = 2 * Math.PI;
  return angle - turn * Math.round(angle / turn);
}

function fly(p: Chip, s: Support, gravity: number) {
  const { piece } = p;
  const x = p.x, y = p.y;
  // Only a retired rail can tip under a fracture. Retirement releases
  // every arriving chip before that first impact can reach its support.
  const dx = piece.cx - p.x, dy = piece.cy + s.y - p.y;
  const arriving = p.state === "arriving";
  let torque = 0;
  if (arriving) {
    // A powered damped pickup with vertical preload for the chip's weight.
    const frequency = 15;
    const k = frequency ** 2, damping = 1.21 * frequency;
    p.ax += k * dx - damping * p.vx;
    p.ay += k * dy - damping * (p.vy - s.vy) - gravity;
    const angular = 31;
    torque = -(angular ** 2) * principalAngle(p.angle) - 1.8 * angular * p.spin;
  }
  p.vx += (p.ax - hotMetal.drag * p.vx) * step;
  p.vy += (gravity + p.ay - hotMetal.drag * p.vy) * step;
  p.spin += (torque - hotMetal.drag * p.spin) * step;
  p.x += p.vx * step;
  p.y += p.vy * step;
  p.angle = principalAngle(p.angle + p.spin * step);
  if (p.y >= piece.contactY) {
    p.y = piece.contactY;
    p.vy = -Math.max(0, p.vy) * hotMetal.restitution;
    const slide = -p.vy < gravity * step;
    if (slide) p.vy = 0;
    p.vx *= slide ? Math.exp(-hotMetal.slideDamping * step) : hotMetal.skid;
    p.spin *= hotMetal.skid;
  }
  if (!arriving || Math.abs(p.angle) > .19) return 0;
  // Sweep the latch across the step. Crossing one axis is not a collision.
  const sx = p.x - x, sy = p.y - y;
  const travel = sx ** 2 + sy ** 2;
  const u = travel ? Math.max(0, Math.min(1, (sx * dx + sy * dy) / travel)) : 0;
  if (Math.hypot(dx - u * sx, dy - u * sy) > 1.6) return 0;
  const impact = (p.vx ** 2 + (p.vy - s.vy) ** 2) / 200_000;
  const impulse = piece.mass * (p.vy - s.vy);
  p.state = "bonded";
  p.heat = Math.min(.7, p.heat + impact);
  p.x = piece.cx; p.y = piece.cy + s.y;
  p.angle = p.spin = p.vx = 0; p.vy = s.vy;
  return impulse;
}

// [LAW:composability] Airborne chips exchange momentum across items.
// Each item transmits the load through its own rail.
export function advance(groups: readonly Support[][], time: number, gravity: number) {
  const flying: Chip[] = [];
  for (const group of groups) {
    // Advance the whole rail before applying impacts to any neighbor.
    const hits: Support[] = [], neighbors: Support[] = [];
    for (const s of group) {
      if (fixture(s, time)) hits.push(s);
      else if (!s.rupture && holds(s)) neighbors.push(s);
    }
    for (const s of hits) fracture(s, neighbors, time);
    for (const s of group) {
      material(s, time);
      for (const p of s.chips) {
        if (p.heat) {
          // Contact adds a second route for heat into the support.
          p.heat *= p.piece.retained * (p.state === "bonded" ? conduction : 1);
          if (p.heat < .045) p.heat = 0;
        }
        if (p.state === "debris" && !p.heat) p.state = "gone";
        if (p.state === "debris" || p.state === "arriving") flying.push(p);
      }
    }
  }
  couple(flying);
  for (const group of groups) {
    for (const s of group) {
      // [LAW:no-ambient-temporal-coupling] Latches in one step all
      // see the same incoming support velocity.
      let impulse = 0;
      for (const p of s.chips) {
        if (p.state === "debris" || p.state === "arriving") impulse += fly(p, s, gravity);
      }
      s.vy += impulse / s.mass;
    }
  }
}
