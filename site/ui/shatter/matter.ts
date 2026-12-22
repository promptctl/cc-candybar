import { hotMetal } from "../../../src/render/metal";
import type { Rect } from "../../../src/render/picture";
import { draws, seedByCodePoint } from "../../../src/utils/seed";

// Distances in fitted pixels, time in seconds. The pulse, gravity and powered
// fixtures supply work. Impact and the dampers remove it.
export const floor = 158;
export const duration = 2.8;
export const step = 1 / 120;
export const normalGravity = 1600;
export const ignition = .21;

export interface Patch extends Readonly<Rect> {
  readonly section: number;
}

// [LAW:decomposition] A measured footprint carries no letters, colors or clock.
// Cut through paper and joins alike. Keep the contours of the two outside caps.
export function cut(spans: readonly Patch[], seed: number, area: (patch: Patch) => number) {
  const random = draws(seed);
  const pieces: Piece[] = [];
  function divide(p: Patch) {
    const key = [p.x, p.y, p.w, p.h].join("/");
    const horizontal = p.w > p.h;
    const length = horizontal ? p.w : p.h;
    if (length > 10 || p.w * p.h > 30 + 56 * random("grain/" + key)) {
      const a = Math.round(length * (.36 + .28 * random("cut/" + key)));
      divide(horizontal ? { ...p, w: a } : { ...p, h: a });
      divide(horizontal ? { ...p, x: p.x + a, w: p.w - a } : { ...p, y: p.y + a, h: p.h - a });
      return;
    }
    const mass = area(p) / 36;
    if (mass > 0) pieces.push({ ...p, mass, contactY: floor - Math.hypot(p.w, p.h) / 2, cx: p.x + p.w / 2, cy: p.y + p.h / 2 });
  }
  spans.forEach(divide);
  return pieces;
}

interface Piece extends Patch {
  readonly cx: number;
  readonly cy: number;
  readonly mass: number;
  readonly contactY: number;
}

export interface Pose {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  spin: number;
  heat: number;
  state: "bonded" | "loose" | "captured";
  face: number;
}

function rest({ cx, cy }: Piece, face: number): Pose {
  return { x: cx, y: cy, vx: 0, vy: 0, angle: 0, spin: 0, heat: 0, state: "bonded", face };
}

// [LAW:one-source-of-truth] A wave travels through both rows from the same
// strike. The return field sweeps more slowly and its reach varies locally.
function pulse(pieces: Piece[], width: number, height: number, seed: number) {
  const starts: number[] = [];
  const events = pieces.map(({ cx, cy, mass, section }, i) => {
    const draw = draws(seedByCodePoint(seed, "pulse/" + i));
    const dx = cx - width / 2, dy = cy - height / 2;
    const r = Math.hypot(dx, dy);
    const hit = ignition + r / (width * .68);
    const capture = hit + .19 + .21 * r / width + .41 * draw("delay") ** 2;
    starts[section] = Math.min(starts[section] ?? Infinity, capture);
    // A finite energy packet per fracture. Lighter splinters carry it faster.
    const energy = (120 + 460 * draw("work") ** .7) ** 2 / 2;
    const speed = Math.sqrt(2 * energy / Math.max(.36, mass));
    const angle = Math.atan2(dy, dx) + (draw("spray") - .5) * 4.45;
    return {
      hit, tick: Math.ceil(hit / step), capture,
      vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 108,
      spin: (draw("spin") - .5) * speed / 6,
      retained: Math.exp(-(2 + 1.2 / Math.max(.5, Math.sqrt(mass))) * step),
    };
  });
  return { starts, events };
}

type PulseEvent = ReturnType<typeof pulse>["events"][number];

// [LAW:no-ambient-temporal-coupling] Nearby airborne chips exchange momentum. Accumulate
// equal and opposite impulses from one instant before moving either side.
function couple(pieces: Piece[], poses: Pose[], fx: Float64Array, fy: Float64Array) {
  const range = 13;
  const cells = new Map<number, number[]>();
  fx.fill(0);
  fy.fill(0);
  for (const [i, a] of poses.entries()) {
    if (a.state === "bonded") continue;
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
          const reduced = 1 / (1 / pieces[i]!.mass + 1 / pieces[j]!.mass);
          const k = 1.6 * reduced * w * w;
          const x = (b.vx - a.vx) * k, y = (b.vy - a.vy) * k;
          fx[i]! += x; fx[j]! -= x;
          fy[i]! += y; fy[j]! -= y;
        }
      }
    }
    const bin = cells.get(key);
    if (bin) bin.push(i);
    else cells.set(key, [i]);
  }
}

// [LAW:one-source-of-truth] Both capture and the renderer see the signed
// shortest turn. A full rotation changes neither the tilt nor the torque.
export function principalAngle(angle: number) {
  const turn = 2 * Math.PI;
  return angle - turn * Math.round(angle / turn);
}

