import {
  JointData,
  type Collider,
  type RigidBody,
  type World,
} from "@dimforge/rapier2d-compat";
import type { Vec } from "./contract.js";
import { pixelsPerMetre, type Bounds, type Cut } from "./geometry.js";
import { constraint } from "./joints.js";
import { footprint } from "./solids.js";

interface Material {
  readonly body: RigidBody;
  readonly pivotPx: Vec;
  readonly radius: number;
  readonly cut: Cut;
}

// [LAW:types-are-the-program] The handle values belong to the same snapshot
// as the piece. A lock keeps the exact receiving face reserved.
export type Attachment =
  | {
      readonly kind: "approach";
      readonly springs: readonly number[];
      readonly backing: number;
      readonly centre: Vec;
    }
  | {
      readonly kind: "seated";
      readonly lock: number;
      readonly backing: number;
    };

export interface Arrival<R> {
  readonly piece: R;
  attachment: Attachment;
}

const frequency = 40; // rad/s

// [LAW:one-source-of-truth] Clearance and attachment both address the
// physical cut in sheet coordinates, even when its centre of mass is offset.
export function receivingFace(solver: World, cut: Cut, sheet: Bounds) {
  const [a, b] = cut.interval;
  const [w, h] = sheet.sizePx;
  const face = footprint(cut, sheet);
  return solver.createCollider(
    face
      .setTranslation(
        (sheet.originPx[0] + ((a + b) * w) / 2) / pixelsPerMetre +
          face.translation.x,
        (sheet.originPx[1] + h / 2) / pixelsPerMetre + face.translation.y,
      )
      .setSensor(true)
      .setCollisionGroups(0),
  );
}

export function attract(
  solver: World,
  origin: RigidBody,
  piece: Material,
  sheet: Bounds,
  moving?: Extract<Attachment, { kind: "approach" }>,
): Attachment {
  const { body, pivotPx, cut } = piece;
  const x = (sheet.originPx[0] + pivotPx[0]) / pixelsPerMetre;
  const y = (sheet.originPx[1] + pivotPx[1]) / pixelsPerMetre;
  const com = body.localCom();
  const mass = body.mass();
  // [LAW:one-source-of-truth] Two equal springs a radius of gyration
  // either side of the centre give translation and small rotations the
  // same natural frequency. Axial dampers alone leave orbital motion.
  const r = Math.sqrt(body.principalInertia() / mass);
  if (moving) {
    // [LAW:no-ambient-temporal-coupling] A translation preserves native
    // spring impulses. Set absolute anchors so display rounding cannot drift.
    const offset = body.collider(0).translationWrtParent()!;
    solver
      .getCollider(moving.backing)
      .setTranslation({ x: x - com.x + offset.x, y: y - com.y + offset.y });
    for (const [index, handle] of moving.springs.entries())
      solver.getImpulseJoint(handle).setAnchor1({ x: x + (index ? r : -r), y });
    body.wakeUp();
    return { ...moving, centre: [x, y] };
  }
  const springs = [-r, r].map((arm) => {
    const joint = constraint(
      {
        kind: "spring",
        length: 0,
        stiffness: (mass * frequency ** 2) / 2,
        damping: mass * frequency * 0.2,
      },
      { body: origin, local: [x + arm, y] },
      { body, local: [com.x + arm, com.y] },
    );
    return solver.createImpulseJoint(joint, origin, body, true).handle;
  });
  body.setLinearDamping(1.2 * frequency);
  body.setAngularDamping(1.2 * frequency);
  // The prescribed support carries the weight during approach.
  body.setGravityScale(0, true);

  // The adhesive face lies behind the flight plane. It can receive
  // material anywhere on its actual cut without obstructing the path.
  const backing = receivingFace(solver, cut, sheet);
  return { kind: "approach", springs, backing: backing.handle, centre: [x, y] };
}

function removeSprings(
  solver: World,
  approach: Extract<Attachment, { kind: "approach" }>,
) {
  for (const handle of approach.springs)
    solver.removeImpulseJoint(solver.getImpulseJoint(handle), true);
}

export function detach(solver: World, attachment: Attachment) {
  solver.removeCollider(solver.getCollider(attachment.backing), false);
  if (attachment.kind === "seated") {
    solver.removeImpulseJoint(solver.getImpulseJoint(attachment.lock), true);
    return;
  }
  removeSprings(solver, attachment);
}

export interface Candidate {
  readonly collider: Collider;
  readonly backing: Collider;
  seat(): void;
}

export function candidate<R extends Material>(
  solver: World,
  origin: RigidBody,
  arrival: Arrival<R>,
  seated: (seat: Extract<Attachment, { kind: "seated" }>) => void,
): Candidate | undefined {
  const {
    attachment,
    piece: { body, radius },
  } = arrival;
  if (attachment.kind !== "approach") return;
  const [x, y] = attachment.centre;
  const p = body.worldCom();
  // The outermost point must be within the adhesive's 60 µm registration
  // range and moving below 4 mm/s, including its tangential speed.
  if (
    Math.hypot(p.x - x, p.y - y) + radius * Math.abs(body.rotation()) >
    0.00006
  )
    return;
  const v = body.linvel();
  if (Math.hypot(v.x, v.y) + radius * Math.abs(body.angvel()) > 0.004) return;
  const collider = body.collider(0);
  const backing = solver.getCollider(attachment.backing);
  if (!collider.contactCollider(backing, 0)) return;
  return {
    collider,
    backing,
    seat() {
      removeSprings(solver, attachment);
      body.setLinearDamping(0);
      body.setAngularDamping(0);
      body.setGravityScale(1, false);
      const joint = JointData.fixed({ x, y }, 0, body.localCom(), 0);
      const lock = solver.createImpulseJoint(joint, origin, body, true);
      arrival.attachment = {
        kind: "seated",
        lock: lock.handle,
        backing: backing.handle,
      };
      seated(arrival.attachment);
    },
  };
}
