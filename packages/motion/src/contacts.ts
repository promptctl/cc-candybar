import {
  EventQueue,
  type Collider,
  type RigidBody,
  type SoftBody,
  type TempContactManifold,
  type Vector,
  type World,
} from "@dimforge/rapier2d-compat";
import { DissipationBudget } from "./thermal.js";
import {
  MotionError,
  type Contact,
  type ContactEndpoint,
  type Vec,
} from "./contract.js";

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

// [LAW:types-are-the-program] Discriminate rigid vs deformable contact sites
// while sharing one pre-step ContactPose witness boundary.
export type ContactSite<K> = Pick<
  ContactEndpoint<K | null>,
  "key" | "interval"
> & {
  readonly partId: number;
  readonly collider: Collider;
  readonly body: RigidBody;
  readonly skin: number;
  readonly start: ContactPose;
} & (
    | { readonly kind: "rigid" }
    | { readonly kind: "soft"; readonly soft: SoftBody }
  );

// Tolerance for observing geometric touch in metres.
export const touchResolution = 2e-6;

// A real contact can dissipate work once, shared by fracture and heating.
export interface ContactLossTicket {
  readonly partA: number;
  readonly edgeA: number;
  readonly partB: number;
  readonly edgeB: number;
  readonly point: Vec;
  readonly duration: number;
  readonly normalImpulse: number;
  readonly tangentImpulse: number;
  readonly budget: DissipationBudget;
}

export function active(site: ContactSite<unknown>) {
  if (site.kind === "soft") return !site.soft.isSleeping();
  return site.body.isKinematic()
    ? site.body.isMoving()
    : site.body.isDynamic() && !site.body.isSleeping();
}

type PoseMotion =
  | { readonly kind: "fixed" }
  | {
      readonly kind: "rigid";
      body: RigidBody;
      readonly centre: { x: number; y: number };
      readonly velocity: { x: number; y: number };
      spin: number;
      end?: { readonly vx: number; readonly vy: number; readonly spin: number };
    }
  | {
      readonly kind: "soft";
      readonly soft: SoftBody;
      position: Float32Array;
      velocity: Float32Array;
      readonly edges: Uint32Array;
    };

// Rapier's world-space solver contacts have already moved when step returns.
// Recover both material points from their local witnesses at the starting poses.
export class ContactPose {
  // [LAW:one-source-of-truth] Keep the signed work of all impulses on this
  // part, even predictive ones that create no dissipative loss ticket.
  work = 0;
  private readonly origin = { x: 0, y: 0 };
  private angle = 0;
  private valid = false;
  private moving = false;
  private capturedStep = 0;
  private motion: PoseMotion = { kind: "fixed" };

  get wasActive() {
    return this.moving;
  }

  invalidate() {
    this.valid = false;
  }

  // [LAW:no-ambient-temporal-coupling] Each solver step stamps a monotonic
  // stepId; sleeping or fixed sites reuse their settled pose only across
  // consecutive captured steps without intervening wake or imperative edits.
  capture(site: ContactSite<unknown>, stepId: number) {
    const wasMoving = this.moving;
    this.moving = active(site);
    const settled =
      this.valid &&
      this.capturedStep === stepId - 1 &&
      !wasMoving &&
      !this.moving &&
      (site.kind === "soft") === (this.motion.kind === "soft");
    this.capturedStep = stepId;
    this.valid = true;
    if (settled) {
      if (this.motion.kind === "rigid") this.motion.end = undefined;
      return;
    }
    site.collider.translation(this.origin);
    this.angle = site.collider.rotation();
    if (site.kind === "soft") {
      const position = site.soft.particlePositions(),
        velocity = site.soft.particleVelocities();
      this.motion =
        this.motion.kind === "soft"
          ? Object.assign(this.motion, { position, velocity })
          : {
              kind: "soft",
              soft: site.soft,
              position,
              velocity,
              edges: site.soft.meshIndices(0),
            };
      return;
    }
    if (site.body.isFixed()) {
      this.motion = { kind: "fixed" };
      return;
    }
    const rigid =
      this.motion.kind === "rigid"
        ? this.motion
        : (this.motion = {
            kind: "rigid",
            body: site.body,
            centre: { x: 0, y: 0 },
            velocity: { x: 0, y: 0 },
            spin: 0,
          });
    rigid.body = site.body;
    site.body.worldCom(rigid.centre);
    site.body.linvel(rigid.velocity);
    rigid.spin = site.body.angvel();
    rigid.end = undefined;
  }

