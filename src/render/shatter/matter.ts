import { hotMetal } from "../metal.js";
import type { Rect } from "../picture.js";
import { draws, seedByCodePoint } from "../../utils/seed.js";
import { defaultScramble, type Lettering } from "./lettering.js";

// Fitted pixels, seconds and relative mass. A support is a sprung fixture.
// The press supplies fracture work. The pickup supplies incoming matter and work.
export const floor = 158;
export const step = 1 / 120;
export const tickAt = (seconds: number) => Math.round(seconds / step);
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
export function cut(
  bounds: Rect,
  rows: readonly Rect[],
  seed: number,
  count = 0,
): Site {
  if (!Number.isInteger(count) || count < 0)
    throw Error("Piece count must be a nonnegative integer");
  const random = draws(seed);
  const pieces: Piece[] = [];
  const key = (p: Rect) => [p.x, p.y, p.w, p.h].join("/");
  function split(p: Rect) {
    const { x, y, w, h } = p;
    const a = Math.round(
      Math.max(w, h) * (0.34 + 0.32 * random("cut/" + key(p))),
    );
    add(w > h ? { x, y, w: a, h } : { x, y, w, h: a });
    add(w > h ? { x: x + a, y, w: w - a, h } : { x, y: y + a, w, h: h - a });
  }
  function add(p: Rect) {
    if (
      !count &&
      (Math.max(p.w, p.h) > 13 ||
        p.w * p.h > 17 + 120 * random("grain/" + key(p)) ** 3)
    )
      return split(p);
    let area = 0;
    for (let i = p.y - bounds.y; i < p.y + p.h - bounds.y; ++i) {
      const r = rows[i]!;
      area += Math.max(0, Math.min(r.x + r.w, p.x + p.w) - Math.max(r.x, p.x));
    }
    if (area === 0) return;
    const mass = area / 32;
    pieces.push({
      ...p,
      mass,
      cx: p.x + p.w / 2,
      cy: p.y + p.h / 2,
      contactY: floor - Math.hypot(p.w, p.h) / 2,
      retained: Math.exp(
        -(1.32 + 0.76 / Math.max(0.42, Math.sqrt(mass))) * step,
      ),
    });
  }
  add(bounds);
  if (!pieces.length) throw Error("A support needs material");
  // [LAW:one-source-of-truth] A cut through a transparent corner adds
  // just one occupied child. Refine until the actual count is reached.
  while (pieces.length < count) {
    let largest = -1;
    for (const [i, p] of pieces.entries()) {
      if (
        (p.w > 1 || p.h > 1) &&
        (largest < 0 || p.mass > pieces[largest]!.mass)
      )
        largest = i;
    }
    // A high target or an overshooting count can reach the raster limit.
    if (largest < 0) break;
    split(pieces[largest]!);
    // The other chips keep their indices, hence their seeded launch draws.
    pieces[largest] = pieces.pop()!;
  }
  return {
    pieces,
    rows,
    center: { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 },
  };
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
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  spin: number;
  heat: number;
  ax: number;
  ay: number;
}

// A scheduled operation samples its settings once per fitted support.
// The delay is in seconds from this operation's start.
export type Wave<T> = (index: number, base: T) => T & { delay: number };
export interface Blast {
  readonly speed: number;
  readonly energy: number;
  readonly travel: number;
}
export type Cloud = Pick<Blast, "travel" | "energy">;
export type ExitWave = Wave<
  Blast & { effect?: ShatterEffect; ink?: Lettering }
>;
type Press = { at: number; blast: Blast; ink?: Lettering } & (
  | { kind: "timed" }
  | { kind: "effect"; motion: ExitMotion }
  | { kind: "impact"; impulse: number; arm: number }
);

export const exitDurations = {
  burn: { clear: 0.46, seconds: 1.18 },
  teleport: { clear: 0.41, seconds: 0.52 },
  smoke: { clear: 0.44, seconds: 0.68 },
  scan: { clear: 0.58, seconds: 0.58 },
} as const;
export const entryDurations = {
  burn: { seconds: 0.72 },
  teleport: { seconds: 0.5 },
  smoke: { seconds: 0.68 },
  scan: { seconds: 0.58 },
} as const satisfies Record<keyof typeof exitDurations, { seconds: number }>;
export type ShatterEffect = "shatter" | "scramble" | keyof typeof exitDurations;
export type AssembleEffect =
  | "assemble"
  | "scramble"
  | keyof typeof entryDurations;

