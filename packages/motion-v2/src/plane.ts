import type { Flight, FreeBody, Pose, Position } from "./flight.js";

export interface ParticlePlane {
  readonly gravity: number;
  readonly floor: number;
  readonly restitution: number;
  readonly friction: number;
  readonly drag: number;
}

// A population of discs whose only hard contact is a stationary plane.
// Other interactions (including fluid exchange) are supplied as accelerations.
// Each read is a cursor. Material takes its snapshot before the next step.
class Disc implements FreeBody {
  readonly velocity: { x: number; y: number };
  x: number;
  y: number;
  angle: number;
  spin: number;
  private index: number;

  constructor(
    private readonly active: Disc[],
    readonly radius: number,
    pose: Pose,
  ) {
    this.x = pose.x;
    this.y = pose.y;
    this.angle = pose.angle;
    this.spin = pose.spin;
    this.velocity = { x: pose.velocity.x, y: pose.velocity.y };
    this.index = active.length;
    active.push(this);
  }

  read(): Pose {
    return this;
  }

  accelerate(linear: Position, angular: number, dt: number) {
    this.velocity.x += linear.x * dt;
    this.velocity.y += linear.y * dt;
    this.spin += angular * dt;
  }

  remove() {
    const last = this.active.pop()!;
    if (last !== this) {
      this.active[this.index] = last;
      last.index = this.index;
    }
  }
}

export function planeFlight({
  gravity,
  floor,
  friction,
  restitution,
  drag,
}: ParticlePlane): Flight {
  const active: Disc[] = [];
  return {
    gravity,
    launch: ({ radius }, pose) => new Disc(active, radius, pose),
    step(dt) {
      const decay = 1 / (1 + drag * dt);
      const fall = gravity * dt;
      for (const p of active) {
        const { velocity: v, radius } = p;
        // Integrate to the floor, then spend the remaining time moving
        // with the reflected velocity. No search for other contact pairs.
        const height = floor - radius - p.y;
        const travel = (v.y + fall * 0.5) * dt;
        v.y += fall;
        if (travel > height && v.y > 0) {
          const before = travel > 0 ? Math.max(0, height / travel) * dt : 0;
          p.x += v.x * before;
          p.angle += p.spin * before;
          const rebound = v.y > fall ? restitution * v.y : 0;
          // For a solid disc I = mr²/2. One third of the speed at the
          // contact point brings it to rolling, limited by Coulomb friction.
          const limit = friction * (v.y + rebound);
          const slip = (v.x - radius * p.spin) / 3;
          const impulse = Math.max(-limit, Math.min(limit, slip));
          v.x -= impulse;
          p.spin += (2 * impulse) / radius;
          v.y = -rebound;
          p.y = floor - radius + v.y * (dt - before);
          p.x += v.x * (dt - before);
          p.angle += p.spin * (dt - before);
        } else {
          p.x += v.x * dt;
          p.y += travel;
          p.angle += p.spin * dt;
        }
        v.x *= decay;
        v.y *= decay;
        p.spin *= decay;
      }
    },
    dispose() {
      active.length = 0;
    },
  };
}
