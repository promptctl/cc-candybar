import type { Launch } from "./launch.js";

export const hotMetal = Object.freeze({
  drag: 0.34,
  restitution: 0.34,
  skid: 0.72,
  friction: 12,
  heatRetention: 1,
});

export type Material = { readonly [K in keyof typeof hotMetal]: number };

export const coldAt = (p: Launch, material: Material) =>
  p.at + p.lifetime * material.heatRetention;

export interface Particle {
  readonly launch: Launch;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly contacts: number;
  readonly firstContact?: number;
  readonly flare: number;
  readonly heat: number;
}

export interface Force {
  readonly ax: number;
  readonly ay: number;
  readonly flare: number;
}

export function release(launch: Launch, floor: number): Particle {
  const { x, y, vx, vy } = launch;
  // A clipped bottom tile can be thinner than its chip.
  return {
    launch,
    x,
    y: Math.min(y, floor - launch.radius),
    vx,
    vy,
    contacts: 0,
    flare: 0,
    heat: 0.54,
  };
}

// [LAW:decomposition] Heat describes incandescence, independent of the
// palette or blending performed by a painter.
function heat(age: number, life: number, contacts: number, flare: number) {
  const fraction = age / life;
  const peak = 0.54 + 0.46 * Math.min(1, age / 8);
  const glow = peak * (1 - 0.49 * Math.sqrt(fraction) - 0.51 * fraction ** 1.6);
  // Close approaches light a cooling fragment. A hot one has much less
  // room to brighten, so the overlap can still show its cooling color.
  return glow * 0.96 ** contacts + flare * (1 - glow) * (1 - fraction);
}

// [LAW:single-enforcer] Only the common floor arrests a fragment. A
// glancing contact can keep sliding and shedding heat after vertical rest.
export function advance(
  p: Particle,
  from: number,
  to: number,
  force: Force,
  floor: number,
  material: Material,
): Particle | undefined {
  const age = to - p.launch.at;
  const cold = coldAt(p.launch, material);
  if (to >= cold) return;
  const dt = (to - from) / 1000;
  const gravity = 1600;
  const ax = force.ax - p.vx * material.drag;
  const ay = gravity + force.ay - p.vy * material.drag;
  let vx = p.vx + ax * dt;
  let vy = p.vy + ay * dt;
  const x = p.x + ((p.vx + vx) * dt) / 2;
  let y = p.y + ((p.vy + vy) * dt) / 2;
  let { contacts, firstContact } = p;
  const surface = floor - p.launch.radius;
  if (y >= surface) {
    y = surface;
    if (p.y < surface) {
      // [LAW:no-ambient-temporal-coupling] Solve for the crossing inside
      // this step. A draw just after impact sees the same contact time
      // as the next whole step, even if it arrives a fraction of a ms later.
      const gap = surface - p.y;
      vy = Math.sqrt(p.vy ** 2 + 2 * ay * gap);
      contacts++;
      firstContact ??= from + (2000 * gap) / (p.vy + vy);
    } else if (!contacts) {
      contacts++;
      firstContact = from;
    }
    if (vy > gravity * 0.024) {
      vy *= -material.restitution;
      vx *= material.skid;
    } else {
      vy = 0;
      vx *= Math.exp(-material.friction * dt);
      if (Math.abs(vx) < 1) vx = 0;
    }
  }
  const flare = Math.max(force.flare, p.flare * Math.exp(-dt * 10));
  return {
    launch: p.launch,
    x,
    y,
    vx,
    vy,
    contacts,
    firstContact,
    flare,
    heat: heat(age, cold - p.launch.at, contacts, flare),
  };
}