// A surface can release its space before the last wisps or beam disappear.
// The schedule, stage and shader share these integer boundaries.
function duration(seconds: number, speed: number) {
  return Math.max(1, tickAt(seconds / speed));
}
export function exitMotion(
  effect: ShatterEffect,
  start: number,
  speed: number,
  ink = defaultScramble,
) {
  if (effect === "shatter") return;
  if (effect === "scramble") {
    const end = start + duration(ink.seconds + ink.hold, speed);
    return { phase: "exit", effect, start, clear: end, end } as const;
  }
  const { clear, seconds } = exitDurations[effect];
  return {
    phase: "exit",
    effect,
    start,
    clear: start + duration(clear, speed),
    end: start + duration(seconds, speed),
  } as const;
}
type ExitMotion = NonNullable<ReturnType<typeof exitMotion>>;
export function entryMotion(
  effect: AssembleEffect,
  start: number,
  speed: number,
) {
  if (effect === "assemble" || effect === "scramble") return;
  return {
    phase: "entry",
    effect,
    start,
    end: start + duration(entryDurations[effect].seconds, speed),
  } as const;
}
export type SurfaceMotion =
  | ExitMotion
  | NonNullable<ReturnType<typeof entryMotion>>;

// Scheduled presses take the same stroke time across different masses.
// A free-running rail instead transmits the impact to its next neighbor.
const strokeTicks = tickAt(0.1);
const frontSpeed = (speed: number) => 1200 * speed;
const releaseTicks = (radius: number, front: number) =>
  Math.ceil(radius / (front * step));
export const breakTick = (startTick: number) => startTick + strokeTicks;
export function clearTick(site: Site, startTick: number, speed: number) {
  // A single piece can leave well before a front reaches the bounding box.
  let farthest = 0;
  for (const p of site.pieces)
    farthest = Math.max(
      farthest,
      Math.hypot(p.cx - site.center.x, p.cy - site.center.y),
    );
  return breakTick(startTick) + releaseTicks(farthest, frontSpeed(speed));
}

export interface Support {
  readonly site: Site;
  readonly chips: Chip[];
  readonly carrier: { mass: number; inertia: number };
  angle: number;
  spin: number;
  readonly failure: number;
  readonly pickupSpeed: number;
  readonly cloud: Cloud;
  readonly pickup: (
    p: Chip,
    dx: number,
    dy: number,
    railVelocity: number,
    gravity: number,
  ) => void;
  next?: Support;
  press?: Press;
  readonly seed: number;
  // Normal travel of the mount and velocity relative to the fixed rail.
  y: number;
  vy: number;
  rupture?: {
    time: number;
    workPerChip: number;
    frontSpeed: number;
    blast: Blast;
  };
  opening?: number;
  arrival?: {
    readonly start: number;
    seatedAt?: number;
    motion?: ReturnType<typeof entryMotion>;
  };
}

export function activeMotion(s: Support) {
  if (s.press) return s.press.kind === "effect" ? s.press.motion : undefined;
  return s.arrival?.seatedAt === undefined ? s.arrival?.motion : undefined;
}

export function mount(
  site: Site,
  seed: number,
  present: boolean,
  pickupSpeed: number,
  cloud: Cloud = { travel: 1, energy: 1 },
): Support {
  const noise = draws(seed);
  const chips = site.pieces.map(
    (piece, i): Chip => ({
      piece,
      delay: (0.44 / pickupSpeed) * noise("feed/" + i) ** 2,
      state: present ? "bonded" : "waiting",
      x: piece.cx,
      y: piece.cy,
      vx: 0,
      vy: 0,
      angle: 0,
      spin: 0,
      heat: 0,
      ax: 0,
      ay: 0,
    }),
  );
  // The unloaded carrier weighs a quarter of a complete panel and spans
  // its width. Only attached chips contribute additional mass or inertia.
  const panel = load(site, chips);
  const carrier = { mass: panel.mass / 4, inertia: panel.inertia / 4 };
  return {
    site,
    chips,
    seed,
    carrier,
    cloud,
    pickupSpeed,
    pickup: pickup(pickupSpeed),
    angle: 0,
    spin: 0,
    failure: 3.5 + noise("strength") * 2.4,
    y: 0,
    vy: 0,
  };
}

