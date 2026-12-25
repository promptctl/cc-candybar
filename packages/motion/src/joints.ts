import {
  JointData,
  RopeImpulseJoint,
  SpringImpulseJoint,
  type ImpulseJoint,
  type RigidBody,
  type SoftBody,
  type Vector,
  type World,
} from "@dimforge/rapier2d-compat";
import { MotionError, type Vec } from "./contract.js";
import type { Joint } from "./rules.js";

// [LAW:domain-language] Body-local resolved form of a public Anchor<K>;
// anchor offsets are in the rigid body's own frame, which need not have its
// origin at the centre of mass.
export interface JointAnchor {
  readonly body: RigidBody;
  readonly local: Vec;
}

export interface Clamp {
  readonly strip: SoftBody;
  readonly support: RigidBody;
  readonly particles: readonly number[];
}

// [LAW:types-are-the-program] [LAW:decomposition] One discriminated union in
// joints.ts unifies live ImpulseJoints and welded SoftBody particle clamps
// behind shared lifecycle, power, wake, and restore boundaries.
export type Attachment =
  | { readonly kind: "joint"; readonly joint: ImpulseJoint }
  | ({ readonly kind: "clamp" } & Clamp);

function at([x, y]: Vec): Vector {
  return { x, y };
}

function axisOf(axis: "x" | "y"): Vector {
  return axis === "x" ? { x: 1, y: 0 } : { x: 0, y: 1 };
}

function constraint(joint: Joint, a: JointAnchor, b: JointAnchor) {
  const from = at(a.local),
    to = at(b.local);
  switch (joint.kind) {
    case "spring":
      return JointData.spring(
        joint.length,
        joint.stiffness,
        joint.damping,
        from,
        to,
      );
    case "damper":
      return JointData.spring(0, 0, joint.damping, from, to);
    case "cord":
      return JointData.rope(joint.length, from, to);
    case "pivot":
      return JointData.revolute(from, to);
    case "rail":
      return JointData.prismatic(from, to, axisOf(joint.axis));
    case "weld": {
      // The two points select pieces, even on a cut sheet. A rigid link
      // holds the entire relative pose, so any common frame will do.
      // Use the second origin expressed in the first body's frame.
      const first = a.body,
        second = b.body;
      const p = first.translation(),
        q = second.translation();
      const dx = q.x - p.x,
        dy = q.y - p.y;
      const angle = first.rotation(),
        c = Math.cos(angle),
        s = Math.sin(angle);
      return JointData.fixed(
        { x: c * dx + s * dy, y: c * dy - s * dx },
        second.rotation() - angle,
        { x: 0, y: 0 },
        0,
      );
    }
  }
}

function sameBodies(joint: ImpulseJoint, a: JointAnchor, b: JointAnchor) {
  // [LAW:one-source-of-truth] Removing a static body during fit drops its
  // native joints before connect() reconciles links; isValid() reads Rapier.
  return (
    joint.isValid() &&
    joint.body1().handle === a.body.handle &&
    joint.body2().handle === b.body.handle
  );
}

function sameAnchor(actual: Vector, [x, y]: Vec) {
  return actual.x === Math.fround(x) && actual.y === Math.fround(y);
}

function sameAnchors(
  joint: ImpulseJoint,
  kind: Joint["kind"],
  a: JointAnchor,
  b: JointAnchor,
) {
  // [LAW:one-source-of-truth] A rigid weld locks the acquired relative pose;
  // its endpoints only select which two bodies are joined.
  if (kind === "weld") return true;
  return (
    sameAnchor(joint.anchor1(), a.local) && sameAnchor(joint.anchor2(), b.local)
  );
}

// [LAW:one-source-of-truth] Compare settings in Rapier's float32 domain,
// reading cord limits and rail axes directly from the live ImpulseJoint.
function sameJointSettings(joint: ImpulseJoint, prior: Joint, next: Joint) {
  if (prior.kind !== next.kind) return false;
  switch (next.kind) {
    case "spring":
      return (
        joint instanceof SpringImpulseJoint &&
        prior.kind === "spring" &&
        Math.fround(prior.length) === Math.fround(next.length) &&
        Math.fround(prior.stiffness) === Math.fround(next.stiffness) &&
        Math.fround(prior.damping) === Math.fround(next.damping)
      );
    case "damper":
      return (
        joint instanceof SpringImpulseJoint &&
        prior.kind === "damper" &&
        Math.fround(prior.damping) === Math.fround(next.damping)
      );
    case "cord":
      return (
        joint instanceof RopeImpulseJoint &&
        joint.limitsMax() === Math.fround(next.length)
      );
    case "rail": {
      const expected = axisOf(next.axis);
      const a1 = joint.localAxis1(),
        a2 = joint.localAxis2();
      return (
        a1.x === expected.x &&
        a1.y === expected.y &&
        a2.x === expected.x &&
        a2.y === expected.y
      );
    }
    case "pivot":
    case "weld":
      return true;
  }
}

