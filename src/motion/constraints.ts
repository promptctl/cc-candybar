import R from "@dimforge/rapier2d-compat";
import {
  add,
  difference,
  metres,
  rotate,
  scale,
  type Point,
} from "./geometry.js";
import type { Control, Dispose } from "./inputs.js";
import type { Part } from "./rigid.js";

const zero = { x: 0, y: 0 };
const metresPerSecond = 1.25;

export type Mount =
  | { kind: "pin" }
  | { kind: "pivot"; anchor: Point; resistance: number }
  | { kind: "rail"; axis: "x" | "y"; resistance: number };
export type Fixture =
  | { kind: "link"; a: Control; b: Control }
  | { kind: "rail"; a: Control; axis: "x" | "y" }
  | { kind: "pivot"; a: Control; anchor: Point };

interface Pending {
  order: readonly number[];
  install(): void;
}

// [LAW:no-ambient-temporal-coupling] Simultaneous joints enter the solver
// in physical order, independent of subscription and paint order.
function compare(a: Pending, b: Pending) {
  for (let i = 0; i < a.order.length; i++) {
    const delta = a.order[i]! - b.order[i]!;
    if (delta) return delta;
  }
  return 0;
}

// [LAW:effects-at-boundaries] Move a prescribed support on the solver's
// clock. Rapier derives its velocity from the actual distance covered.
function approach(body: R.RigidBody, goal: Point, dt: number) {
  const at = body.translation();
  const distance = difference(goal, at);
  const length = Math.hypot(distance.x, distance.y);
  const travel = dt * metresPerSecond;
  body.setNextKinematicTranslation(
    length <= travel ? goal : add(at, scale(distance, travel / length)),
  );
  return length > travel;
}

function jointData(mount: Mount) {
  switch (mount.kind) {
    case "pin":
      return R.JointData.fixed(zero, 0, zero, 0);
    case "pivot":
      return R.JointData.revolute(zero, mount.anchor);
    case "rail":
      return R.JointData.prismatic(
        zero,
        zero,
        mount.axis === "x" ? { x: 1, y: 0 } : { x: 0, y: 1 },
      );
  }
}

export class Constraints {
  readonly fixtures = new Set<Fixture>();
  private readonly pending = new Set<Pending>();
  private readonly supports = new Set<(dt: number) => boolean>();
  constructor(private readonly world: R.World) {}

  private reserve(order: readonly number[], create: () => Dispose) {
    let remove: Dispose;
    const request = {
      order,
      install() {
        remove = create();
      },
    };
    this.pending.add(request);
    return () => {
      if (!this.pending.delete(request)) remove();
    };
  }

  // [LAW:one-source-of-truth] Capture the same anchor and orientation
  // expressed in each body's local frame. Reflow cannot retie the tow.
  link(first: Part, second: Part) {
    const [a, b] =
      first.admission < second.admission ? [first, second] : [second, first];
    const angle = a.body.rotation();
    const local = rotate(
      difference(b.body.translation(), a.body.translation()),
      -angle,
    );
    const direction = b.body.rotation() - angle;
    return this.reserve(
      [a.admission, b.admission, 0, local.x, local.y, direction],
      () => {
        const joint = this.world.createImpulseJoint(
          R.JointData.fixed(local, direction, zero, 0),
          a.body,
          b.body,
          true,
        );
        const fixture: Fixture = { kind: "link", a: a.control, b: b.control };
        this.fixtures.add(fixture);
        return () => {
          this.fixtures.delete(fixture);
          this.world.removeImpulseJoint(joint, true);
        };
      },
    );
  }

  support(part: Part, mount: Mount, offset: () => Point) {
    const anchor = mount.kind === "pivot" ? mount.anchor : zero;
    const here = add(
      part.body.translation(),
      rotate(anchor, part.body.rotation()),
    );
    const kind =
      mount.kind === "pin"
        ? 1
        : mount.kind === "pivot"
          ? 2
          : mount.axis === "x"
            ? 3
            : 4;
    const resistance = mount.kind === "pin" ? 0 : mount.resistance;
    const initial = offset();
    return this.reserve(
      [
        part.admission,
        part.admission,
        kind,
        anchor.x,
        anchor.y,
        resistance,
        initial.x,
        initial.y,
      ],
      () => {
        const ground = this.world.createRigidBody(
          R.RigidBodyDesc.kinematicPositionBased().setTranslation(
            here.x,
            here.y,
          ),
        );
        const joint = this.world.createImpulseJoint(
          jointData(mount),
          ground,
          part.body,
          true,
        );
        if (
          resistance &&
          (joint instanceof R.PrismaticImpulseJoint ||
            joint instanceof R.RevoluteImpulseJoint)
        ) {
          joint.configureMotorModel(R.MotorModel.ForceBased);
          joint.configureMotorVelocity(0, resistance);
        }
        const advance = (dt: number) => {
          const target = add(add(metres(part.slot.center), anchor), offset());
          // A guide moves only across the rail. A changed axial layout
          // target can apply a load through a drive, never through the guide.
          const goal =
            mount.kind !== "rail"
              ? target
              : mount.axis === "x"
                ? { x: here.x, y: target.y }
                : { x: target.x, y: here.y };
          return approach(ground, goal, dt);
        };
        const fixture =
          mount.kind === "pin" ? undefined : { ...mount, a: part.control };
        if (fixture) this.fixtures.add(fixture);
        this.supports.add(advance);
        return () => {
          if (fixture) this.fixtures.delete(fixture);
          this.supports.delete(advance);
          this.world.removeRigidBody(ground);
        };
      },
    );
  }

  begin() {
    for (const entry of [...this.pending].sort(compare)) {
      entry.install();
      this.pending.delete(entry);
    }
  }

  advance(dt: number) {
    let moving = false;
    for (const move of this.supports) if (move(dt)) moving = true;
    return moving;
  }
}
