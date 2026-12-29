import { hotMetal } from "../render/metal.js";

interface Point {
  readonly x: number;
  readonly y: number;
}
export interface Pose extends Point {
  readonly velocity: Point;
  readonly angle: number;
  readonly spin: number;
}
export type Ink = Pose & { readonly since: number } & (
    | {
        readonly phase: "attached";
        readonly landing?: {
          readonly flightSeconds: number;
          readonly speedSquared: number;
        };
      }
    | { readonly phase: "free" | "approaching" | "waiting" | "removed" }
  );
export interface Grain {
  readonly mass: number;
  readonly rest: Point;
  readonly contact: number;
}

export function stationary(at: Point, phase: "waiting" | "attached"): Ink {
  return {
    ...at,
    phase,
    velocity: { x: 0, y: 0 },
    angle: 0,
    spin: 0,
    since: 0,
  };
}

// Accumulate both sides of each interaction from the same accepted poses.
// The spatial index lives for one interval and holds no physical history.
export function air() {
  interface Moving {
    pose: Pose;
    mass: number;
    ax: number;
    ay: number;
  }
  const buckets = new Map<number, Moving[]>();
  const radius = 13;
  return (pose: Pose, mass: number) => {
    const moving: Moving = { pose, mass, ax: 0, ay: 0 };
    const cell =
      Math.floor(pose.x / radius) + 65536 * Math.floor(pose.y / radius);
    for (let row = cell - 65536; row <= cell + 65536; row += 65536) {
      for (let k = row - 1; k <= row + 1; k++) {
        const neighbors = buckets.get(k);
        if (!neighbors) continue;
        for (const other of neighbors) {
          const dx = other.pose.x - pose.x,
            dy = other.pose.y - pose.y;
          const weight = 1 - (dx * dx + dy * dy) / (radius * radius);
          if (weight <= 0) continue;
          const k = (1.6 * weight * weight) / (mass + other.mass);
          const x = k * (other.pose.velocity.x - pose.velocity.x);
          const y = k * (other.pose.velocity.y - pose.velocity.y);
          moving.ax += other.mass * x;
          moving.ay += other.mass * y;
          other.ax -= mass * x;
          other.ay -= mass * y;
        }
      }
    }
    const bucket = buckets.get(cell);
    if (bucket) bucket.push(moving);
    else buckets.set(cell, [moving]);
    return moving;
  };
}

function turn(angle: number) {
  return angle - Math.round(angle / (Math.PI * 2)) * Math.PI * 2;
}
export interface Rail {
  readonly displacement: number;
  readonly speed: number;
}
export const still: Rail = { displacement: 0, speed: 0 };

export function rebound(rail: Rail, dt: number): Rail {
  const speed =
    rail.speed - (24 ** 2 * rail.displacement + 25 * rail.speed) * dt;
  const displacement = rail.displacement + dt * speed;
  return Math.abs(displacement) < 0.006 && Math.abs(speed) < 0.1
    ? still
    : { speed, displacement };
}

export function carried(p: Ink, rest: Point, rail: Rail): Ink {
  if (p.y === rest.y + rail.displacement && p.velocity.y === rail.speed)
    return p;
  return {
    ...p,
    y: rest.y + rail.displacement,
    velocity: { x: 0, y: rail.speed },
  };
}

// Test the entire path relative to the moving target. A fast grain can
// enter and leave the capture radius between two consecutive observations.
function reaches(dx: number, dy: number, x: number, y: number) {
  const travel = x * x + y * y;
  const u = travel ? Math.min(1, Math.max(0, (dx * x + dy * y) / travel)) : 0;
  return (dx - u * x) ** 2 + (dy - u * y) ** 2 <= 1.6 ** 2;
}
export function fly(
  particle: Ink,
  { rest, contact }: Grain,
  wind: { ax: number; ay: number },
  from: Rail,
  to: Rail,
  gravity: number,
  dt: number,
  now: number,
): Ink {
  const seeking = particle.phase === "approaching";
  const dx = rest.x - particle.x,
    dy = rest.y + from.displacement - particle.y;
  const { velocity } = particle;
  const ax = wind.ax + (seeking ? 225 * dx - 18.15 * velocity.x : 0);
  const ay =
    wind.ay +
    (seeking ? 225 * dy - 18.15 * (velocity.y - from.speed) : gravity);
  const torque = seeking
    ? -961 * turn(particle.angle) - 55.8 * particle.spin
    : 0;
  let vx = velocity.x + dt * (ax - hotMetal.drag * velocity.x);
  let vy = velocity.y + dt * (ay - hotMetal.drag * velocity.y);
  let spin = particle.spin + dt * (torque - hotMetal.drag * particle.spin);
  const x = particle.x + dt * vx;
  let y = particle.y + dt * vy;
  const angle = turn(particle.angle + dt * spin);
  if (y >= contact) {
    y = contact;
    vy = -Math.max(0, vy) * hotMetal.restitution;
    const sliding = -vy < dt * gravity;
    if (sliding) vy = 0;
    vx *= sliding ? Math.exp(-dt * hotMetal.slideDamping) : hotMetal.skid;
    spin *= hotMetal.skid;
  }
  if (
    seeking &&
    Math.abs(angle) <= 0.19 &&
    reaches(
      dx,
      dy,
      x - particle.x,
      y - particle.y + from.displacement - to.displacement,
    )
  ) {
    return {
      phase: "attached",
      since: now,
      x: rest.x,
      y: rest.y + to.displacement,
      angle: 0,
      spin: 0,
      velocity: { x: 0, y: vy },
      landing: {
        flightSeconds: now - particle.since,
        speedSquared: vx * vx + (vy - to.speed) ** 2,
      },
    };
  }
  return {
    phase: seeking ? "approaching" : "free",
    since: particle.since,
    x,
    y,
    angle,
    spin,
    velocity: { x: vx, y: vy },
  };
}
