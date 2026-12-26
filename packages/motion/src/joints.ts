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
import {
  RuleConflict,
  type Anchor,
  type Connection,
  type Connections,
  type Joint,
  type Owner,
} from "./rules.js";

// [LAW:domain-language] Body-local resolved form of a public Anchor<K>;
// anchor offsets are in the rigid body's own frame, which need not have its
// origin at the centre of mass.
export interface JointAnchor {
  readonly body: RigidBody;
  readonly local: Vec;
}

export type ResolvedEndpoint = JointAnchor & {
  readonly partId: number;
} & (
    | { readonly kind: "rigid"; readonly clamps: Clamps }
    | {
        readonly kind: "elastic";
        readonly soft: SoftBody;
        readonly clampParticles: readonly number[];
      }
  );

// [LAW:types-are-the-program] Where one declared end of a connection lies.
// Unmeasured, coasting and ruptured-away material awaits; intact measured
// material with nothing under the point misses it.
export type EndpointReach =
  | { readonly kind: "attached"; readonly endpoint: ResolvedEndpoint }
  | { readonly kind: "awaiting" | "missing" };

// [LAW:one-source-of-truth] Rapier's snapshot already stores every joint's
// bodies, local anchors, motors, limits, and soft-body particle attachments;
// Motion persists only the handle binding each rule key to its ImpulseJoint.
interface SavedJoint {
  readonly owner: Owner;
  readonly pair: string;
  readonly handle: number;
}

interface Clamp {
  readonly strip: SoftBody;
  readonly support: RigidBody;
  readonly clamps: Clamps;
  readonly particles: readonly number[];
}

type ResolvedLink =
  | { readonly kind: "clamp"; readonly clamp: Clamp }
  | {
      readonly kind: "joint";
      readonly joint: Joint;
      readonly anchors: readonly [JointAnchor, JointAnchor];
    };

type Mounted = { readonly kind: "clamp" } & Clamp;

type Attachment =
  | { readonly kind: "joint"; readonly joint: ImpulseJoint }
  | Mounted;

const planBrand = Symbol("jointPlan");
export interface JointPlan {
  readonly [planBrand]: ReadonlyArray<{
    readonly owner: Owner;
    readonly pair: string;
    readonly resolved: ResolvedLink;
  }>;
}

function at([x, y]: Vec): Vector {
  return { x, y };
}

function axisOf(axis: "x" | "y"): Vector {
  return axis === "x" ? { x: 1, y: 0 } : { x: 0, y: 1 };
}

const f32Eq = (a: number, b: number) => Math.fround(a) === Math.fround(b);

// [LAW:one-source-of-truth] A weld on an elastic strip holds the whole
// selected cross section rather than only its average cluster frame.
function clamping(
  jointKind: Joint["kind"],
  a: ResolvedEndpoint,
  b: ResolvedEndpoint,
): Clamp | undefined {
  if (jointKind !== "weld") return undefined;
  const elastic =
    a.kind === "elastic" ? a : b.kind === "elastic" ? b : undefined;
  if (!elastic) return undefined;
  const support = elastic === a ? b : a;
  if (support.kind === "elastic")
    throw new MotionError("An elastic weld needs a rigid support");
  return {
    strip: elastic.soft,
    particles: elastic.clampParticles,
    support: support.body,
    clamps: support.clamps,
  };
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
  if (kind === "weld") return true;
  return (
    sameAnchor(joint.anchor1(), a.local) && sameAnchor(joint.anchor2(), b.local)
  );
}

