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
function advance(
  p: Particle,
  from: number,
  to: number,
  force: Force,
  { floor, gravity, material }: World,
): Particle {
  if (to === from) return p;
  const dt = (to - from) / 1000;
  const ax = force.ax - p.vx * material.drag;
  const ay = gravity + force.ay - p.vy * material.drag;
  let vx = p.vx + ax * dt;
  let vy = p.vy + ay * dt;
  let x = p.x + ((p.vx + vx) * dt) / 2;
  let y = p.y + ((p.vy + vy) * dt) / 2;
  let { contact } = p;
  const surface = floor - p.launch.radius;
  let remaining = dt;
  if (!contact?.sliding && y >= surface) {
    // Solve the crossing within this step. The remaining time belongs
    // to the rebound or slide, even on the first frame showing contact.
    const gap = Math.max(0, surface - p.y);
    const speed = Math.sqrt(p.vy ** 2 + 2 * ay * gap);
    const hit = gap ? (2 * gap) / (p.vy + speed) : 0;
    remaining = dt - hit;
    vx = p.vx + ax * hit;
    x = p.x + ((p.vx + vx) * hit) / 2;
    vy = -speed * material.restitution;
    contact = {
      count: (contact?.count ?? 0) + 1,
      first: contact?.first ?? from + 1000 * hit,
      // Quench rebounds that would peak in less than 12 ms.
      sliding: -vy <= gravity * 0.012,
    };
    if (!contact.sliding) {
      vx *= material.skid;
      x += vx * remaining;
      y = surface + (vy + (gravity * remaining) / 2) * remaining;
      vy += gravity * remaining;
    }
  }
  if (contact?.sliding) {
    y = surface;
    vy = 0;
    const start = p.contact?.sliding ? p.vx : vx;
    vx = start * Math.exp(-material.slideDamping * remaining);
    if (Math.abs(vx) < 1) vx = 0;
    x = (p.contact?.sliding ? p.x : x) + ((start + vx) * remaining) / 2;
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

export interface Impulse {
  readonly at: number;
  readonly swarm: Launch["swarm"];
  readonly vx: number;
  readonly vy: number;
}

// [LAW:single-enforcer] Each interval owns impulses in (from, to].
// Split just this particle's flight at the instant its velocity changes.
export function fly(
  p: Particle,
  from: number,
  to: number,
  force: Force,
  world: World,
  hits: readonly Impulse[],
) {
  let cursor = Math.max(p.launch.at, from);
  for (const hit of hits) {
    if (
      hit.at <= from ||
      hit.at > to ||
      hit.at < cursor ||
      hit.swarm !== p.launch.swarm
    )
      continue;
    p = advance(p, cursor, hit.at, force, world);
    const contact =
      p.contact?.sliding && hit.vy < 0
        ? { ...p.contact, sliding: false }
        : p.contact;
    p = { ...p, vx: p.vx + hit.vx, vy: p.vy + hit.vy, contact };
    cursor = hit.at;
  }
  return advance(p, cursor, to, force, world);
}