function isClampLive({ strip, support, particles }: Clamp) {
  if (!strip.isValid() || !support.isValid() || !particles.length) return false;
  const count = strip.numAttachments();
  return particles.every((particle) => {
    for (let i = 0; i < count; i++) {
      if (
        strip.attachmentParticle(i) === particle &&
        strip.attachmentBody(i)?.handle === support.handle
      )
        return true;
    }
    return false;
  });
}

function sameClamp(a: Clamp, b: Clamp) {
  return (
    a.strip.handle === b.strip.handle &&
    a.support.handle === b.support.handle &&
    a.particles.length === b.particles.length &&
    a.particles.every((p, i) => p === b.particles[i]) &&
    isClampLive(a)
  );
}

export function isAttachmentLive(link: Attachment) {
  return link.kind === "clamp" ? isClampLive(link) : link.joint.isValid();
}

export function sameAttachment(
  link: Attachment,
  prior: Joint,
  next: Joint,
  a: JointAnchor,
  b: JointAnchor,
  clamp: Clamp | undefined,
) {
  if (clamp) return link.kind === "clamp" && sameClamp(link, clamp);
  return (
    link.kind === "joint" &&
    sameBodies(link.joint, a, b) &&
    sameJointSettings(link.joint, prior, next) &&
    sameAnchors(link.joint, next.kind, a, b)
  );
}

export function detachAttachment(solver: World, link: Attachment) {
  if (link.kind === "clamp") {
    if (!link.strip.isValid()) return;
    let removed = false;
    for (const id of link.particles)
      removed = link.strip.detachParticle(id) || removed;
    if (removed) {
      solver.wakeUpSoftBody(link.strip, true);
      if (link.support.isValid()) wakeBody(solver, link.support);
    }
    return;
  }
  if (!link.joint.isValid()) return;
  wakeBody(solver, link.joint.body1());
  wakeBody(solver, link.joint.body2());
  solver.removeImpulseJoint(link.joint, false);
}

// [LAW:no-ambient-temporal-coupling] SoftBody particle attachments are keyed by
// particle index, so any clamp being replaced must release its particles first.
export function needsClampRelease(link: Attachment, next: Clamp | undefined) {
  return link.kind === "clamp" && (!next || !sameClamp(link, next));
}

export function attachClamp(solver: World, clamp: Clamp): Attachment {
  for (const id of clamp.particles)
    clamp.strip.attachParticle(id, clamp.support);
  solver.wakeUpSoftBody(clamp.strip, true);
  wakeBody(solver, clamp.support);
  return { kind: "clamp", ...clamp };
}

// [LAW:one-source-of-truth] Update anchors, motor parameters, limits, or axis
// directly on Rapier's existing impulse joint when the kind and bodies match.
export function syncJointAttachment(
  solver: World,
  existing: Attachment | undefined,
  prior: Joint | undefined,
  next: Joint,
  a: JointAnchor,
  b: JointAnchor,
): Attachment {
  const joint = existing?.kind === "joint" ? existing.joint : undefined;
  if (
    existing &&
    joint &&
    prior &&
    prior.kind === next.kind &&
    sameBodies(joint, a, b) &&
    (next.kind !== "spring" && next.kind !== "damper"
      ? next.kind !== "cord" || joint instanceof RopeImpulseJoint
      : joint instanceof SpringImpulseJoint)
  ) {
    const equalSettings = sameJointSettings(joint, prior, next);
    if (equalSettings && sameAnchors(joint, next.kind, a, b)) return existing;
    if (next.kind !== "weld") {
      if (!sameAnchor(joint.anchor1(), a.local)) joint.setAnchor1(at(a.local));
      if (!sameAnchor(joint.anchor2(), b.local)) joint.setAnchor2(at(b.local));
    }
    if (!equalSettings) {
      switch (next.kind) {
        case "spring":
          (joint as SpringImpulseJoint).configureMotorPosition(
            next.length,
            next.stiffness,
            next.damping,
          );
          break;
        case "damper":
          (joint as SpringImpulseJoint).configureMotorPosition(
            0,
            0,
            next.damping,
          );
          break;
        case "cord":
          (joint as RopeImpulseJoint).setLimits(0, next.length);
          break;
        case "rail": {
          const dir = axisOf(next.axis);
          joint.setLocalAxis1(dir);
          joint.setLocalAxis2(dir);
          break;
        }
        case "pivot":
        case "weld":
          break;
      }
    }
    wakeBody(solver, a.body);
    wakeBody(solver, b.body);
    return existing;
  }
  if (existing) detachAttachment(solver, existing);
  const created = solver.createImpulseJoint(
    constraint(next, a, b),
    a.body,
    b.body,
    false,
  );
  wakeBody(solver, a.body);
  wakeBody(solver, b.body);
  return { kind: "joint", joint: created };
}