  witness<K>(
    { key, interval }: ContactSite<K>,
    stepId: number,
    edge: number,
    local: Vector,
    jx: number,
    jy: number,
  ) {
    if (this.capturedStep !== stepId)
      throw new MotionError("Contact witness lacks a matching pre-step pose");
    const c = Math.cos(this.angle),
      s = Math.sin(this.angle);
    const x = this.origin.x + c * local.x - s * local.y;
    const y = this.origin.y + s * local.x + c * local.y;
    let vx = 0,
      vy = 0;
    if (this.motion.kind === "soft") {
      const { soft, position: p, velocity: v, edges } = this.motion;
      const a = edges[2 * edge]!,
        b = edges[2 * edge + 1]!;
      const dx = p[2 * b]! - p[2 * a]!,
        dy = p[2 * b + 1]! - p[2 * a + 1]!;
      const lenSq = dx * dx + dy * dy;
      const u = lenSq
        ? Math.max(
            0,
            Math.min(
              1,
              ((x - p[2 * a]!) * dx + (y - p[2 * a + 1]!) * dy) / lenSq,
            ),
          )
        : 0;
      const A = soft.particleVelocity(a),
        B = soft.particleVelocity(b);
      vx = ((1 - u) * (v[2 * a]! + A.x) + u * (v[2 * b]! + B.x)) / 2;
      vy = ((1 - u) * (v[2 * a + 1]! + A.y) + u * (v[2 * b + 1]! + B.y)) / 2;
    } else if (this.motion.kind === "rigid") {
      const m = this.motion;
      if (!m.end) {
        const lv = m.body.linvel();
        m.end = { vx: lv.x, vy: lv.y, spin: m.body.angvel() };
      }
      const spin = (m.spin + m.end.spin) / 2;
      vx = (m.velocity.x + m.end.vx) / 2 - spin * (y - m.centre.y);
      vy = (m.velocity.y + m.end.vy) / 2 + spin * (x - m.centre.x);
    }
    const endpoint: ContactEndpoint<K | null> = {
      key,
      interval: [...interval],
      work: jx * vx + jy * vy,
    };
    return { x, y, vx, vy, endpoint };
  }
}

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

  capture() {
    return this.pending.slice();
  }

  step(
    sites: ReadonlyMap<number, ContactSite<K>>,
    time: number,
    duration: number,
  ): readonly ContactLossTicket[] {
    const stepId = ++this.stepId;
    // Record witnesses in the same pose Rapier will use after a refit.
    const paired = sites.size >= 2;
    if (paired) this.solver.propagateModifiedBodyPositionsToColliders();
    for (const site of sites.values()) {
      site.start.work = 0;
      if (paired) site.start.capture(site, stepId);
    }
    if (!paired) {
      this.solver.step();
      return [];
    }
    const losses: ContactLossTicket[] = [];
    this.solver.step(this.events);
    const read = (a: ContactSite<K>, b: ContactSite<K>) =>
      this.solver.contactPair(a.collider, b.collider, (manifold, flipped) =>
        this.record(
          flipped ? b : a,
          flipped ? a : b,
          manifold,
          stepId,
          time,
          duration,
          losses,
        ),
      );

    this.events.drainContactForceEvents((event) => {
      const a = sites.get(event.collider1())!;
      const b = sites.get(event.collider2())!;
      if (a.kind === "rigid" && b.kind === "rigid") read(a, b);
    });
    // [LAW:one-source-of-truth] Upstream emits no force event for deformable
    // contacts. Read the solved rigid–soft manifolds through their adjacency.
    // Sleeping pairs can retain old impulses. Two soft bodies have no
    // positioned manifold to report as a patch.
    for (const site of sites.values()) {
      if (site.kind !== "soft") continue;
      this.solver.contactPairsWith(site.collider, (other) => {
        const peer = sites.get(other.handle);
        if (
          peer?.kind === "rigid" &&
          (site.start.wasActive ||
            peer.start.wasActive ||
            active(site) ||
            active(peer))
        )
          read(site, peer);
      });
    }
    return losses;
  }

  private record(
    a: ContactSite<K>,
    b: ContactSite<K>,
    manifold: TempContactManifold,
    stepId: number,
    time: number,
    duration: number,
    losses: ContactLossTicket[],
  ) {
    const { x: nx, y: ny } = manifold.normal();
    const skinA = a.skin,
      skinB = b.skin;
    for (let i = 0, n = manifold.numContacts(); i < n; i++) {
      const normalImpulse = manifold.contactImpulse(i);
      if (normalImpulse <= 0) continue;
      const tangentImpulse = manifold.contactTangentImpulse(i);
      const jx = nx * normalImpulse - ny * tangentImpulse;
      const jy = ny * normalImpulse + nx * tangentImpulse;
      const edgeA = a.kind === "soft" ? manifold.subshape1() : 0;
      const edgeB = b.kind === "soft" ? manifold.subshape2() : 0;
      const p = a.start.witness(
        a,
        stepId,
        edgeA,
        manifold.localContactPoint1(i)!,
        -jx,
        -jy,
      );
      const q = b.start.witness(
        b,
        stepId,
        edgeB,
        manifold.localContactPoint2(i)!,
        jx,
        jy,
      );
      const point: Vec = [
        (p.x + q.x + nx * (skinA - skinB)) / 2,
        (p.y + q.y + ny * (skinA - skinB)) / 2,
      ];
      // Rapier can reuse a manifold's original distance across solves. The
      // local witnesses move with the material. Measure their gap at start.
      const separation = (q.x - p.x) * nx + (q.y - p.y) * ny - skinA - skinB;
      // Only controls have public layout keys. Anonymous grains still
      // participate in the same impact and dissipation calculation.
      if (p.endpoint.key !== null && q.endpoint.key !== null)
        this.pending.push({
          point,
          separation,
          duration,
          normalImpulse,
          tangentImpulse,
          a: { ...p.endpoint, key: p.endpoint.key },
          b: { ...q.endpoint, key: q.endpoint.key },
          time,
          normal: [nx, ny],
          slip: nx * (q.vy - p.vy) - ny * (q.vx - p.vx),
        });
      const loss = -(p.endpoint.work + q.endpoint.work);
      a.start.work += p.endpoint.work;
      b.start.work += q.endpoint.work;
      if (separation > touchResolution || !(loss > 0)) continue;
      losses.push({
        point,
        duration,
        normalImpulse,
        tangentImpulse,
        partA: a.partId,
        edgeA,
        partB: b.partId,
        edgeB,
        budget: new DissipationBudget(loss),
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
