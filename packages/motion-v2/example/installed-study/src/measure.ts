import type {
  Outcome,
  Point,
  Quantity,
  Tick,
  Transfer,
} from "@promptctl/candymotion";
import type { BodyId, Pose, loadRapier } from "@promptctl/candymotion/rapier";

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
export function present<T>(value: T | undefined, message: string): T {
  check(value !== undefined, message);
  return value;
}
export function failure(outcome: Outcome<unknown>): string {
  check(!outcome.accepted, "expected refusal");
  return "error" in outcome
    ? `${outcome.cause}: ${String(outcome.error)}`
    : outcome.cause;
}
export function take<T>(outcome: Outcome<T>): T {
  if (!outcome.accepted) throw new Error(failure(outcome));
  return outcome.result;
}
export function near(
  actual: number,
  predicted: number,
  tolerance: number,
  label: string,
) {
  check(
    Math.abs(actual - predicted) <= tolerance,
    `${label}: measured ${actual}, predicted ${predicted} ± ${tolerance}`,
  );
}
export const q = <U extends string>(unit: U, value: number): Quantity<U> => ({
  unit,
  value,
});
export const tick = (n: number): Tick => q("simulation tick", n);
export const worldPointAt = (x: number, y: number): Point<"world"> => ({
  frame: "world",
  x,
  y,
});
export const anchor = <I extends symbol>(id: I, x: number, y: number) => ({
  frame: { local: id },
  x,
  y,
});
export const vector = <U extends string>(unit: U, x: number, y: number) => ({
  frame: "world" as const,
  x: q(unit, x),
  y: q(unit, y),
});

export function load<U extends "N" | "N s">(
  id: BodyId,
  accepts: U,
  x: number,
  y: number,
  at: Point<"world">,
) {
  return { target: { id, accepts }, x: q(accepts, x), y: q(accepts, y), at };
}

// [LAW:effects-at-boundaries] Wrap only the fork's supplied public World instances.
export function measuredFork(rapier: Awaited<ReturnType<typeof loadRapier>>) {
  const counts = {
    worlds: 0,
    advances: 0,
    captures: 0,
    snapshotBytes: 0,
    restores: 0,
  };
  class World extends rapier.World {
    constructor(gravity: ConstructorParameters<typeof rapier.World>[0]) {
      super(gravity);
      counts.worlds++;
      measure(this);
    }
    static override restoreSnapshot(data: Uint8Array) {
      counts.restores++;
      const restored = rapier.World.restoreSnapshot(data);
      measure(restored);
      return restored;
    }
  }
  function measure(world: InstanceType<typeof rapier.World>) {
    const step = world.step.bind(world);
    const snapshot = world.takeSnapshot.bind(world);
    world.step = (...args) => {
      counts.advances++;
      step(...args);
    };
    world.takeSnapshot = () => {
      counts.captures++;
      const data = snapshot();
      counts.snapshotBytes += data.byteLength;
      return data;
    };
  }
  return { fork: { ...rapier, World }, counts };
}

type LifetimeKey = symbol | object;
export function identities() {
  const names = new Map<LifetimeKey, { role: string; life: number }>();
  const generations = new Map<string, number>();
  function name(id: LifetimeKey, role: string) {
    const prior = names.get(id);
    if (prior) {
      check(
        prior.role === role,
        `lifetime already named ${prior.role}, attempted ${role}`,
      );
      return prior;
    }
    const life = (generations.get(role) ?? 0) + 1;
    generations.set(role, life);
    const reading = { role, life };
    names.set(id, reading);
    return reading;
  }
  function find(id: LifetimeKey) {
    return (
      names.get(id) ??
      name(
        id,
        typeof id === "symbol"
          ? (id.description ?? "issued symbol")
          : "installed binding",
      )
    );
  }
  function normalize(value: unknown): unknown {
    if (typeof value === "symbol") return find(value);
    if (value === null || typeof value !== "object") return value;
    const known = names.get(value);
    if (known) return known;
    if (Array.isArray(value)) return value.map(normalize);
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, normalize(entry)]),
    );
  }
  function receipt(transfer: Transfer) {
    find(transfer.id);
    find(transfer.from ?? transfer.id);
    if (transfer.to) find(transfer.to);
    if ("receivers" in transfer && transfer.receivers) {
      if (transfer.receivers.from) find(transfer.receivers.from);
      find(transfer.receivers.to);
    }
    if ("solver" in transfer) find(transfer.solver);
    if ("origin" in transfer && transfer.origin.kind === "computed")
      find(transfer.origin.owner);
    return normalize({ ...transfer, id: transfer.id }) as Record<
      string,
      unknown
    >;
  }
  return { name, find, normalize, receipt };
}

export function markMath(pose: Pose, x: number, y: number) {
  const c = Math.cos(pose.angle),
    s = Math.sin(pose.angle);
  const dx = c * x - s * y,
    dy = s * x + c * y;
  return {
    x: pose.x + dx,
    y: pose.y + dy,
    vx: pose.vx - pose.spin * dy,
    vy: pose.vy + pose.spin * dx,
  };
}
