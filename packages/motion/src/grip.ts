import {
  JointData,
  type ImpulseJoint,
  type RigidBody,
  type Vector,
  type World,
} from "@dimforge/rapier2d-compat";
import { MotionError, type Vec } from "./contract.js";

export interface Grip {
  readonly valid: boolean;
  move(now: number, target: Vec): boolean;
  release(now: number): boolean;
}

interface Point {
  readonly uv: Vec;
  local: Vec;
  joint?: ImpulseJoint;
}

const frequency = 80; // rad/s
const damping = 2 * 0.7 * frequency;

// [LAW:decomposition] Each portion owns its material points across cameras.
// A press reserves a point without touching the solver until the first pull.
export class Grips {
  private readonly points = new Set<Point>();

  constructor(
    private readonly solver: World,
    private readonly body: RigidBody,
    private readonly origin: RigidBody,
  ) {}

  get held() {
    for (const point of this.points) if (point.joint) return true;
    return false;
  }

  private spring([x, y]: Vec, target: Vector) {
    const mass = this.body.mass();
    // [LAW:one-source-of-truth] The fixed origin makes the second anchor
    // a world point. Rapier solves both the linear and angular response.
    return this.solver.createImpulseJoint(
      JointData.spring(
        0,
        mass * frequency ** 2,
        mass * damping,
        { x, y },
        target,
      ),
      this.body,
      this.origin,
      false,
    );
  }

  pick(uv: Vec, local: Vec, change: (now: number) => void): Grip {
    const { points, body } = this;
    const point: Point = { uv, local };
    points.add(point);
    // [LAW:no-ambient-temporal-coupling] A late event names only its own
    // point, even if the same material has since been reclaimed and picked.
    return {
      get valid() {
        return points.has(point);
      },
      move: (now, [x, y]) => {
        if (!points.has(point)) return false;
        const target = { x: Math.fround(x), y: Math.fround(y) };
        if (!Number.isFinite(target.x) || !Number.isFinite(target.y))
          throw new MotionError("Expected a finite grip target");
        const was = point.joint?.anchor2();
        if (was?.x === target.x && was.y === target.y) return false;
        change(now);
        if (point.joint) point.joint.setAnchor2(target);
        else point.joint = this.spring(point.local, target);
        body.wakeUp();
        return true;
      },
      release: (now) => {
        if (!points.has(point)) return false;
        if (point.joint) change(now);
        return this.remove(point);
      },
    };
  }

  private remove(point: Point) {
    this.points.delete(point);
    if (!point.joint) return false;
    this.solver.removeImpulseJoint(point.joint, false);
    // Rapier's deferred joint wake would leave the frame scheduler idle.
    this.body.wakeUp();
    return true;
  }

  clear() {
    for (const point of this.points) this.remove(point);
  }

  refit(anchor: (uv: Vec) => Vec | undefined) {
    for (const point of this.points) {
      const local = anchor(point.uv);
      if (!local) {
        this.remove(point);
        continue;
      }
      point.local = local;
      // A resize changes both the lever arm and the mass in the spring law.
      if (point.joint) {
        const target = point.joint.anchor2();
        this.solver.removeImpulseJoint(point.joint, false);
        point.joint = this.spring(local, target);
      }
    }
  }
}