export function savedJointHandle(link: Attachment): number | undefined {
  if (link.kind !== "joint") return undefined;
  if (!link.joint.isValid())
    throw new MotionError("Cannot capture a detached joint");
  return link.joint.handle;
}

// [LAW:parse-dont-validate] [LAW:no-silent-failure] Validate both impulse
// joint handles and restored soft-body clamps at the snapshot open boundary.
export function restoreJointAttachment(
  solver: World,
  handle: number,
  pair: string,
): Attachment {
  const joint = solver.getImpulseJoint(handle) as ImpulseJoint | null;
  if (!joint || joint.handle !== handle)
    throw new MotionError(`A saved connection lost joint ${pair}`);
  return { kind: "joint", joint };
}

export function restoreClampAttachment(clamp: Clamp, pair: string): Attachment {
  if (!isClampLive(clamp))
    throw new MotionError(`A saved connection lost clamp ${pair}`);
  return { kind: "clamp", ...clamp };
}

function pointMotion(body: RigidBody, local: Vector) {
  const origin = body.translation();
  const angle = body.rotation(),
    c = Math.cos(angle),
    s = Math.sin(angle);
  const point = {
    x: origin.x + c * local.x - s * local.y,
    y: origin.y + s * local.x + c * local.y,
  };
  return { point, velocity: body.velocityAtPoint(point) };
}

// [LAW:one-source-of-truth] Rapier applies the load and stores both bodies and
// local anchors. Estimate dissipated power from the actual relative speed.
export function dampingPower(rule: Joint, link: Attachment) {
  if (
    link.kind !== "joint" ||
    !("damping" in rule) ||
    !rule.damping ||
    !link.joint.isValid()
  )
    return 0;
  const from = pointMotion(link.joint.body1(), link.joint.anchor1()),
    to = pointMotion(link.joint.body2(), link.joint.anchor2());
  const dx = to.point.x - from.point.x,
    dy = to.point.y - from.point.y;
  const square = dx * dx + dy * dy;
  if (!square) return 0;
  const dot =
    dx * (to.velocity.x - from.velocity.x) +
    dy * (to.velocity.y - from.velocity.y);
  return (rule.damping * dot * dot) / square;
}

// [LAW:one-source-of-truth] Rapier's impulse-joint and soft-body sets own
// whether any joint, grip, or clamp currently bears a rigid body.
export function hasAttachment(solver: World, body: RigidBody) {
  return (
    solver.impulseJoints.hasJointsAttachedToRigidBody(body.handle) ||
    solver.softBodies.hasAttachmentsToRigidBody(body.handle)
  );
}

function wakeBody(solver: World, body: RigidBody) {
  const soft = body.softBody();
  if (soft !== null) solver.wakeUpSoftBody(solver.getSoftBody(soft)!, true);
  else if (body.isDynamic()) body.wakeUp();
}

function wakeJointPartners(solver: World, bodyHandle: number) {
  solver.impulseJoints.forEachJointHandleAttachedToRigidBody(
    bodyHandle,
    (handle) => {
      const joint = solver.getImpulseJoint(handle)!;
      const a = joint.body1(),
        b = joint.body2();
      wakeBody(solver, a.handle === bodyHandle ? b : a);
    },
  );
}

// [LAW:one-source-of-truth] One wake propagation traverses Rapier's live
// attachments directly, waking the body, its contacting neighbors, and every
// direct dynamic partner without a parallel link set in Motion.
export function wakeJoined(
  solver: World,
  target: RigidBody | SoftBody,
  solid?: { wakeNeighbors(): void },
) {
  const hasJoints = solver.impulseJoints.len() > 0;
  if ("numParticles" in target) {
    solver.wakeUpSoftBody(target, true);
    solid?.wakeNeighbors();
    for (let i = 0, n = target.numAttachments(); i < n; i++) {
      const support = target.attachmentBody(i);
      if (support) wakeBody(solver, support);
    }
    if (hasJoints) {
      for (let c = 0, n = target.numClusters(); c < n; c++) {
        const proxy = target.clusterProxy(c);
        if (proxy) wakeJointPartners(solver, proxy.handle);
      }
    }
    return;
  }
  wakeBody(solver, target);
  solid?.wakeNeighbors();
  if (hasJoints) wakeJointPartners(solver, target.handle);
  if (solver.softBodies.hasAttachmentsToRigidBody(target.handle)) {
    solver.forEachSoftBody((soft) => {
      for (let i = 0, n = soft.numAttachments(); i < n; i++) {
        if (soft.attachmentBody(i)?.handle === target.handle) {
          solver.wakeUpSoftBody(soft, true);
          break;
        }
      }
    });
  }
}
