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

export interface GripHost {
  readonly partId: number;
  readonly dynamic: boolean;
  covers(uv: Vec): boolean;
  frame(uv: Vec): { body: RigidBody; local: Vec };
  wake(): void;
}

interface Point {
  readonly uv: Vec;
  host: GripHost;
  pull?: { target: Vector; joint: SpringImpulseJoint };
}

// [LAW:one-source-of-truth] The UI persists only the normalized material point,
// bearing partId, and joint handle; Rapier's snapshot owns local and world anchors.
export interface SavedGrip {
  readonly id: symbol;
  readonly partId: number;
  readonly uv: Vec;
  readonly handle: number;
}

const frequency = 80; // rad/s
const damping = 2 * 0.7 * frequency;

// [LAW:decomposition] [LAW:one-source-of-truth] One Grips table per admitted
// control entry owns every pointer grip across cameras, resizes, mass
// transfers, and fracture splits through one reconcile(hosts) seam.
export class Grips {
  private readonly points = new Map<symbol, Point>();

  constructor(
    private readonly solver: World,
    private readonly origin: RigidBody,
    private readonly onJointReleased?: () => void,
    saved?: {
      readonly grips: readonly SavedGrip[] | undefined;
      readonly resolveHost: (partId: number) => GripHost | undefined;
    },
  ) {
    if (saved?.grips)
      for (const { id, partId, uv, handle } of saved.grips) {
        const host = saved.resolveHost(partId);
        const joint = solver.getImpulseJoint(
          handle,
        ) as SpringImpulseJoint | null;
        if (
          !host ||
          !(joint instanceof SpringImpulseJoint) ||
          joint.handle !== handle
        )
          throw new MotionError("A saved grip lost its joint");
        const anchor = joint.anchor2();
        this.points.set(id, {
          uv,
          host,
          pull: { target: { x: anchor.x, y: anchor.y }, joint },
        });
      }
  }

  capture(): SavedGrip[] | undefined {
    const saved: SavedGrip[] = [];
    for (const [id, { host, pull, uv }] of this.points)
      if (pull)
        saved.push({ id, partId: host.partId, uv, handle: pull.joint.handle });
    return saved.length ? saved : undefined;
  }

  collectHeld(ids: Set<symbol>) {
    for (const [id, point] of this.points) if (point.pull) ids.add(id);
  }

  get held() {
    for (const point of this.points.values()) if (point.pull) return true;
    return false;
  }

  private spring(host: GripHost, uv: Vec, target: Vector) {
    const {
      body,
      local: [x, y],
    } = host.frame(uv);
    const mass = body.mass();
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

  pick(
    host: GripHost,
    uv: Vec,
    change: (now: number) => void,
    id = Symbol("grip"),
  ): Grip {
    const point: Point = { uv, host };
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
    const isLive = () => this.points.get(id) === point;
    return {
      id,
      get valid() {
        return isLive();
      },
      move: (now, [x, y]) => {
        if (!isLive()) return false;
        const target = { x: Math.fround(x), y: Math.fround(y) };
        if (!Number.isFinite(target.x) || !Number.isFinite(target.y))
          throw new MotionError("Expected a finite grip target");
        if (
          point.pull?.target.x === target.x &&
          point.pull.target.y === target.y
        )
          return false;
        change(now);
        if (!isLive()) return false;
        if (!point.host.dynamic) {
          this.remove(id, point);
          return false;
        }
        if (point.pull) {
          point.pull.target = target;
          point.pull.joint.setAnchor2(target);
        } else {
          point.pull = {
            target,
            joint: this.spring(point.host, point.uv, target),
          };
        }
        point.host.wake();
        return true;
      },
      release: (now) => {
        if (!isLive()) return false;
        if (point.pull) change(now);
        if (!isLive()) return false;
        const removed = this.remove(id, point);
        if (removed) this.onJointReleased?.();
        return removed;
      },
    };
  }

  private remove(id: symbol, point: Point) {
    this.points.delete(id);
    if (!point.pull) return false;
    this.solver.removeImpulseJoint(point.pull.joint, false);
    point.pull = undefined;
    point.host.wake();
    return true;
  }

  clear() {
    this.reconcile([]);
  }

  // [LAW:composability] [LAW:no-ambient-temporal-coupling] Reconcile every
  // active or pending grip against the entry's current attached portions
  // BEFORE retiring superseded bodies.
  reconcile(hosts: readonly GripHost[]) {
    for (const [id, point] of [...this.points]) {
      const nextHost = hosts.includes(point.host)
        ? point.host.dynamic && point.host.covers(point.uv)
          ? point.host
          : undefined
        : hosts.findLast((h) => h.dynamic && h.covers(point.uv));
      if (!nextHost) {
        this.remove(id, point);
        continue;
      }
      point.host = nextHost;
      if (!point.pull) continue;
      const {
        body,
        local: [x, y],
      } = nextHost.frame(point.uv);
      if (point.pull.joint.body1().handle !== body.handle) {
        const { target } = point.pull;
        this.solver.removeImpulseJoint(point.pull.joint, false);
        point.pull = { target, joint: this.spring(nextHost, point.uv, target) };
      } else {
        const mass = body.mass();
        point.pull.joint.setAnchor1({ x, y });
        point.pull.joint.configureMotorPosition(
          0,
          mass * frequency ** 2,
          mass * damping,
        );
      }
      nextHost.wake();
    }
  }
}