function load(site: Site, chips: readonly Chip[]) {
  let mass = 0,
    inertia = 0;
  for (const { piece: p } of chips) {
    mass += p.mass;
    inertia +=
      p.mass *
      ((p.cx - site.center.x) ** 2 +
        (p.cy - site.center.y) ** 2 +
        (p.w ** 2 + p.h ** 2) / 12);
  }
  return { mass, inertia };
}

// [LAW:one-source-of-truth] Partial assembly changes both the work
// available to a rupture and the support's response to incoming momentum.
export function attached(s: Support) {
  const chips = s.chips.filter((p) => p.state === "bonded");
  const panel = load(s.site, chips);
  return {
    count: chips.length,
    payload: panel.mass,
    mass: s.carrier.mass + panel.mass,
    inertia: s.carrier.inertia + panel.inertia,
  };
}

export const holds = (s: Support) => s.chips.some((p) => p.state === "bonded");
export const seated = (s: Support) =>
  s.chips.every((p) => p.state === "bonded");
export const cold = (s: Support) =>
  !s.vy &&
  !s.y &&
  !s.spin &&
  !s.angle &&
  s.chips.every((p) => p.state === "gone" || (p.state === "bonded" && !p.heat));

// Travel across rails takes longer than travel along a rail.
// Each individual break still propagates from its own point of contact.
export function railDistance(a: Site, b: Site) {
  return (
    Math.abs(a.center.x - b.center.x) + 2.4 * Math.abs(a.center.y - b.center.y)
  );
}

export function firstAlongRail<T>(
  items: readonly T[],
  siteOf: (item: T) => Site,
) {
  return items.reduce((a, b) =>
    siteOf(a).center.x < siteOf(b).center.x ? a : b,
  );
}

// [LAW:domain-language] On removal a waiting chip has never entered the
// world. An incoming one loses only its attachment. Neither is a new spark.
export function remove(
  supports: Support[],
  now: number,
  blast: Blast,
  wave?: ExitWave,
  effect: ShatterEffect = "shatter",
) {
  for (const [index, s] of supports.entries()) {
    // An interrupted reveal can no longer seat material on this layer.
    if (s.arrival?.motion && s.arrival.seatedAt === undefined)
      s.arrival = undefined;
    for (const p of s.chips) {
      if (p.state === "waiting") p.state = "gone";
      if (p.state === "arriving") p.state = "debris";
    }
    if (wave && holds(s)) {
      const hit = wave(index, blast);
      const at = now + hit.delay;
      const chosen = hit.effect ?? effect;
      const ink =
        hit.ink ?? (chosen === "scramble" ? defaultScramble : undefined);
      const motion = exitMotion(chosen, tickAt(at), hit.speed, ink);
      s.press = motion
        ? { kind: "effect", at, blast: hit, motion, ink }
        : { kind: "timed", at, blast: hit, ink };
    }
  }
  if (wave) return;
  // [LAW:domain-language] Each break trips the next press on its rail.
  // A lighter neighbor cannot overtake a resisting one. The host can
  // deliver the same controls in any key order.
  const solid = supports
    .filter(holds)
    .sort((a, b) => a.site.center.x - b.site.center.x);
  const rightmost = new Map<number, Support>();
  for (const s of solid) {
    const row = s.site.center.y;
    const prev = rightmost.get(row);
    if (prev) prev.next = s;
    else {
      const distance = railDistance(solid[0]!.site, s.site);
      s.press = {
        kind: "impact",
        at: now + distance / (970 * blast.speed),
        blast,
        impulse: 0,
        arm: 0,
      };
    }
    rightmost.set(row, s);
  }
}

function fracture(s: Support, { blast }: Press, time: number) {
  const { payload, count } = attached(s);
  const work = 0.5 * payload * (115 * s.y) ** 2 * Math.abs(blast.energy);
  s.rupture = {
    time,
    workPerChip: work / count,
    frontSpeed: frontSpeed(blast.speed),
    blast,
  };
  s.vy *= -0.45;
  const n = s.next;
  if (!n) return;
  // The front reaches the arrow tip before the next press can engage.
  // An eccentric strike transmits eight percent of the stored work.
  const distance =
    Math.max(...s.site.rows.map((row) => row.x + row.w)) - s.site.center.x;
  const { mass, inertia } = attached(n);
  const arm = -0.65 * Math.sqrt(inertia / mass);
  const impulse = -Math.sqrt(
    (2 * 0.08 * work) / (1 / mass + (arm * arm) / inertia),
  );
  n.press = {
    kind: "impact",
    at: time + distance / s.rupture.frontSpeed,
    blast,
    impulse,
    arm,
  };
}

