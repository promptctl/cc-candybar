import {
  EventQueue,
  type Collider,
  type RigidBody,
  type PhysicsHooks,
  type TempContactManifold,
  type Vector,
  type World,
} from "@dimforge/rapier2d-compat";
import type { Contact, ContactEndpoint } from "./contract.js";

export interface ContactSite<K> extends Pick<
  ContactEndpoint<K>,
  "key" | "interval"
> {
  readonly collider: Collider;
  readonly body: RigidBody;
}

// Rapier's world-space solver contacts have already moved when step returns.
// Recover both material points from their local witnesses at the starting poses.
class ContactPose {
  private readonly origin = { x: 0, y: 0 };
  private readonly centre = { x: 0, y: 0 };
  private readonly velocity = { x: 0, y: 0 };
  private angle = 0;
  private spin = 0;

  capture(collider: Collider, body: RigidBody) {
    collider.translation(this.origin);
    this.angle = collider.rotation();
    body.worldCom(this.centre);
    body.linvel(this.velocity);
    this.spin = body.angvel();
  }

  witness<K>(
    { key, interval, body }: ContactSite<K>,
    local: Vector,
    jx: number,
    jy: number,
  ) {
    const c = Math.cos(this.angle),
      s = Math.sin(this.angle);
    const x = this.origin.x + c * local.x - s * local.y;
    const y = this.origin.y + s * local.x + c * local.y;
    // J·v at the mean point velocity includes rotational work. A pin
    // keeps its prescribed velocity until after this solve.
    const v = body.linvel();
    const spin = (this.spin + body.angvel()) / 2;
    const vx = (this.velocity.x + v.x) / 2 - spin * (y - this.centre.y);
    const vy = (this.velocity.y + v.y) / 2 + spin * (x - this.centre.x);
    const endpoint: ContactEndpoint<K> = {
      key,
      interval: [...interval],
      work: jx * vx + jy * vy,
    };
    return { x, y, vx, vy, endpoint };
  }
}

// [LAW:no-ambient-temporal-coupling] Only a force event from this step
// authorizes reading a manifold. Sleeping pairs can retain old impulses.
export class Contacts<K> {
  private readonly events = new EventQueue(true);
  private readonly starts = new WeakMap<Collider, ContactPose>();
  private pending: Array<Contact<K>>;

  constructor(
    private readonly solver: World,
    pending: ReadonlyArray<Contact<K>> = [],
  ) {
    this.pending = pending.slice();
  }

  // [LAW:one-source-of-truth] The queue drains inside step. Only observations
  // waiting for the next sample survive between solver steps.
  capture() {
    return this.pending.slice();
  }

  step(
    sites: ReadonlyMap<number, ContactSite<K>>,
    time: number,
    duration: number,
    hooks: PhysicsHooks,
  ) {
    if (!sites.size) return this.solver.step();
    for (const { collider, body } of sites.values()) {
      let start = this.starts.get(collider);
      if (!start) {
        start = new ContactPose();
        this.starts.set(collider, start);
      }
      start.capture(collider, body);
    }
    this.solver.step(this.events, hooks);
    this.events.drainContactForceEvents((event) => {
      const first = sites.get(event.collider1())!;
      const second = sites.get(event.collider2())!;
      this.solver.contactPair(
        first.collider,
        second.collider,
        (manifold, flipped) => {
          const a = flipped ? second : first;
          const b = flipped ? first : second;
          this.record(a, b, manifold, time, duration);
        },
      );
    });
  }

  private record(
    a: ContactSite<K>,
    b: ContactSite<K>,
    manifold: TempContactManifold,
    time: number,
    duration: number,
  ) {
    const { x: nx, y: ny } = manifold.normal();
    const startA = this.starts.get(a.collider)!;
    const startB = this.starts.get(b.collider)!;
    for (let i = 0, n = manifold.numContacts(); i < n; i++) {
      const normalImpulse = manifold.contactImpulse(i);
      if (normalImpulse <= 0) continue;
      const tangentImpulse = manifold.contactTangentImpulse(i);
      const jx = nx * normalImpulse - ny * tangentImpulse;
      const jy = ny * normalImpulse + nx * tangentImpulse;
      const p = startA.witness(a, manifold.localContactPoint1(i)!, -jx, -jy);
      const q = startB.witness(b, manifold.localContactPoint2(i)!, jx, jy);
      this.pending.push({
        a: p.endpoint,
        b: q.endpoint,
        point: [(p.x + q.x) / 2, (p.y + q.y) / 2],
        separation: manifold.contactDist(i),
        time,
        duration,
        normal: [nx, ny],
        normalImpulse,
        tangentImpulse,
        slip: nx * (q.vy - p.vy) - ny * (q.vx - p.vx),
      });
    }
  }

  take(): ReadonlyArray<Contact<K>> {
    const sample = this.pending;
    this.pending = [];
    return sample;
  }

  dispose() {
    this.events.free();
    this.pending = [];
  }
}