function sameJointSettings(joint: ImpulseJoint, prior: Joint, next: Joint) {
  if (prior.kind !== next.kind) return false;
  switch (next.kind) {
    case "spring":
      return (
        joint instanceof SpringImpulseJoint &&
        prior.kind === "spring" &&
        f32Eq(prior.length, next.length) &&
        f32Eq(prior.stiffness, next.stiffness) &&
        f32Eq(prior.damping, next.damping)
      );
    case "damper":
      return (
        joint instanceof SpringImpulseJoint &&
        prior.kind === "damper" &&
        f32Eq(prior.damping, next.damping)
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

function isClampLive(link: Mounted) {
  return (
    link.clamps.has(link) && link.strip.isValid() && link.support.isValid()
  );
}

function sameClamp(a: Mounted, b: Clamp) {
  return (
    a.strip.handle === b.strip.handle &&
    a.support.handle === b.support.handle &&
    a.particles.length === b.particles.length &&
    a.particles.every((p, i) => p === b.particles[i]) &&
    isClampLive(a)
  );
}

function sameAttachment(link: Attachment, prior: Joint, next: ResolvedLink) {
  if (next.kind === "clamp")
    return link.kind === "clamp" && sameClamp(link, next.clamp);
  const [a, b] = next.anchors;
  return (
    link.kind === "joint" &&
    sameBodies(link.joint, a, b) &&
    sameJointSettings(link.joint, prior, next.joint) &&
    sameAnchors(link.joint, next.joint.kind, a, b)
  );
}

// [LAW:single-enforcer] A support owns the release of its clamps, including
// when it leaves the world before the next joint reconciliation. A restored
// world already has the native attachments, so only adopt their ownership.
export class Clamps {
  private readonly mounted = new Set<Mounted>();

  has(link: Mounted) {
    return this.mounted.has(link);
  }

  get held() {
    return this.mounted.size !== 0;
  }

  adopt(clamp: Clamp): Mounted {
    const link: Mounted = { kind: "clamp", ...clamp };
    this.mounted.add(link);
    return link;
  }

  wake(solver: World) {
    for (const { strip } of this.mounted)
      if (strip.isValid()) solver.wakeUpSoftBody(strip, true);
  }

  release(solver: World, link: Mounted) {
    if (!this.mounted.delete(link) || !link.strip.isValid()) return;
    for (const id of link.particles) link.strip.detachParticle(id);
    solver.wakeUpSoftBody(link.strip, true);
    wakeBody(solver, link.support);
  }

  clear(solver: World) {
    for (const link of this.mounted) this.release(solver, link);
  }
}

function detachAttachment(solver: World, link: Attachment) {
  if (link.kind === "clamp") return link.clamps.release(solver, link);
  if (!link.joint.isValid()) return;
  wakeBody(solver, link.joint.body1());
  wakeBody(solver, link.joint.body2());
  solver.removeImpulseJoint(link.joint, false);
}

function syncAttachment(
  solver: World,
  existing: Attachment | undefined,
  prior: Joint | undefined,
  next: ResolvedLink,
): Attachment {
  if (next.kind === "clamp") {
    if (existing) return existing;
    for (const id of next.clamp.particles)
      next.clamp.strip.attachParticle(id, next.clamp.support);
    solver.wakeUpSoftBody(next.clamp.strip, true);
    wakeBody(solver, next.clamp.support);
    return next.clamp.clamps.adopt(next.clamp);
  }
  const [a, b] = next.anchors;
  const rule = next.joint;
  const joint = existing?.kind === "joint" ? existing.joint : undefined;
  if (
    existing &&
    joint &&
    prior?.kind === rule.kind &&
    sameBodies(joint, a, b)
  ) {
    const equalSettings = sameJointSettings(joint, prior, rule);
    if (equalSettings && sameAnchors(joint, rule.kind, a, b)) return existing;
    if (rule.kind !== "weld") {
      if (!sameAnchor(joint.anchor1(), a.local)) joint.setAnchor1(at(a.local));
      if (!sameAnchor(joint.anchor2(), b.local)) joint.setAnchor2(at(b.local));
    }
    if (!equalSettings) {
      if (rule.kind === "spring" && joint instanceof SpringImpulseJoint)
        joint.configureMotorPosition(rule.length, rule.stiffness, rule.damping);
      else if (rule.kind === "damper" && joint instanceof SpringImpulseJoint)
        joint.configureMotorPosition(0, 0, rule.damping);
      else if (rule.kind === "cord" && joint instanceof RopeImpulseJoint)
        joint.setLimits(0, rule.length);
      else if (rule.kind === "rail") {
        const dir = axisOf(rule.axis);
        joint.setLocalAxis1(dir);
        joint.setLocalAxis2(dir);
      }
    }
    wakeBody(solver, a.body);
    wakeBody(solver, b.body);
    return existing;
  }
  if (existing) detachAttachment(solver, existing);
  const created = solver.createImpulseJoint(
    constraint(rule, a, b),
    a.body,
    b.body,
    false,
  );
  wakeBody(solver, a.body);
  wakeBody(solver, b.body);
  return { kind: "joint", joint: created };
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

function dampingPower(rule: Joint, link: Attachment) {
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

// [LAW:decomposition] [LAW:no-ambient-temporal-coupling] Encapsulate live
// ImpulseJoint and SoftBody particle-clamp state, two-phase clamp release
// ordering, and snapshot reconnection inside one owner so callers cannot
// misorder particle detachments or forget clamp restoration.
export class Joints<K> {
  private links = new Map<Owner, Map<string, Attachment>>();
  private installed: Connections<K> = new Map();

  constructor(private readonly solver: World) {}

  clear() {
    this.links.clear();
  }

  capture(): SavedJoint[] {
    const out: SavedJoint[] = [];
    for (const [owner, owned] of this.links)
      for (const [pair, link] of owned) {
        if (link.kind !== "joint") continue;
        if (!link.joint.isValid())
          throw new MotionError("Cannot capture a detached joint");
        out.push({ owner, pair, handle: link.joint.handle });
      }
    return out;
  }

  restore(
    savedJoints: readonly SavedJoint[],
    connections: Connections<K>,
    resolveEndpoint: (anchor: Anchor<K>) => EndpointReach,
  ) {
    this.installed = connections;
    const attachments = new Map<SoftBody, Map<number, number>>();
    const bind = (owner: Owner, pair: string, link: Attachment) => {
      const owned = this.links.get(owner) ?? new Map<string, Attachment>();
      owned.set(pair, link);
      this.links.set(owner, owned);
    };
    for (const { owner, pair, handle } of savedJoints) {
      const joint = this.solver.getImpulseJoint(handle) as ImpulseJoint | null;
      if (!joint || joint.handle !== handle)
        throw new MotionError(`A saved connection lost joint ${pair}`);
      bind(owner, pair, { kind: "joint", joint });
    }
    for (const [owner, rules] of connections) {
      for (const [pair, connection] of rules) {
        if (
          connection.joint.kind !== "weld" ||
          this.links.get(owner)?.has(pair)
        )
          continue;
        const a = resolveEndpoint(connection.ends[0]),
          b = resolveEndpoint(connection.ends[1]);
        if (a.kind !== "attached" || b.kind !== "attached") continue;
        const clamp = clamping("weld", a.endpoint, b.endpoint);
        if (!clamp) continue;
        let byParticle = attachments.get(clamp.strip);
        if (!byParticle) {
          byParticle = new Map();
          attachments.set(clamp.strip, byParticle);
          for (let i = 0, n = clamp.strip.numAttachments(); i < n; i++) {
            const support = clamp.strip.attachmentBody(i);
            if (support)
              byParticle.set(clamp.strip.attachmentParticle(i), support.handle);
          }
        }
        if (
          !clamp.particles.every(
            (id) => byParticle.get(id) === clamp.support.handle,
          )
        )
          throw new MotionError(`A saved connection lost clamp ${pair}`);
        bind(owner, pair, clamp.clamps.adopt(clamp));
      }
    }
  }

  plan(
    connections: Connections<K>,
    resolveEndpoint: (anchor: Anchor<K>) => EndpointReach,
    rejectNewMisses = false,
  ): JointPlan {
    const items: Array<{
      readonly owner: Owner;
      readonly pair: string;
      readonly resolved: ResolvedLink;
    }> = [];
    const clamped = new Map<number, Set<number>>();
    for (const [owner, owned] of connections) {
      for (const [pair, connection] of owned) {
        const reach = [
          resolveEndpoint(connection.ends[0]),
          resolveEndpoint(connection.ends[1]),
        ] as const;
        if (rejectNewMisses) {
          for (const [i, end] of reach.entries()) {
            if (
              end.kind === "missing" &&
              !this.installed.get(owner)?.has(pair)
            ) {
              const { key } = connection.ends[i]!;
              throw new RuleConflict(
                String(key),
                `A connection point misses the material of ${key}`,
              );
            }
          }
        }
        const [a, b] = reach;
        if (a.kind !== "attached" || b.kind !== "attached") continue;
        const clamp = clamping(connection.joint.kind, a.endpoint, b.endpoint);
        if (a.endpoint.body.handle === b.endpoint.body.handle) continue;
        if (clamp) {
          // [LAW:single-enforcer] Check every clamped particle in the cross
          // section so overlapping welds cannot overwrite Rapier attachments.
          const used = clamped.get(clamp.strip.handle) ?? new Set<number>();
          for (const id of clamp.particles) {
            if (used.has(id))
              throw new MotionError("A cross section can only be welded once");
          }
          for (const id of clamp.particles) used.add(id);
          clamped.set(clamp.strip.handle, used);
        }
        items.push({
          owner,
          pair,
          resolved: clamp
            ? { kind: "clamp", clamp }
            : {
                kind: "joint",
                joint: connection.joint,
                anchors: [a.endpoint, b.endpoint],
              },
        });
      }
    }
    return { [planBrand]: items };
  }

  wouldChange(plan: JointPlan): boolean {
    let kept = 0;
    for (const { owner, pair, resolved } of plan[planBrand]) {
      const prior = this.links.get(owner)?.get(pair);
      const priorRule = this.installed.get(owner)?.get(pair);
      if (
        !prior ||
        !priorRule ||
        !sameAttachment(prior, priorRule.joint, resolved)
      )
        return true;
      kept++;
    }
    let live = 0;
    for (const owned of this.links.values())
      for (const link of owned.values())
        if (link.kind === "clamp" ? isClampLive(link) : link.joint.isValid())
          live++;
    return live !== kept;
  }

  sync(
    connections: Connections<K>,
    resolveEndpoint: (anchor: Anchor<K>) => EndpointReach,
  ) {
    const items = this.plan(connections, resolveEndpoint)[planBrand];
    const planned = new Map<Owner, Map<string, ResolvedLink>>();
    for (const { owner, pair, resolved } of items) {
      const pairs = planned.get(owner) ?? new Map<string, ResolvedLink>();
      pairs.set(pair, resolved);
      planned.set(owner, pairs);
    }
    // Release removed rules and changed particle clamps before installing
    // successors so particle-indexed soft-body attachments never collide.
    for (const [owner, owned] of this.links) {
      const keep = planned.get(owner);
      for (const [pair, link] of owned) {
        const nextLink = keep?.get(pair);
        const replaceClamp =
          link.kind === "clamp" &&
          (nextLink?.kind !== "clamp" || !sameClamp(link, nextLink.clamp));
        if (nextLink && !replaceClamp) continue;
        detachAttachment(this.solver, link);
        owned.delete(pair);
      }
      if (!owned.size) this.links.delete(owner);
    }
    const next = new Map<Owner, Map<string, Attachment>>();
    for (const { owner, pair, resolved } of items) {
      const prior = this.links.get(owner)?.get(pair);
      const priorJoint = this.installed.get(owner)?.get(pair)?.joint;
      const owned = next.get(owner) ?? new Map<string, Attachment>();
      owned.set(pair, syncAttachment(this.solver, prior, priorJoint, resolved));
      next.set(owner, owned);
    }
    this.links = next;
    this.installed = connections;
  }

  dampingSources(resolveEndpoint: (anchor: Anchor<K>) => EndpointReach) {
    if (!this.links.size) return [];
    const sources: Array<{
      readonly kind: "damping";
      readonly participantGroups: ReadonlyArray<readonly number[]>;
      readonly readPower: () => number;
    }> = [];
    for (const [owner, owned] of this.links) {
      const rules = this.installed.get(owner)!;
      for (const [pair, link] of owned) {
        const connection: Connection<K> = rules.get(pair)!;
        if (!("damping" in connection.joint) || !connection.joint.damping)
          continue;
        const participantGroups: Array<readonly number[]> = [];
        for (const anchor of connection.ends) {
          const reach = resolveEndpoint(anchor);
          if (reach.kind === "attached")
            participantGroups.push([reach.endpoint.partId]);
        }
        const joint = connection.joint;
        sources.push({
          kind: "damping",
          participantGroups,
          readPower: () => dampingPower(joint, link),
        });
      }
    }
    return sources;
  }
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

// Wake direct partners through Rapier's joint adjacency and the clamps
// owned by this support. No unrelated soft body needs inspection.
export function wakeJoined(
  solver: World,
  target: { readonly body: RigidBody; readonly clamps: Clamps } | SoftBody,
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
  wakeBody(solver, target.body);
  solid?.wakeNeighbors();
  if (hasJoints) wakeJointPartners(solver, target.body.handle);
  target.clamps.wake(solver);
}