function advance(p: Pose, piece: Piece, e: PulseEvent, field: {tick: number; face: number; gravity: number},
  ax: number, ay: number) {
  const { tick, face, gravity } = field;
  if (tick === e.tick) {
    p.state = "loose";
    p.vx += e.vx;
    p.vy += e.vy;
    p.spin += e.spin;
    p.heat = 1;
  }
  p.heat *= e.retained;
  if (p.heat < .045) p.heat = 0;
  if (p.state === "bonded") return;
  if (tick * step >= e.capture) {
    p.state = "captured";
    p.face = face;
  }
  const dx = piece.cx - p.x, dy = piece.cy - p.y;
  let torque = 0;
  if (p.state === "captured") {
    // An underdamped fixture pulls from the current pose, including through
    // a second strike. Its vertical preload supports the piece's weight.
    const frequency = 16;
    const k = frequency ** 2, damping = 1.22 * frequency;
    ax += k * dx - damping * p.vx;
    ay += k * dy - damping * p.vy - gravity;
    // The rotational spring aligns the face before the catch closes.
    const angular = 31;
    torque = -(angular ** 2) * p.angle - 1.8 * angular * p.spin;
  }
  p.vx += (ax - hotMetal.drag * p.vx) * step;
  p.vy += (gravity + ay - hotMetal.drag * p.vy) * step;
  p.spin += (torque - hotMetal.drag * p.spin) * step;
  p.x += p.vx * step;
  p.y += p.vy * step;
  p.angle = principalAngle(p.angle + p.spin * step);
  const base = piece.contactY;
  if (p.y >= base) {
    p.y = base;
    p.vy = -Math.max(0, p.vy) * hotMetal.restitution;
    const slide = -p.vy < gravity * step;
    if (slide) p.vy = 0;
    p.vx *= slide ? Math.exp(-hotMetal.slideDamping * step) : hotMetal.skid;
    p.spin *= hotMetal.skid;
  }
  if (p.state !== "captured" || Math.abs(p.angle) > .19) return;
  // Sweep the latch across this step. Passing the anchor along one axis
  // alone must not teleport a chip which missed to the side.
  const sx = p.x - (piece.cx - dx), sy = p.y - (piece.cy - dy);
  const travel = sx ** 2 + sy ** 2;
  const u = travel ? Math.max(0, Math.min(1, (sx * dx + sy * dy) / travel)) : 0;
  if (Math.hypot(dx - u * sx, dy - u * sy) <= 1.6) {
    const impact = (p.vx ** 2 + p.vy ** 2) / 200_000;
    const heat = Math.min(.68, p.heat + impact);
    Object.assign(p, rest(piece, p.face), { heat });
  }
}

// [LAW:no-ambient-temporal-coupling] Rewind reconstructs from the state at
// the last pulse. Pausing, seeking and the display's refresh rate never
// introduce a fractional extra step.
export function world(pieces: Piece[], width: number, height: number, seed: number, acceleration = normalGravity) {
  let origin = pieces.map((p) => rest(p, 0));
  let poses = origin.map((p) => ({ ...p }));
  let wave = pulse(pieces, width, height, seed);
  const fx = new Float64Array(pieces.length), fy = new Float64Array(pieces.length);
  let tick = 0, face = 1;
  let previous: (number | undefined)[][] = [[], []];
  // A new pulse must not finish the current inscription. Keep each face's
  // start times until the next field actually reaches that section.
  function startOf(side: number, section: number) {
    const start = wave.starts[section]!;
    return side === face && tick * step >= start ? start : previous[side]![section];
  }
  let gravity = acceleration;
  const changes = new Map<number, number>();
  let initialGravity = gravity;
  // Borrowed until the next seek. Only a new pulse takes an owned snapshot.
  function seek(seconds: number): readonly Readonly<Pose>[] {
    const end = Math.round(seconds / step);
    if (end < tick) {
      tick = 0;
      poses = origin.map((p) => ({ ...p }));
      gravity = initialGravity;
    }
    while (tick < end) {
      gravity = changes.get(tick) ?? gravity;
      couple(pieces, poses, fx, fy);
      const field = { tick: ++tick, face, gravity };
      for (let i = 0; i < pieces.length; i++) {
        const p = pieces[i]!;
        const e = wave.events[i]!;
        const mass = pieces[i]!.mass;
        advance(poses[i]!, p, e, field, fx[i]! / mass, fy[i]! / mass);
      }
    }
    gravity = changes.get(tick) ?? gravity;
    return poses;
  }
  return {
    seek, pieces,
    get gravity() { return gravity; },
    get wave() { return wave; },
    startOf,
    get time() { return tick * step; },
    setGravity(value: number) {
      for (const at of changes.keys()) if (at > tick) changes.delete(at);
      changes.set(tick, value);
      gravity = value;
    },
    strike(nextSeed: number) {
      origin = poses.map((p) => ({ ...p }));
      previous = previous.map((_, side) =>
        wave.starts.map((_, section) => {
          const start = startOf(side, section);
          return start === undefined ? undefined : start - tick * step;
        }));
      // A fresh strike on a paused start (including reduced motion)
      // must still reach the other face. Only reverse an arrival we saw.
      if (poses.some((p) => p.face === face)) face = 1 - face;
      tick = 0;
      initialGravity = gravity;
      changes.clear();
      wave = pulse(pieces, width, height, nextSeed);
    },
  };
}

export type World = ReturnType<typeof world>;