function release(
  s: Support,
  chip: Chip,
  i: number,
  kick: number,
  travel: number,
) {
  const draw = draws(seedByCodePoint(s.seed, "cut/" + i));
  const dx = chip.x - s.site.center.x,
    dy = chip.y - (s.site.center.y + s.y);
  // An intact segment has no outward bearing. Let its seed choose one.
  const direction =
    dx || dy
      ? Math.atan2(dy, dx) + (draw("spray") - 0.5) * 3.55
      : draw("spray") * 2 * Math.PI;
  // A clipped sliver intercepts only part of its share of the blast.
  const share =
    Math.min(1, chip.piece.mass / 0.34) * (0.12 + 0.74 * draw("energy"));
  // Crossing zero reverses the kick. Its magnitude still comes from
  // nonnegative work so an overshooting falloff can pull pieces inward.
  const speed =
    Math.sign(kick) * Math.sqrt((2 * Math.abs(kick) * share) / chip.piece.mass);
  chip.state = "debris";
  // Travel scales the outward throw alone. The burst still sets the
  // tumble, and gravity and floor impacts act on the resulting flight.
  chip.vx += Math.cos(direction) * speed * travel;
  chip.vy += Math.sin(direction) * speed * travel;
  chip.spin += ((draw("spin") - 0.5) * speed) / 6;
  chip.heat = 1;
}

// Each incoming charge is supplied from an independent cloud. From here
// on only acceleration changes the trajectory, including a mid-air release.
function supply(s: Support, p: Chip, i: number) {
  const draw = draws(seedByCodePoint(s.seed, "cloud/" + i));
  const angle = 2 * Math.PI * draw("bearing");
  const radius = 50 + 170 * draw("reach");
  // Travel scales each chip's offset from its own landing spot. Initial
  // energy drives drift and tumble independently of the pickup spring.
  const { travel, energy } = s.cloud;
  const speed = Math.sign(energy) * Math.sqrt(Math.abs(energy));
  const x = s.site.center.x + radius * Math.cos(angle);
  const y = s.site.center.y + radius * Math.sin(angle) * 0.78;
  p.x = p.piece.cx + travel * (x - p.piece.cx);
  p.y = Math.min(p.piece.contactY, p.piece.cy + travel * (y - p.piece.cy));
  p.vx = -135 * Math.sin(angle) * speed;
  p.vy = (135 * Math.cos(angle) - 55) * speed;
  p.angle = angle;
  p.spin = (draw("spin") - 0.5) * 46 * speed;
  p.state = "arriving";
  p.heat = 0.5;
}

function fixture(s: Support, time: number) {
  // [LAW:no-ambient-temporal-coupling] Transfer impulse at arrival on
  // the same front that starts loading the next press.
  const press = s.press;
  if (press?.kind === "timed" && !s.rupture) {
    // A linearly increasing force gives a cubic compression stroke.
    const remaining = breakTick(tickAt(press.at)) - tickAt(time);
    if (remaining >= strokeTicks) return;
    const y = s.failure * (1 - remaining / strokeTicks) ** 3;
    s.vy = (y - s.y) / step;
    s.y = y;
    if (remaining === 0) fracture(s, press, time);
    return;
  }
  const loading = press?.kind === "impact" && time >= press.at && !s.rupture;
  let drive = 0;
  if (loading) {
    const { mass, inertia } = attached(s);
    s.vy += press.impulse / mass;
    s.spin += (press.impulse * press.arm) / inertia;
    press.impulse = 0;
    if (time > press.at)
      drive = (750000 * press.blast.speed * (time - press.at)) / (0.18 * mass);
  }
  // The same ramp deflects a narrower, lighter body sooner.
  s.vy += (drive - 24 ** 2 * s.y - 25 * s.vy) * step;
  // A press that traverses its entire stroke in one tick breaks the
  // support on that tick. It cannot keep applying force past failure.
  if (loading && s.vy * step > s.failure && s.y + s.vy * step >= s.failure) {
    s.vy = (s.failure - s.y) / step;
    s.y = s.failure;
  } else s.y += s.vy * step;
  if (Math.abs(s.y) < 0.006 && Math.abs(s.vy) < 0.1 && !loading) s.vy = s.y = 0;
  s.spin -= (30 ** 2 * s.angle + 31 * s.spin) * step;
  s.angle += s.spin * step;
  if (Math.abs(s.angle) < 0.00005 && Math.abs(s.spin) < 0.001)
    s.angle = s.spin = 0;
  if (loading && s.y >= s.failure) fracture(s, press, time);
}

