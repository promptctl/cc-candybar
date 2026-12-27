import type { AirGrid } from "./air.js";
import {
  ActiveEvents,
  ColliderDesc,
  RigidBodyDesc,
  type RigidBody,
  type Vector,
  type World,
} from "@dimforge/rapier2d-compat";
import type { ParticleBatch } from "./contract.js";
import {
  detachedSurface,
  type Solid,
  type Solids,
  type SavedSolid,
} from "./solids.js";
import type { DepositSample, Flight, Wind } from "./values.js";

export function balance() {
  return {
    x: 0,
    y: 0,
    moment: 0,
    work: 0,
    dissipated: 0,
    exported: 0,
    exportedMass: 0,
    exportedX: 0,
    exportedY: 0,
    exportedEnergy: 0,
    exportedMoment: 0,
  };
}
type Balance = ReturnType<typeof balance>;
export interface SavedParticle {
  id: number;
  handle: number;
  solid: SavedSolid;
}
interface Particle {
  id: number;
  body: RigidBody;
  solid: Solid;
}

export class ParticleWorld<K> {
  constructor(
    readonly solver: World,
    private readonly solids: Solids<K>,
    private readonly identify: () => number,
  ) {}
  attach(
    flight: Flight,
    body: RigidBody,
    id: number,
    saved?: SavedSolid,
  ): Particle {
    const solid = this.solids.expose(
      undefined,
      id,
      null,
      { kind: "rigid", body, collider: body.collider(0) },
      [0, 1],
      { wake: () => body.wakeUp() },
      saved ??
        detachedSurface({
          fragmentContacts: flight.contacts,
          friction: flight.friction,
          restitution: flight.restitution,
        }),
    )!;
    return { id, body, solid };
  }
  launch(flight: Flight, mass: number, s: DepositSample) {
    const [x, y] = s.at,
      [vx, vy] = s.velocity ?? [0, 0];
    const body = this.solver.createRigidBody(
      RigidBodyDesc.dynamic()
        .setTranslation(x, y)
        .setLinvel(vx, vy)
        .setRotation(s.angle ?? 0)
        .setAngvel(s.spin ?? 0)
        .setCcdEnabled(true),
    );
    this.solver.createCollider(
      ColliderDesc.ball(flight.radius)
        .setMass(mass)
        .setActiveEvents(ActiveEvents.CONTACT_FORCE_EVENTS),
      body,
    );
    return this.attach(flight, body, this.identify());
  }
}

// [LAW:one-source-of-truth] Work at the impulse point uses the midpoint
// velocity across this impulse alone, excluding gravity and later contacts.
export class Drag {
  private readonly velocity = { x: 0, y: 0 };
  private readonly impulse = { x: 0, y: 0 };
  apply(
    body: RigidBody,
    p: Vector,
    wind: Wind,
    air: AirGrid | undefined,
    area: number,
    seconds: number,
    out: Balance,
  ) {
    const site = air?.at(p.x, p.y);
    const gas = site ?? wind;
    if (body.isSleeping()) {
      if (!site || Math.hypot(gas.x, gas.y) < 0.0001 || !area) return 0;
      body.wakeUp();
    }
    const v = body.velocityAtPoint(p, this.velocity);
    const dx = gas.x - v.x,
      dy = gas.y - v.y;
    const k = 0.5 * gas.density * area * Math.hypot(dx, dy) * seconds;
    if (!k) return 0;
    // Exact relative-speed decay for the two participating masses.
    const gasInverse = site?.inverseMass(dx, dy) ?? 0;
    const inverse = body.invMass() + gasInverse;
    const scale = k / (1 + k * inverse);
    const j = this.impulse;
    j.x = dx * scale;
    j.y = dy * scale;
    body.applyImpulseAtPoint(j, p, false);
    const supplied =
      j.x * gas.x + j.y * gas.y - 0.5 * (j.x * j.x + j.y * j.y) * gasInverse;
    const loss = j.x * dx + j.y * dy - 0.5 * (j.x * j.x + j.y * j.y) * inverse;
    if (site && air) air.react(site, p, j, supplied);
    else {
      out.x -= j.x;
      out.y -= j.y;
      out.moment -= p.x * j.y - p.y * j.x;
      out.work += supplied;
    }
    out.dissipated += loss;
    return loss;
  }
}

export class Swarm {
  readonly items: Particle[] = [];
  private readonly p = { x: 0, y: 0 };
  constructor(readonly flight: Flight) {}
  capture() {
    return this.items.map(({ id, body, solid }) => ({
      id,
      handle: body.handle,
      solid: solid.capture(),
    }));
  }
  get moving() {
    return this.items.some(({ body }) => !body.isSleeping());
  }
  wake() {
    for (const { body } of this.items) body.wakeUp();
  }
  drag(
    i: number,
    law: Drag,
    wind: Wind,
    area: number,
    dt: number,
    out: Balance,
    air?: AirGrid,
  ) {
    const { body } = this.items[i]!;
    const p = body.translation(this.p);
    return law.apply(body, p, wind, air, area * this.flight.drag, dt, out);
  }
  // Stable compaction keeps thermal samples and kinematics in launch order.
  collect(
    solver: World,
    out: Balance,
    positions: Float64Array,
    kelvin?: Float64Array,
  ) {
    const {
      origin: [x, y],
      extent: [w, h],
    } = this.flight;
    const left = Math.fround(x),
      top = Math.fround(y),
      right = Math.fround(x + w),
      bottom = Math.fround(y + h);
    let n = 0,
      retired = 0;
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i]!,
        p = item.body.translation(this.p);
      if (p.x < left || p.y < top || p.x > right || p.y > bottom) {
        this.remove(solver, item, out);
        if (kelvin) retired += kelvin[i]!;
        continue;
      }
      this.items[n] = item;
      positions[n * 2] = p.x;
      positions[n * 2 + 1] = p.y;
      if (kelvin) kelvin[n] = kelvin[i]!;
      n++;
    }
    this.items.length = n;
    return retired;
  }
  remove(solver: World, { solid, body }: Particle, out: Balance) {
    const m = body.mass(),
      p = body.translation(),
      v = body.linvel(),
      spin = body.angvel(),
      inertia = body.principalInertia();
    out.exported++;
    out.exportedMass += m;
    out.exportedX += m * v.x;
    out.exportedY += m * v.y;
    out.exportedMoment += m * (p.x * v.y - p.y * v.x) + inertia * spin;
    out.exportedEnergy +=
      0.5 * (m * (v.x * v.x + v.y * v.y) + inertia * spin * spin);
    solid.remove();
    solver.removeRigidBody(body);
  }
  sample(id: number, positions: Float64Array): ParticleBatch {
    const velocities: number[] = [],
      angles: number[] = [],
      spins: number[] = [];
    let sleeping = 0;
    for (const { body } of this.items) {
      const v = body.linvel(this.p);
      velocities.push(v.x, v.y);
      angles.push(body.rotation());
      spins.push(body.angvel());
      if (body.isSleeping()) sleeping++;
    }
    return {
      id,
      positions: Array.from(positions),
      velocities,
      angles,
      spins,
      sleeping,
      radius: this.flight.radius,
      color: this.flight.color,
    };
  }
}
