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
  | { readonly kind: "awaiting" | "missing" | "receiving" };

// [LAW:one-source-of-truth] Rapier's snapshot already stores every joint's
// bodies, local anchors, motors, limits, and soft-body particle attachments;
// Motion retains each rule's binding in attachment order. A clamp has no
// joint handle, but can become a rigid weld in the same slot after rupture.
type SavedBinding = number | "clamp";
type SavedJoints = ReadonlyMap<Owner, ReadonlyMap<string, SavedBinding>>;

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
      readonly anchors: readonly [ResolvedEndpoint, ResolvedEndpoint];
    };

type Mounted = { readonly kind: "clamp" } & Clamp;

type Attachment =
  | { readonly kind: "joint"; readonly joint: ImpulseJoint }
  | Mounted;

function at([x, y]: Vec): Vector {
  return { x, y };
}

function axisOf(axis: "x" | "y"): Vector {
  return axis === "x" ? { x: 1, y: 0 } : { x: 0, y: 1 };
}

// [LAW:one-source-of-truth] A weld on an elastic strip holds the whole
// selected cross section rather than only its average cluster frame.
function clamping(
  jointKind: Joint["kind"],
  reach: readonly [EndpointReach, EndpointReach],
  clamped: Map<number, Set<number>>,
): Clamp | undefined {
  if (jointKind !== "weld") return undefined;
  if (reach.some((end) => end.kind === "awaiting" || end.kind === "missing"))
    return;
  const [a, b] = reach.map((end) =>
    end.kind === "attached" ? end.endpoint : undefined,
  );
  const elastic =
    a?.kind === "elastic" ? a : b?.kind === "elastic" ? b : undefined;
  if (!elastic) return undefined;
  const support = elastic === a ? b : a;
  if (support?.kind === "elastic")
    throw new MotionError("An elastic weld needs a rigid support");
  // [LAW:single-enforcer] A weld claims the section even while the
  // other end is approaching. Reject conflicts at the edit, before a
  // later lock could overwrite a particle attachment during a step.
  const used = clamped.get(elastic.soft.handle) ?? new Set<number>();
  for (const id of elastic.clampParticles) {
    if (used.has(id))
      throw new MotionError("A cross section can only be welded once");
    used.add(id);
  }
  clamped.set(elastic.soft.handle, used);
  if (!support) return;
  return {
    strip: elastic.soft,
    particles: elastic.clampParticles,
    support: support.body,
    clamps: support.clamps,
  };
}

// A rigid weld holds the second body's origin and orientation in the
// first body's frame. Refit that frame only when an endpoint changes body.
function weldFrame(first: RigidBody, second: RigidBody): [Vector, number] {
  return [
    first.localPoint(second.translation()),
    second.rotation() - first.rotation(),
  ];
}

export function constraint(joint: Joint, a: JointAnchor, b: JointAnchor) {
  const from = at(a.local),
    to = at(b.local);
  switch (joint.kind) {
    case "spring":
    case "damper":
      return JointData.spring(
        joint.length,
        joint.stiffness,
        joint.damping,
        from,
        to,
      );
    case "cord":
      return JointData.rope(joint.length, from, to);
    case "pivot":
      return JointData.revolute(from, to);
    case "rail":
      return JointData.prismatic(from, to, axisOf(joint.axis));
    case "weld":
      return JointData.fixed(...weldFrame(a.body, b.body), { x: 0, y: 0 }, 0);
  }
}

function sameAnchor(actual: Vector, [x, y]: Vec) {
  return actual.x === Math.fround(x) && actual.y === Math.fround(y);
}

