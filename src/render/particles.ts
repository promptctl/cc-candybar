import type { Cue } from "./choreography.js";
import type { Launch } from "./launch.js";
import {
  advance,
  coldAt,
  hotMetal,
  release,
  type Force,
  type Material,
  type Particle,
} from "./metal.js";

interface Group {
  swarm: string;
  mass: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  ax: number;
  ay: number;
  flare: number;
}

const still = Object.freeze({ ax: 0, ay: 0, flare: 0 });
const range = 140;

// [LAW:one-source-of-truth] A replay can reconstruct the fitted cues.
// The departing and arriving swarms of the same placement are distinct.
function swarmOf({ kind, section }: Cue) {
  return section.key === null ? kind : kind + "/" + section.key;
}

// [LAW:no-ambient-temporal-coupling] Measure both sides before applying
// either impulse. The mass shares give equal and opposite momentum changes.
function interact(a: Group, b: Group) {
  if (a.swarm === b.swarm) return;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const square = dx * dx + dy * dy;
  if (square >= range * range) return;
  const distance = Math.sqrt(square + 1);
  // A sparse cloud has less influence. As the flecks disperse, gravity
  // takes over even if there are many other small groups nearby.
  const weight =
    (1 - distance / range) ** 2 * Math.min(1, a.mass / 4, b.mass / 4);
  const dvx = b.vx - a.vx;
  const dvy = b.vy - a.vy;
  const closing = -(dx * dvx + dy * dvy) / distance;
  const flash =
    Math.max(0, 1 - distance / 52) ** 2 *
    Math.max(0, Math.min(1, closing / 180));
  a.flare = Math.max(a.flare, flash);
  b.flare = Math.max(b.flare, flash);

  // Draw together at a distance, turn aside at close range and carry
  // some of the approaching group's velocity through the encounter.
  const radial = 980 * Math.min(1, (distance - 24) / 14);
  const turn = 420 * Math.max(0, 1 - distance / 60);
  const ax = weight * ((radial * dx - turn * dy) / distance + dvx);
  const ay = weight * ((radial * dy + turn * dx) / distance + dvy);
  const share = b.mass / (a.mass + b.mass);
  a.ax += ax * share;
  a.ay += ay * share;
  b.ax -= ax * (1 - share);
  b.ay -= ay * (1 - share);
}

// [LAW:carrying-cost] Compare nearby clouds instead of every pair of
// fragments. Regroup in surface coordinates as material crosses rows.
function forces(particles: readonly Particle[]) {
  const cells = new Map<string, Group>();
  const groups: Group[] = [];
  const membership = particles.map((p) => {
    if (p.contact?.sliding) return still;
    const { cue, mass } = p.launch;
    const swarm = swarmOf(cue);
    const key = Math.floor(p.x / 42) + "," + Math.floor(p.y / 42) + "/" + swarm;
    let group = cells.get(key);
    if (!group) {
      group = { swarm, mass: 0, x: 0, y: 0, vx: 0, vy: 0, ...still };
      cells.set(key, group);
      groups.push(group);
    }
    group.mass += mass;
    group.x += p.x * mass;
    group.y += p.y * mass;
    group.vx += p.vx * mass;
    group.vy += p.vy * mass;
    return group;
  });
  for (const group of groups) {
    group.x /= group.mass;
    group.y /= group.mass;
    group.vx /= group.mass;
    group.vy /= group.mass;
  }
  groups.sort((a, b) => a.x - b.x);
  for (const [i, group] of groups.entries()) {
    for (let j = i - 1; j >= 0; j--) {
      const other = groups[j]!;
      if (group.x - other.x >= range) break;
      interact(other, group);
    }
  }
  return membership;
}

interface Impulse {
  readonly at: number;
  readonly cue: Cue;
  readonly vx: number;
  readonly vy: number;
}

interface SimulationOptions {
  readonly floor: number;
  readonly gravity?: number;
  readonly material?: Material;
  readonly impulses?: readonly Impulse[];
}

interface State {
  readonly now: number;
  readonly next: number;
  readonly particles: readonly Particle[];
}

/** Sample a switch in fitted pixels and elapsed milliseconds.
 *
 *     const launch = { exit: movingFront, enter: pointBurst };
 *     const pieces = plan.cues.flatMap(c => launch[c.kind](c, plan.origin));
 *     const flight = simulate(pieces, { floor });
 *     const { particles, done } = flight(elapsed);
 *
 * Retain any sample. Seeking backward replays from the releases.
 * Keep drawing until the choreography has ended and the material is cold.
 */
export function simulate(
  launches: readonly Launch[],
  {
    floor,
    gravity = 1600,
    material = hotMetal,
    impulses = [],
  }: SimulationOptions,
) {
  const world = { floor, gravity, material };
  const births = launches.toSorted((a, b) => a.at - b.at);
  const end = births.reduce(
    (last, p) => Math.max(last, coldAt(p, material)),
    0,
  );
  const initial: State = { now: 0, next: 0, particles: [] };
  let state = initial;

  // [LAW:no-silent-failure] An impulse names material in flight at its instant.
  const hits = impulses.toSorted((a, b) => a.at - b.at);
  for (const hit of hits) {
    if (
      !births.some(
        (p) =>
          swarmOf(p.cue) === swarmOf(hit.cue) &&
          p.at <= hit.at &&
          coldAt(p, material) > hit.at,
      )
    )
      throw new Error(
        `No live swarm for ${hit.cue.kind} ${hit.cue.section.key} at ${hit.at} ms`,
      );
  }

  // [LAW:no-ambient-temporal-coupling] Split only the affected flight at
  // the impulse. Subdividing everyone's step would move a distant control.
  function fly(p: Particle, from: number, to: number, force: Force) {
    let cursor = from;
    for (const hit of hits) {
      if (
        hit.at < from ||
        hit.at > to ||
        (hit.at === from && from !== to) ||
        swarmOf(p.launch.cue) !== swarmOf(hit.cue)
      )
        continue;
      if (hit.at > cursor) p = advance(p, cursor, hit.at, force, world);
      p = {
        ...p,
        vx: p.vx + hit.vx,
        vy: p.vy + hit.vy,
        contact:
          p.contact?.sliding && hit.vy < 0
            ? { ...p.contact, sliding: false }
            : p.contact,
      };
      cursor = hit.at;
    }
    return to === cursor ? p : advance(p, cursor, to, force, world);
  }

  function step({ now, next, particles }: State, to: number): State {
    const live: Particle[] = [];
    const acceleration = forces(particles);
    for (const [i, p] of particles.entries()) {
      if (to < coldAt(p.launch, material))
        live.push(fly(p, now, to, acceleration[i]!));
    }
    while (next < births.length && births[next]!.at === to) {
      const birth = births[next++]!;
      live.push(fly(release(birth), to, to, still));
    }
    return { now: to, next, particles: live };
  }

  // [LAW:effects-at-boundaries] Commit fixed steps and exact births.
  // A fractional display sample never becomes a new initial condition.
  return (elapsed: number) => {
    let steps = 0;
    if (!births.length || elapsed >= end)
      return { particles: initial.particles, done: true, steps };
    if (elapsed < state.now) state = initial;
    for (;;) {
      const birth = births[state.next]?.at ?? Infinity;
      const to = state.particles.length
        ? Math.min(birth, state.now + 8)
        : birth;
      if (!(to <= elapsed)) break;
      state = step(state, to);
      steps++;
    }
    if (state.now < elapsed && state.particles.length)
      return {
        particles: step(state, elapsed).particles,
        done: false,
        steps: steps + 1,
      };
    return { particles: state.particles, done: false, steps };
  };
}
