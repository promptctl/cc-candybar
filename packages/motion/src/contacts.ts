import {
  EventQueue,
  type Collider,
  type RigidBody,
  type SoftBody,
  type PhysicsHooks,
  type TempContactManifold,
  type Vector,
  type World,
} from "@dimforge/rapier2d-compat";
import { MotionError, type Contact, type ContactEndpoint } from "./contract.js";

/** Mean normal pressure and signed shear stress (Pa) on one physical
 * patch of the supplied area (m²) during a single solve. Each impulse
 * uses its local normal and tangent, including along a curved patch. */
export function contactStress<K>(
  points: ReadonlyArray<Contact<K>>,
  area: number,
) {
  // [LAW:parse-dont-validate] A witness locates an impulse. Neither the
  // number of witnesses nor the projected control defines patch area.
  if (!(Number.isFinite(area) && area > 0))
    throw new MotionError(
      "Contact needs a positive patch area in square metres",
    );
  const first = points[0];
  if (!first) return;
  if (!(Number.isFinite(first.duration) && first.duration > 0))
    throw new MotionError("Expected a positive contact interval");
  let normal = 0,
    tangent = 0;
  for (const p of points) {
    if (
      p.time !== first.time ||
      p.duration !== first.duration ||
      p.a.key !== first.a.key ||
      p.b.key !== first.b.key
    )
      throw new MotionError(
        "Expected one contact patch in a single solve interval",
      );
    if (p.separation > 0) continue;
    normal += p.normalImpulse;
    tangent += p.tangentImpulse;
  }
  if (!normal) return;
  return {
    pressure: normal / first.duration / area,
    shear: tangent / first.duration / area,
  };
}

export interface ContactSite<K> extends Pick<
  ContactEndpoint<K>,
  "key" | "interval"
> {
  readonly collider: Collider;
  readonly start: ContactPose;
  readonly soft?: SoftBody;
  readonly body: RigidBody;
  // [LAW:one-source-of-truth] Read a collider's constant contact skin once at
  // registration (0 for rigid, particle radius for soft).
  readonly skin: number;
}

export function active({ body, soft }: ContactSite<unknown>) {
  if (soft) return !soft.isSleeping();
  return body.isKinematic()
    ? body.isMoving()
    : body.isDynamic() && !body.isSleeping();
}

// Rapier's world-space solver contacts have already moved when step returns.
// Recover both material points from their local witnesses at the starting poses.
export class ContactPose {
  private readonly origin = { x: 0, y: 0 };
  private readonly centre = { x: 0, y: 0 };
  private readonly velocity = { x: 0, y: 0 };
  private readonly endVelocity = { x: 0, y: 0 };
  private angle = 0;
  private spin = 0;
  private endSpin = 0;
  private fixed = false;
  private valid = false;
  private moving = false;
  private capturedStep = 0;
  private endStep = 0;

  private particles?: {
    soft: SoftBody;
    position: Float32Array;
    velocity: Float32Array;
    edges: Uint32Array;
  };

  invalidate() {
    this.valid = false;
  }

  // [LAW:no-ambient-temporal-coupling] Each solver step stamps a monotonic
  // stepId; sleeping or fixed sites reuse their settled pose only across
  // consecutive captured steps without intervening wake or imperative edits.
  capture(site: ContactSite<unknown>, stepId: number) {
    const consecutive = this.valid && this.capturedStep === stepId - 1;
    this.capturedStep = stepId;
    const { body, soft, collider } = site;
    const wasMoving = this.moving;
    this.moving = active(site);
    if (soft) {
      if (!this.particles) {
        collider.translation(this.origin);
        this.angle = collider.rotation();
        this.particles = {
          soft,
          position: soft.particlePositions(),
          velocity: soft.particleVelocities(),
          edges: soft.meshIndices(0),
        };
      } else if (!consecutive || this.moving || wasMoving) {
        collider.translation(this.origin);
        this.angle = collider.rotation();
        this.particles.position = soft.particlePositions();
        this.particles.velocity = soft.particleVelocities();
      }
      this.valid = true;
      return;
    }
    if (consecutive && !this.moving && !wasMoving) return;
    this.valid = true;
    this.fixed = body.isFixed();
    collider.translation(this.origin);
    this.angle = collider.rotation();
    if (this.fixed) return;
    body.worldCom(this.centre);
    body.linvel(this.velocity);
    this.spin = body.angvel();
  }

