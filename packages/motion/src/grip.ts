import {
  JointData,
  SpringImpulseJoint,
  type RigidBody,
  type Vector,
  type World,
} from "@dimforge/rapier2d-compat";
import { MotionError, type Vec } from "./contract.js";

export interface Grip {
  readonly id: symbol;
  readonly valid: boolean;
  move(now: number, target: Vec): boolean;
  release(now: number): boolean;
}

interface Point {
  /** The held point of the piece's material. */
  readonly uv: Vec;
  joint?: SpringImpulseJoint;
}

// [LAW:one-source-of-truth] The UI persists only the normalized material point
// and joint handle; Rapier's snapshot owns the local and world anchors.
export interface SavedGrip {
  readonly id: symbol;
  readonly uv: Vec;
  readonly handle: number;
}

const frequency = 80; // rad/s
const damping = 2 * 0.7 * frequency;

// [LAW:decomposition] Each portion owns its material points across cameras.
// A press reserves a point without touching the solver until the first pull.
export class Grips {
  private readonly points = new Map<symbol, Point>();

  constructor(
    private readonly solver: World,
    private readonly frameAt: (uv: Vec) => { body: RigidBody; local: Vec },
    private readonly origin: RigidBody,
    /** Requests the first step for the held body. */
    private readonly wake: () => void,
    saved?: readonly SavedGrip[],
  ) {
    if (saved)
      for (const { id, uv, handle } of saved) {
        // [LAW:parse-dont-validate] [LAW:no-silent-failure] Verify restored
        // joint identity and type at the snapshot boundary so inland code
        // operates on a guaranteed live SpringImpulseJoint.
        const joint = solver.getImpulseJoint(
          handle,
        ) as SpringImpulseJoint | null;
        if (!(joint instanceof SpringImpulseJoint) || joint.handle !== handle)
          throw new MotionError("A saved grip lost its joint");
        this.points.set(id, { uv, joint });
      }
  }

  // [LAW:effects-at-boundaries] A press belongs to its live pointer. Only
  // after it applies a load does the world have a joint to reconnect.
  capture(): SavedGrip[] | undefined {
    if (!this.points.size) return;
    const saved: SavedGrip[] = [];
    for (const [id, { joint, uv }] of this.points)
      if (joint) saved.push({ id, uv, handle: joint.handle });
    return saved;
  }

  collectHeld(ids: Set<symbol>) {
    for (const [id, point] of this.points) if (point.joint) ids.add(id);
  }

  get held() {
    for (const point of this.points.values()) if (point.joint) return true;
    return false;
  }

  private spring(uv: Vec, target: Vector) {
    const {
      body,
      local: [x, y],
    } = this.frameAt(uv);
    const mass = body.mass();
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
      body,
      this.origin,
      false,
    ) as SpringImpulseJoint;
  }

  pick(uv: Vec, change: (now: number) => void, id = Symbol("grip")): Grip {
    const point: Point = { uv };
    this.points.set(id, point);
    return this.handle(id, point, change);
  }

  get(id: symbol, change: (now: number) => void): Grip | undefined {
    const point = this.points.get(id);
    return point && this.handle(id, point, change);
  }

  private handle(
    id: symbol,
    point: Point,
    change: (now: number) => void,
  ): Grip {
    const { points } = this;
    // [LAW:no-ambient-temporal-coupling] A late event names only its own
    // point, even if the same material has since been reclaimed and picked.
    return {
      id,
      get valid() {
        return points.has(id);
      },
      move: (now, [x, y]) => {
        if (!points.has(id)) return false;
        const target = { x: Math.fround(x), y: Math.fround(y) };
        if (!Number.isFinite(target.x) || !Number.isFinite(target.y))
          throw new MotionError("Expected a finite grip target");
        const was = point.joint?.anchor2();
        if (was?.x === target.x && was.y === target.y) return false;
        change(now);
        if (point.joint) point.joint.setAnchor2(target);
        else point.joint = this.spring(point.uv, target);
        this.wake();
        return true;
      },
      release: (now) => {
        if (!points.has(id)) return false;
        if (point.joint) change(now);
        return this.remove(id, point);
      },
    };
  }

  private remove(id: symbol, point: Point) {
    this.points.delete(id);
    if (!point.joint) return false;
    this.solver.removeImpulseJoint(point.joint, false);
    point.joint = undefined;
    // Rapier's deferred joint wake would leave the frame scheduler idle.
    this.wake();
    return true;
  }

  clear() {
    for (const [id, point] of this.points) this.remove(id, point);
  }

  // [LAW:composability] Refit owns updating or migrating its joint and waking
  // the held body whenever the lever arm, body frame, or mass changes.
  refit(covers: (uv: Vec) => boolean) {
    for (const [id, point] of this.points) {
      if (!covers(point.uv)) {
        this.remove(id, point);
        continue;
      }
      if (!point.joint) continue;
      const {
        body,
        local: [x, y],
      } = this.frameAt(point.uv);
      if (point.joint.body1().handle !== body.handle) {
        const target = point.joint.anchor2();
        this.solver.removeImpulseJoint(point.joint, false);
        point.joint = this.spring(point.uv, target);
        this.wake();
        continue;
      }
      const mass = body.mass();
      // [LAW:one-source-of-truth] Reshaping updates the lever arm and mass
      // transfer retunes the spring constants directly on Rapier's joint.
      point.joint.setAnchor1({ x, y });
      point.joint.configureMotorPosition(
        0,
        mass * frequency ** 2,
        mass * damping,
      );
      this.wake();
    }
  }
}