function material(s: Support, time: number) {
  const c = Math.cos(s.angle),
    sin = Math.sin(s.angle);
  for (const [i, p] of s.chips.entries()) {
    const { piece } = p;
    if (p.state === "waiting" && s.arrival && time - s.arrival.start >= p.delay)
      supply(s, p, i);
    if (p.state !== "bonded") continue;
    const dx = piece.cx - s.site.center.x,
      dy = piece.cy - s.site.center.y;
    const x = c * dx - sin * dy,
      y = sin * dx + c * dy;
    p.x = s.site.center.x + x;
    p.y = s.site.center.y + s.y + y;
    p.angle = s.angle;
    p.spin = s.spin;
    p.vx = -y * s.spin;
    p.vy = s.vy + x * s.spin;
    if (!s.rupture) continue;
    const radius = Math.hypot(
      piece.cx - s.site.center.x,
      piece.cy - s.site.center.y,
    );
    const { time: start, frontSpeed, workPerChip, blast } = s.rupture;
    if (tickAt(time) - tickAt(start) < releaseTicks(radius, frontSpeed))
      continue;
    release(s, p, i, Math.sign(blast.energy) * workPerChip, blast.travel);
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
          const dx = a.x - b.x,
            dy = a.y - b.y;
          const w = 1 - (dx * dx + dy * dy) / (range * range);
          if (w <= 0) continue;
          const reduced = 1 / (1 / a.piece.mass + 1 / b.piece.mass);
          const k = 1.6 * reduced * w * w;
          const x = (b.vx - a.vx) * k,
            y = (b.vy - a.vy) * k;
          a.ax += x / a.piece.mass;
          b.ax -= x / b.piece.mass;
          a.ay += y / a.piece.mass;
          b.ay -= y / b.piece.mass;
        }
      }
    }
    const bin = cells.get(key);
    if (bin) bin.push(i);
    else cells.set(key, [i]);
  }
}

// [LAW:one-source-of-truth] Capture torque and the latch both use the shortest turn.
export function principalAngle(angle: number) {
  const turn = 2 * Math.PI;
  return angle - turn * Math.round(angle / turn);
}

// A stiff pickup can complete several oscillations within a tick.
// Solve the damped spring once per mount and reuse its transition
// coefficients for each chip. One tick costs the same at any speed.
function spring(frequency: number, damping: number) {
  const decay = (damping + hotMetal.drag) / 2;
  const envelope = Math.exp(-decay * step);
  if (!envelope) return { travel: 1, drift: 0, kick: 0, retain: 0 };
  const w = Math.sqrt(frequency ** 2 - decay ** 2);
  const drift = (envelope * Math.sin(w * step)) / w;
  const c = envelope * Math.cos(w * step);
  return {
    travel: 1 - c - decay * drift,
    drift,
    kick: frequency ** 2 * drift,
    retain: c - decay * drift,
  };
}

function integrate(p: Chip, gravity: number, torque: number, dt = step) {
  p.vx += (p.ax - hotMetal.drag * p.vx) * dt;
  p.vy += (gravity + p.ay - hotMetal.drag * p.vy) * dt;
  p.x += p.vx * dt;
  p.y += p.vy * dt;
  p.spin += (torque - hotMetal.drag * p.spin) * dt;
  p.angle = principalAngle(p.angle + p.spin * dt);
}

