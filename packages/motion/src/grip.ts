import {
  JointData,
  type ImpulseJoint,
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

interface Anchor {
  /** The held point across its own piece: 0 and 1 in x are the piece's
   * edges, and 0 and 1 in y the sheet's. */
  readonly onPiece: Vec;
  local: Vec;
}

interface Point extends Anchor {
  joint?: ImpulseJoint;
}

export interface SavedGrip extends Readonly<Anchor> {
  readonly id: symbol;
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
    private readonly body: RigidBody,
    private readonly origin: RigidBody,
    saved?: readonly SavedGrip[],
  ) {
    if (saved)
      for (const { id, onPiece, local, handle } of saved)
        this.points.set(id, {
          onPiece,
          local,
          joint: solver.getImpulseJoint(handle),
        });
  }

  // [LAW:effects-at-boundaries] A press belongs to its live pointer. Only
  // after it applies a load does the world have a joint to reconnect.
  capture(): SavedGrip[] | undefined {
    if (!this.points.size) return;
    const saved: SavedGrip[] = [];
    for (const [id, { joint, onPiece, local }] of this.points)
      if (joint) saved.push({ id, onPiece, local, handle: joint.handle });
    return saved;
  }

  collectHeld(ids: Set<symbol>) {
    for (const [id, point] of this.points) if (point.joint) ids.add(id);
  }

  get held() {
    for (const point of this.points.values()) if (point.joint) return true;
    return false;
  }

  // [LAW:one-source-of-truth] A joint doesn't appear in userForce().
  // Bound travel with the same spring constants that drive the solver,
  // including the acceleration at a corner due to the grip's torque.
  acceleration(radius: number) {
    let ax = 0,
      ay = 0,
      turn = 0;
    const { body } = this;
    for (const {
      joint,
      local: [x, y],
    } of this.points.values()) {
      if (!joint) continue;
      const origin = body.translation(),
        angle = body.rotation();
      const c = Math.cos(angle),
        s = Math.sin(angle);
      const anchor = {
        x: origin.x + c * x - s * y,
        y: origin.y + s * x + c * y,
      };
      const target = joint.anchor2();
      const v = body.velocityAtPoint(anchor);
      const dx = target.x - anchor.x,
        dy = target.y - anchor.y;
      const length = Math.hypot(dx, dy);
      if (!length) continue;
      const gain =
        frequency ** 2 +
        (damping * Math.abs(dx * v.x + dy * v.y)) / (length * length);
      // A pull along a face cannot close a gap perpendicular to it.
      ax += Math.abs(dx) * gain;
      ay += Math.abs(dy) * gain;
      const centre = body.worldCom();
      turn +=
        Math.abs((anchor.x - centre.x) * dy - (anchor.y - centre.y) * dx) *
        gain;
    }
    return {
      ax,
      ay,
      turn: turn && (turn * radius * body.mass()) / body.principalInertia(),
    };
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

  pick(
    onPiece: Vec,
    local: Vec,
    change: (now: number) => void,
    id = Symbol("grip"),
  ): Grip {
    const point: Point = { onPiece, local };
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
    const { points, body } = this;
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
        else point.joint = this.spring(point.local, target);
        body.wakeUp();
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
    // Rapier's deferred joint wake would leave the frame scheduler idle.
    this.body.wakeUp();
    return true;
  }

  clear() {
    for (const [id, point] of this.points) this.remove(id, point);
  }

  refit(anchor: (onPiece: Vec) => Vec | undefined) {
    for (const [id, point] of this.points) {
      const local = anchor(point.onPiece);
      if (!local) {
        this.remove(id, point);
        continue;
      }
      point.local = local;
      // Reshaping can move the lever arm. Transferring mass retunes the spring.
      if (point.joint) {
        const target = point.joint.anchor2();
        this.solver.removeImpulseJoint(point.joint, false);
        point.joint = this.spring(local, target);
      }
    }
  }
}