  witness<K>(
    { key, interval, body }: ContactSite<K>,
    stepId: number,
    edge: number,
    local: Vector,
    jx: number,
    jy: number,
  ) {
    // [LAW:no-ambient-temporal-coupling] Refuse to evaluate post-step witnesses
    // without a matching pre-step capture for the same solver step.
    if (this.capturedStep !== stepId)
      throw new MotionError("Contact witness lacks a matching pre-step pose");
    const c = Math.cos(this.angle),
      s = Math.sin(this.angle);
    const x = this.origin.x + c * local.x - s * local.y;
    const y = this.origin.y + s * local.x + c * local.y;
    // J·v at the mean point velocity includes rotational work. A pin
    // keeps its prescribed velocity until after this solve.
    let vx = 0,
      vy = 0;
    if (this.particles) {
      // The manifold names the boundary edge. Interpolate the two
      // particle velocities there, including deformation relative to the root.
      const { soft, position: p, velocity: v, edges } = this.particles;
      const a = edges[2 * edge]!,
        b = edges[2 * edge + 1]!;
      const dx = p[2 * b]! - p[2 * a]!,
        dy = p[2 * b + 1]! - p[2 * a + 1]!;
      const length = dx * dx + dy * dy;
      const u = length
        ? Math.max(
            0,
            Math.min(
              1,
              ((x - p[2 * a]!) * dx + (y - p[2 * a + 1]!) * dy) / length,
            ),
          )
        : 0;
      const A = soft.particleVelocity(a),
        B = soft.particleVelocity(b);
      vx = ((1 - u) * (v[2 * a]! + A.x) + u * (v[2 * b]! + B.x)) / 2;
      vy = ((1 - u) * (v[2 * a + 1]! + A.y) + u * (v[2 * b + 1]! + B.y)) / 2;
    } else if (!this.fixed) {
      if (this.endStep !== stepId) {
        body.linvel(this.endVelocity);
        this.endSpin = body.angvel();
        this.endStep = stepId;
      }
      const spin = (this.spin + this.endSpin) / 2;
      vx =
        (this.velocity.x + this.endVelocity.x) / 2 - spin * (y - this.centre.y);
      vy =
        (this.velocity.y + this.endVelocity.y) / 2 + spin * (x - this.centre.x);
    }
    const endpoint: ContactEndpoint<K> = {
      key,
      interval: [...interval],
      work: jx * vx + jy * vy,
    };
    return { x, y, vx, vy, endpoint };
  }
}

// [LAW:no-ambient-temporal-coupling] Sleeping pairs can retain old
// impulses. Only sample the manifolds of a live solve.
export class Contacts<K> {
  private readonly events = new EventQueue(true);
  private pending: Array<Contact<K>>;
  private stepId = 0;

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
    hooks?: PhysicsHooks,
  ): ReadonlyArray<Contact<K>> {
    const stepId = ++this.stepId;
    if (sites.size < 2) {
      this.solver.step();
      return [];
    }
    const before = this.pending.length;
    for (const site of sites.values()) site.start.capture(site, stepId);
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
          this.record(a, b, manifold, stepId, time, duration);
        },
      );
    });
    return this.pending.length > before ? this.pending.slice(before) : [];
  }

  private record(
    a: ContactSite<K>,
    b: ContactSite<K>,
    manifold: TempContactManifold,
    stepId: number,
    time: number,
    duration: number,
  ) {
    const { x: nx, y: ny } = manifold.normal();
    // The manifold measures between mesh centre lines. A deformable
    // surface first bears load at the outer edge of its collision skin.
    const skinA = a.skin,
      skinB = b.skin;
    for (let i = 0, n = manifold.numContacts(); i < n; i++) {
      const normalImpulse = manifold.contactImpulse(i);
      if (normalImpulse <= 0) continue;
      const tangentImpulse = manifold.contactTangentImpulse(i);
      const jx = nx * normalImpulse - ny * tangentImpulse;
      const jy = ny * normalImpulse + nx * tangentImpulse;
      const p = a.start.witness(
        a,
        stepId,
        a.soft ? manifold.subshape1() : 0,
        manifold.localContactPoint1(i)!,
        -jx,
        -jy,
      );
      const q = b.start.witness(
        b,
        stepId,
        b.soft ? manifold.subshape2() : 0,
        manifold.localContactPoint2(i)!,
        jx,
        jy,
      );
      this.pending.push({
        a: p.endpoint,
        b: q.endpoint,
        point: [
          (p.x + q.x + nx * (skinA - skinB)) / 2,
          (p.y + q.y + ny * (skinA - skinB)) / 2,
        ],
        separation: manifold.contactDist(i) - skinA - skinB,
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