function pickup(speed: number): Support["pickup"] {
  const frequency = 15 * speed,
    angular = 31 * speed;
  const drag = 1.21,
    damping = drag * frequency,
    angularDamping = 1.8 * angular;
  // Preserve the original seeded trajectories in the normal range.
  if (speed <= 2)
    return (p, dx, dy, railVelocity, gravity) => {
      p.ax += frequency ** 2 * dx - damping * p.vx;
      p.ay += frequency ** 2 * dy - damping * (p.vy - railVelocity) - gravity;
      integrate(
        p,
        gravity,
        -(angular ** 2) * principalAngle(p.angle) - angularDamping * p.spin,
      );
    };
  const move = spring(frequency, damping),
    turn = spring(angular, angularDamping);
  return (p, dx, dy, railVelocity) => {
    // External forces shift the spring's equilibrium for this tick.
    dx += p.ax / frequency ** 2;
    dy += p.ay / frequency ** 2 + (drag * railVelocity) / frequency;
    p.x += move.travel * dx + move.drift * p.vx;
    p.y += move.travel * dy + move.drift * p.vy;
    p.vx = move.kick * dx + move.retain * p.vx;
    p.vy = move.kick * dy + move.retain * p.vy;
    const angle = principalAngle(p.angle);
    p.angle = principalAngle((1 - turn.travel) * angle + turn.drift * p.spin);
    p.spin = turn.retain * p.spin - turn.kick * angle;
  };
}

function bounce(p: Chip, gravity: number, dt: number) {
  if (p.y < p.piece.contactY) return;
  p.y = p.piece.contactY;
  p.vy = -Math.max(0, p.vy) * hotMetal.restitution;
  const slide = -p.vy < gravity * dt;
  if (slide) p.vy = 0;
  p.vx *= slide ? Math.exp(-hotMetal.slideDamping * dt) : hotMetal.skid;
  p.spin *= hotMetal.skid;
}

// Run the same throw on the segment's clock. Keep substeps small so
// faster fragments still hit the floor and bounce along the same arc.
function scatter(p: Chip, gravity: number, speed: number) {
  for (let remaining = speed; remaining > 0; remaining--) {
    const dt = step * Math.min(1, remaining);
    integrate(p, gravity, 0, dt);
    bounce(p, gravity, dt);
  }
}

function gather(p: Chip, s: Support, gravity: number) {
  const { piece } = p;
  const x = p.x,
    y = p.y;
  // Only a retired rail can tip under a fracture. Retirement releases
  // every arriving chip before that first impact can reach its support.
  const dx = piece.cx - p.x,
    dy = piece.cy + s.y - p.y;
  s.pickup(p, dx, dy, s.vy, gravity);
  bounce(p, gravity, step);
  if (Math.abs(p.angle) > 0.19) return 0;
  // Sweep the latch across the step. Crossing one axis is not a collision.
  const sx = p.x - x,
    sy = p.y - y;
  const travel = sx ** 2 + sy ** 2;
  const u = travel ? Math.max(0, Math.min(1, (sx * dx + sy * dy) / travel)) : 0;
  if (Math.hypot(dx - u * sx, dy - u * sy) > 1.6) return 0;
  const impact = (p.vx ** 2 + (p.vy - s.vy) ** 2) / 200_000;
  const impulse = piece.mass * (p.vy - s.vy);
  p.state = "bonded";
  p.heat = Math.min(0.7, p.heat + impact);
  p.x = piece.cx;
  p.y = piece.cy + s.y;
  p.angle = p.spin = p.vx = 0;
  p.vy = s.vy;
  return impulse;
}

// [LAW:composability] Airborne chips exchange momentum across items.
// Each item transmits the load through its own rail.
export function advance(
  groups: readonly Support[][],
  time: number,
  gravity: number,
) {
  const flying: Chip[] = [];
  const tick = tickAt(time);
  for (const group of groups) {
    for (const s of group) {
      const motion = activeMotion(s);
      if (motion) {
        if (motion.phase === "exit" && tick === motion.clear) {
          for (const p of s.chips) p.state = "gone";
        } else if (motion.phase === "entry" && tick === motion.end) {
          for (const p of s.chips) p.state = "bonded";
        }
        continue;
      }
      fixture(s, time);
      material(s, time);
      for (const p of s.chips) {
        if (p.heat) {
          // Contact adds a second route for heat into the support.
          const rate = p.state === "debris" ? (s.rupture?.blast.speed ?? 1) : 1;
          p.heat *=
            p.piece.retained ** rate * (p.state === "bonded" ? conduction : 1);
          if (p.heat < 0.045) p.heat = 0;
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
        if (p.state === "debris")
          scatter(p, gravity, s.rupture?.blast.speed ?? 1);
        if (p.state === "arriving") impulse += gather(p, s, gravity);
      }
      if (impulse) s.vy += impulse / attached(s).mass;
      if (s.arrival && s.arrival.seatedAt === undefined && seated(s))
        s.arrival.seatedAt = time;
    }
  }
}
