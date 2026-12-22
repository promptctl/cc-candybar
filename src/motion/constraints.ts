import R from "@dimforge/rapier2d-compat";
import {
  add,
  difference,
  metres,
  rotate,
  scale,
  type Point,
  type Slot,
  type Presence,
} from "./geometry.js";
import type { Dispose } from "./inputs.js";
import type { Fixture } from "./host.js";

const zero = { x: 0, y: 0 };
const metresPerSecond = 1.25;

// [LAW:one-way-deps] Only a fitted endpoint crosses this boundary.
// The rigid owner keeps the body, current slot and membership lifetime.
interface Site {
  readonly body: R.RigidBody;
  readonly admission: number;
  readonly slot: Slot;
  readonly presence: Presence;
}

interface Ground {
  anchor: Point;
  data: R.JointData;
  resistance: number;
  project(target: Point, origin: Point): Point;
  guide(at: Point): Fixture | undefined;
}
export type Support = (angle: number) => Ground;

export const fixed: Support = () => ({
  data: R.JointData.fixed(zero, 0, zero, 0),
  anchor: zero,
  resistance: 0,
  project: (target) => target,
  guide: () => undefined,
});

export const hinge =
  (anchor: Point, resistance: number): Support =>
  () => ({
    data: R.JointData.revolute(zero, anchor),
    anchor,
    resistance,
    project: (target) => target,
    guide: (at) => ({ kind: "pivot", at }),
  });

export function slide(axis: "x" | "y", resistance: number): Support {
  if (axis !== "x" && axis !== "y")
    throw new RangeError("Expected a horizontal or vertical rail");
  const direction = axis === "x" ? { x: 1, y: 0 } : { x: 0, y: 1 };
  // [LAW:one-source-of-truth] Both joint frames have the captured angle.
  // Express the fixed world direction in that shared local frame.
  return (angle) => ({
    data: R.JointData.prismatic(zero, zero, rotate(direction, -angle)),
    anchor: zero,
    resistance,
    project: (target, origin) => ({ ...target, [axis]: origin[axis] }),
    guide: (at) => ({ kind: "rail", axis, at }),
  });
}

interface Active {
  advance?(dt: number): boolean;
  guide(): Fixture | undefined;
  remove(): void;
}
interface Pending {
  order: readonly number[];
  install(): Active;
}

// [LAW:no-ambient-temporal-coupling] Given the same body admissions,
// the order of attaching simultaneous relationships cannot set solver order.
function compare(a: Pending, b: Pending) {
  const n = Math.min(a.order.length, b.order.length);
  for (let i = 0; i < n; i++) {
    const delta = a.order[i]! - b.order[i]!;
    if (delta) return delta;
  }
  return a.order.length - b.order.length;
}

// [LAW:effects-at-boundaries] Move a prescribed support on the solver's
// clock. Rapier derives its velocity from the actual distance covered.
function approach(body: R.RigidBody, goal: Point, dt: number) {
  const at = body.translation(),
    distance = difference(goal, at);
  const length = Math.hypot(distance.x, distance.y),
    travel = dt * metresPerSecond;
  body.setNextKinematicTranslation(
    length <= travel ? goal : add(at, scale(distance, travel / length)),
  );
  return length > travel;
}

export class Constraints {
  private readonly pending = new Set<Pending>();
  private readonly active = new Map<Pending, Active>();
  constructor(private readonly world: R.World) {}

  private reserve(order: readonly number[], install: () => Active): Dispose {
    const request = { order, install };
    this.pending.add(request);
    return () => {
      if (this.pending.delete(request)) return;
      const installed = this.active.get(request);
      if (installed) {
        this.active.delete(request);
        installed.remove();
      }
    };
  }

  // [LAW:one-source-of-truth] Capture the same anchor and orientation
  // expressed in each body's local frame. Reflow cannot retie the tow.
  link(first: Site, second: Site) {
    const [a, b] =
      first.admission < second.admission ? [first, second] : [second, first];
    const angle = a.body.rotation();
    const local = rotate(
      difference(b.body.translation(), a.body.translation()),
      -angle,
    );
    const direction = b.body.rotation() - angle;
    return this.pair(
      a,
      b,
      R.JointData.fixed(local, direction, zero, 0),
      direction,
      () =>
        a.presence === "visible" && b.presence === "visible"
          ? {
              kind: "link",
              from: a.body.translation(),
              to: b.body.translation(),
            }
          : undefined,
    );
  }

  damper(a: Site, b: Site, from: Point, to: Point, resistance: number) {
    // [LAW:single-enforcer] Rapier solves the relative axial speed
    // alongside contact, including the torque at each local anchor.
    if (a.admission > b.admission) {
      [a, b] = [b, a];
      [from, to] = [to, from];
    }
    return this.pair(
      a,
      b,
      R.JointData.spring(0, 0, resistance, from, to),
      resistance,
      () => undefined,
    );
  }

  private pair(
    a: Site,
    b: Site,
    data: R.JointData,
    parameter: number,
    guide: Active["guide"],
  ) {
    const { anchor1, anchor2, jointType } = data;
    return this.reserve(
      [
        a.admission,
        b.admission,
        jointType,
        anchor1.x,
        anchor1.y,
        anchor2.x,
        anchor2.y,
        parameter,
      ],
      () => {
        const joint = this.world.createImpulseJoint(data, a.body, b.body, true);
        return {
          guide,
          remove: () => this.world.removeImpulseJoint(joint, true),
        };
      },
    );
  }

  support(part: Site, make: Support, offset: () => Point) {
    const angle = part.body.rotation();
    const { anchor, data, resistance, project, guide } = make(angle);
    const here = add(part.body.translation(), rotate(anchor, angle));
    const initial = offset();
    const order = [
      part.admission,
      part.admission,
      data.jointType,
      anchor.x,
      anchor.y,
      data.axis?.x ?? 0,
      data.axis?.y ?? 0,
      resistance,
      initial.x,
      initial.y,
    ];
    return this.reserve(order, () => {
      const ground = this.world.createRigidBody(
        R.RigidBodyDesc.kinematicPositionBased()
          .setTranslation(here.x, here.y)
          .setRotation(angle),
      );
      const joint = this.world.createImpulseJoint(
        data,
        ground,
        part.body,
        true,
      );
      if (resistance > 0) {
        if (!(joint instanceof R.UnitImpulseJoint))
          throw Error("Resistance needs a joint with one free axis");
        joint.configureMotorModel(R.MotorModel.ForceBased);
        joint.configureMotorVelocity(0, resistance);
      }
      return {
        advance(dt) {
          const target = add(add(metres(part.slot.center), anchor), offset());
          return approach(ground, project(target, here), dt);
        },
        guide: () =>
          part.presence === "visible" ? guide(ground.translation()) : undefined,
        remove: () => this.world.removeRigidBody(ground),
      };
    });
  }

  begin() {
    if (!this.pending.size) return;
    for (const entry of [...this.pending].sort(compare)) {
      this.active.set(entry, entry.install());
      this.pending.delete(entry);
    }
  }

  advance(dt: number) {
    let moving = false;
    for (const joint of this.active.values())
      if (joint.advance?.(dt)) moving = true;
    return moving;
  }

  // [LAW:single-enforcer] The world frees all its joints in one operation.
  // Closing subscriptions must not re-enter a failed solver to remove them.
  close() {
    this.pending.clear();
    this.active.clear();
  }

  fixtures() {
    const result: Fixture[] = [];
    for (const joint of this.active.values()) {
      const guide = joint.guide();
      if (guide) result.push(guide);
    }
    return result;
  }
}
