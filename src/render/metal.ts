import type { Launch } from "./launch.js";

export const hotMetal = Object.freeze({
  drag: 0.34,
  restitution: 0.34,
  // Fraction of horizontal speed kept on each bounce.
  skid: 0.72,
  slideDamping: 12,
  heatRetention: 1,
});

export type Material = { readonly [K in keyof typeof hotMetal]: number };

export interface World {
  readonly floor: number;
  readonly gravity: number;
  readonly material: Material;
}

export const coldAt = (p: Launch, material: Material) =>
  p.at + p.lifetime * material.heatRetention;

export interface Particle {
  readonly launch: Launch;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly contact?: {
    readonly count: number;
    readonly first: number;
    readonly sliding: boolean;
  };
  readonly flare: number;
  readonly heat: number;
}

export interface Force {
  readonly ax: number;
  readonly ay: number;
  readonly flare: number;
}

// [LAW:decomposition] Heat describes incandescence, independent of the
// palette or blending performed by a painter.
function heat(age: number, fraction: number, contacts: number, flare: number) {
  const peak = 0.54 + 0.46 * Math.min(1, age / 8);
  const glow = peak * (1 - 0.49 * Math.sqrt(fraction) - 0.51 * fraction ** 1.6);
  // Close approaches light a cooling fragment. A hot one has much less
  // room to brighten, so the overlap can still show its cooling color.
  return glow * 0.96 ** contacts + flare * (1 - glow) * (1 - fraction);
}

export function release(launch: Launch): Particle {
  const { x, y, vx, vy } = launch;
  return { launch, x, y, vx, vy, flare: 0, heat: heat(0, 0, 0, 0) };
}

// [LAW:single-enforcer] Only the common floor arrests a fragment. A
// glancing contact can keep sliding and shedding heat after vertical rest.
export function advance(
  p: Particle,
  from: number,
  to: number,
  force: Force,
  { floor, gravity, material }: World,
): Particle {
  const dt = (to - from) / 1000;
  const ax = force.ax - p.vx * material.drag;
  const ay = gravity + force.ay - p.vy * material.drag;
  let vx = p.vx + ax * dt;
  let vy = p.vy + ay * dt;
  const x = p.x + ((p.vx + vx) * dt) / 2;
  let y = p.y + ((p.vy + vy) * dt) / 2;
  let { contact } = p;
  const surface = floor - p.launch.radius;
  if (y >= surface) {
    y = surface;
    if (!contact?.sliding) {
      // [LAW:no-ambient-temporal-coupling] Solve for the crossing inside
      // this step. A fractional draw reports the same first contact time.
      const gap = Math.max(0, surface - p.y);
      const speed = Math.sqrt(p.vy ** 2 + 2 * ay * gap);
      const hit = gap ? from + (2000 * gap) / (p.vy + speed) : from;
      // After a rebound shorter than 12 ms to its apex, the next motion is a skid.
      contact = {
        count: (contact?.count ?? 0) + 1,
        first: contact?.first ?? hit,
        sliding: speed * material.restitution <= gravity * 0.012,
      };
      if (!contact.sliding) {
        vy = -speed * material.restitution;
        vx *= material.skid;
      }
    }
    if (contact.sliding) {
      vy = 0;
      vx *= Math.exp(-material.slideDamping * dt);
      if (Math.abs(vx) < 1) vx = 0;
    }
  }
  const flare = Math.max(force.flare, p.flare * Math.exp(-dt * 10));
  const age = to - p.launch.at;
  const fraction = age / (coldAt(p.launch, material) - p.launch.at);
  return {
    launch: p.launch,
    x,
    y,
    vx,
    vy,
    contact,
    flare,
    heat: heat(age, fraction, contact?.count ?? 0, flare),
  };
}