// Joint setters invalidate the solver even when given the current value.
// Compare in Rapier's precision and defer only the writes that matter.
function settingsEdit(
  joint: ImpulseJoint,
  rule: Joint,
): (() => void) | undefined {
  switch (rule.kind) {
    case "spring":
    case "damper": {
      if (!(joint instanceof SpringImpulseJoint))
        throw new MotionError("Expected a spring joint");
      const motor = joint.motor();
      const { length, stiffness, damping } = rule;
      if (
        motor?.targetPos === Math.fround(length) &&
        motor.stiffness === Math.fround(stiffness) &&
        motor.damping === Math.fround(damping)
      )
        return;
      return () => joint.configureMotorPosition(length, stiffness, damping);
    }
    case "cord":
      if (!(joint instanceof RopeImpulseJoint))
        throw new MotionError("Expected a rope joint");
      if (joint.limitsMax() === Math.fround(rule.length)) return;
      return () => joint.setLimits(0, rule.length);
    case "rail": {
      const dir = axisOf(rule.axis);
      const first = joint.localAxis1(),
        second = joint.localAxis2();
      if (
        first.x === dir.x &&
        first.y === dir.y &&
        second.x === dir.x &&
        second.y === dir.y
      )
        return;
      return () => {
        joint.setLocalAxis1(dir);
        joint.setLocalAxis2(dir);
      };
    }
    case "pivot":
    case "weld":
      return;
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

// [LAW:single-enforcer] Layout joints move both ends. For a pointer spring
// the second end belongs to the pointer and only its material end refits.
export function jointEdit(
  solver: World,
  joint: ImpulseJoint,
  rule: Joint,
  a: JointAnchor,
  b?: JointAnchor,
): (() => void) | undefined {
  const oldA = joint.body1(),
    oldB = joint.body2();
  const rebind =
    oldA.handle !== a.body.handle || (b && oldB.handle !== b.body.handle);
  const weld = rule.kind === "weld";
  const moveA = !weld && !sameAnchor(joint.anchor1(), a.local);
  const moveB = !weld && b && !sameAnchor(joint.anchor2(), b.local);
  const edit = settingsEdit(joint, rule);
  if (!rebind && !moveA && !moveB && !edit) return;
  return () => {
    if (rebind) {
      const second = b?.body ?? oldB;
      if (!joint.setBodies(a.body, second, false))
        throw new MotionError("Cannot transfer a detached joint");
      if (weld) joint.setLocalFrame1(...weldFrame(a.body, second));
      if (oldA.handle !== a.body.handle) wakeBody(solver, oldA);
      if (b && oldB.handle !== b.body.handle) wakeBody(solver, oldB);
    }
    if (moveA) joint.setAnchor1(at(a.local));
    if (moveB) joint.setAnchor2(at(b.local));
    edit?.();
    wakeBody(solver, a.body);
    if (b) wakeBody(solver, b.body);
  };
}

type Mount = () => Attachment;

function reconcile(
  solver: World,
  link: Attachment | undefined,
  next: ResolvedLink,
): Mount | undefined {
  if (next.kind === "clamp") {
    const clamp = next.clamp;
    if (link?.kind === "clamp" && sameClamp(link, clamp)) return;
    return () => {
      for (const id of clamp.particles)
        clamp.strip.attachParticle(id, clamp.support);
      solver.wakeUpSoftBody(clamp.strip, true);
      wakeBody(solver, clamp.support);
      return clamp.clamps.adopt(clamp);
    };
  }

  const [a, b] = next.anchors;
  const rule = next.joint;
  if (link?.kind === "joint" && link.joint.isValid()) {
    const edit = jointEdit(solver, link.joint, rule, a, b);
    if (!edit) return;
    return () => {
      edit();
      return link;
    };
  }
  return () => {
    const joint = solver.createImpulseJoint(
      constraint(rule, a, b),
      a.body,
      b.body,
      false,
    );
    wakeBody(solver, a.body);
    wakeBody(solver, b.body);
    return { kind: "joint", joint };
  };
}

function pointMotion(body: RigidBody, local: Vector) {
  const point = body.worldPoint(local);
  return { point, velocity: body.velocityAtPoint(point) };
}

function dampingPower(
  damping: number,
  link: Extract<Attachment, { kind: "joint" }>,
) {
  const from = pointMotion(link.joint.body1(), link.joint.anchor1()),
    to = pointMotion(link.joint.body2(), link.joint.anchor2());
  const dx = to.point.x - from.point.x,
    dy = to.point.y - from.point.y;
  const square = dx * dx + dy * dy;
  if (!square) return 0;
  const dot =
    dx * (to.velocity.x - from.velocity.x) +
    dy * (to.velocity.y - from.velocity.y);
  return (damping * dot * dot) / square;
}

// [LAW:decomposition] [LAW:no-ambient-temporal-coupling] Encapsulate live
// ImpulseJoint and SoftBody particle-clamp state, two-phase clamp release
// ordering, and snapshot reconnection inside one owner so callers cannot
// misorder particle detachments or forget clamp restoration.
export class Joints<K> {
  private readonly links = new Map<Owner, Map<string, Attachment>>();
  // [LAW:one-source-of-truth] Bind thermal participants at topology edits.
  // Rapier's motor impulse includes spring work. Only its viscous term
  // dissipates heat, sampled at the actual pre- and post-step velocities.
  private readonly sources: Array<{
    readonly kind: "damping";
    readonly participantGroups: ReadonlyArray<readonly number[]>;
    readonly readPower: () => number;
  }> = [];

  constructor(private readonly solver: World) {}

  get dampingSources(): Readonly<typeof this.sources> {
    return this.sources;
  }

  clear() {
    this.links.clear();
    this.sources.length = 0;
  }

  capture(): SavedJoints {
    const handles = new Map<Owner, Map<string, SavedBinding>>();
    for (const [owner, owned] of this.links) {
      const pairs = new Map<string, SavedBinding>();
      for (const [pair, link] of owned) {
        if (link.kind === "joint" && !link.joint.isValid())
          throw new MotionError("Cannot capture a detached joint");
        pairs.set(pair, link.kind === "joint" ? link.joint.handle : "clamp");
      }
      handles.set(owner, pairs);
    }
    return handles;
  }

  restore(
    handles: SavedJoints,
    connections: Connections<K>,
    resolveEndpoint: (anchor: Anchor<K>) => EndpointReach,
  ) {
    const attachments = new Map<SoftBody, Map<number, number>>();
    const desired = this.resolve(connections, resolveEndpoint);
    // Adopt the snapshot's native attachments without even a same-value write.
    for (const [owner, pairs] of handles) {
      const owned = new Map<string, Attachment>();
      for (const [pair, handle] of pairs) {
        const next = desired.get(owner)?.get(pair);
        if (handle !== "clamp") {
          const joint = this.solver.getImpulseJoint(handle);
          if (next?.kind !== "joint" || !joint || joint.handle !== handle)
            throw new MotionError(`A saved connection lost joint ${pair}`);
          owned.set(pair, { kind: "joint", joint });
          continue;
        }
        if (next?.kind !== "clamp")
          throw new MotionError(`A saved connection lost clamp ${pair}`);
        const { clamp } = next;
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
        owned.set(pair, clamp.clamps.adopt(clamp));
      }
      this.links.set(owner, owned);
    }
    this.bindDamping(desired);
  }

  private resolve(
    connections: Connections<K>,
    resolveEndpoint: (anchor: Anchor<K>) => EndpointReach,
    previous?: Connections<K>,
  ) {
    const items = new Map<Owner, Map<string, ResolvedLink>>();
    const clamped = new Map<number, Set<number>>();
    for (const [owner, owned] of connections) {
      for (const [pair, connection] of owned) {
        const reach = [
          resolveEndpoint(connection.ends[0]),
          resolveEndpoint(connection.ends[1]),
        ] as const;
        if (previous && !previous.get(owner)?.has(pair)) {
          for (const [i, end] of reach.entries()) {
            if (end.kind === "missing") {
              const { key } = connection.ends[i]!;
              throw new RuleConflict(
                String(key),
                `A connection point misses the material of ${key}`,
              );
            }
          }
        }
        const clamp = clamping(connection.joint.kind, reach, clamped);
        const [a, b] = reach;
        if (a.kind !== "attached" || b.kind !== "attached") continue;
        if (a.endpoint.body.handle === b.endpoint.body.handle) continue;
        const pairs = items.get(owner) ?? new Map<string, ResolvedLink>();
        pairs.set(
          pair,
          clamp
            ? { kind: "clamp", clamp }
            : {
                kind: "joint",
                joint: connection.joint,
                anchors: [a.endpoint, b.endpoint],
              },
        );
        items.set(owner, pairs);
      }
    }
    return items;
  }

  // Validate every endpoint before advancing. An advance can split material,
  // so apply only a fresh reconciliation against the resulting topology.
  wouldChange(
    previous: Connections<K>,
    connections: Connections<K>,
    resolveEndpoint: (a: Anchor<K>) => EndpointReach,
  ) {
    return (
      this.changes(this.resolve(connections, resolveEndpoint, previous))
        .length !== 0
    );
  }

  private changes(desired: Map<Owner, Map<string, ResolvedLink>>) {
    const release: Array<() => void> = [];
    const apply: Array<() => void> = [];
    for (const [owner, owned] of this.links) {
      for (const [pair, link] of owned) {
        if (desired.get(owner)?.has(pair)) continue;
        release.push(() => {
          detachAttachment(this.solver, link);
          owned.delete(pair);
          if (!owned.size) this.links.delete(owner);
        });
      }
    }
    for (const [owner, pairs] of desired) {
      for (const [pair, target] of pairs) {
        const link = this.links.get(owner)?.get(pair);
        const mount = reconcile(this.solver, link, target);
        if (!mount) continue;
        // detachParticle removes every attachment on that particle. Release
        // all replaced clamps before the first successor can be installed.
        if (link && (link.kind === "clamp" || target.kind === "clamp"))
          release.push(() => detachAttachment(this.solver, link));
        apply.push(() => {
          const owned = this.links.get(owner) ?? new Map<string, Attachment>();
          owned.set(pair, mount());
          this.links.set(owner, owned);
        });
      }
    }
    return release.concat(apply);
  }

  sync(
    connections: Connections<K>,
    resolveEndpoint: (anchor: Anchor<K>) => EndpointReach,
  ) {
    const desired = this.resolve(connections, resolveEndpoint);
    const edits = this.changes(desired);
    if (!edits.length) return;
    for (const apply of edits) apply();
    this.bindDamping(desired);
  }

  // A selector can reorder unchanged rules without changing the physical
  // world. Sample and report transfers in the world's attachment order.
  private bindDamping(desired: Map<Owner, Map<string, ResolvedLink>>) {
    this.sources.length = 0;
    for (const [owner, pairs] of this.links)
      for (const [pair, link] of pairs)
        this.observeDamping(link, desired.get(owner)!.get(pair)!);
  }

  private observeDamping(link: Attachment, target: ResolvedLink) {
    if (
      link.kind !== "joint" ||
      target.kind !== "joint" ||
      !(link.joint instanceof SpringImpulseJoint)
    )
      return;
    const damping = link.joint.motor()?.damping;
    if (!damping) return;
    this.sources.push({
      kind: "damping",
      participantGroups: target.anchors.map(({ partId }) => [partId]),
      readPower: () => dampingPower(damping, link),
    });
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
