import type { Components } from "./description.js";
import { positive } from "./scale.js";

export type Position = Components<number>;
export interface Pose extends Position {
  readonly angle: number;
  readonly velocity: Position;
  readonly spin: number;
}
export interface Inertia {
  readonly mass: number;
  readonly radius: number;
}

export interface FreeBody {
  read(): Pose;
  accelerate(linear: Position, angular: number, seconds: number): void;
  remove(): void;
}

export interface Flight {
  readonly gravity: number;
  launch(body: Inertia, from: Pose): FreeBody;
  step(seconds: number): void;
  dispose(): void;
}

export interface Spring {
  /** Natural frequency in radians per second. */
  readonly frequency: number;
  readonly dampingRatio: number;
}

export function restoringAcceleration(
  spring: Spring,
  error: number,
  relativeSpeed: number,
) {
  const { frequency: w, dampingRatio } = spring;
  return w * (w * error + 2 * dampingRatio * relativeSpeed);
}

export const signedTurn = (angle: number) =>
  Math.abs(angle) <= Math.PI
    ? angle
    : Math.atan2(Math.sin(angle), Math.cos(angle));

export interface Socket {
  readonly translation: Spring;
  readonly rotation: Spring;
  readonly tolerance: number;
  readonly alignment: number;
}

// Closest approach in the moving socket's frame, not in screen space.
// A high speed crossing can connect even when neither endpoint is inside.
export function captures(
  socket: Pick<Socket, "tolerance" | "alignment">,
  before: Position,
  after: Position,
  angle: number,
) {
  if (Math.abs(signedTurn(angle)) > socket.alignment) return false;
  const x = after.x - before.x,
    y = after.y - before.y;
  const distance = x * x + y * y;
  const u =
    distance === 0
      ? 0
      : Math.min(1, Math.max(0, -(before.x * x + before.y * y) / distance));
  return Math.hypot(before.x + u * x, before.y + u * y) <= socket.tolerance;
}

// A local drag field exchanges equal and opposite momentum. Accumulate
// against the same velocity sample even when the solver applies impulses.
export function exchangeMomentum<
  T extends Position & { velocity: Position; mass: number },
>(
  points: readonly T[],
  radius: number,
  rate: number,
  apply: (target: T, acceleration: Position) => void,
) {
  positive(radius, "exchange radius");
  const bins = new Map<number, Map<number, T[]>>();
  for (const point of points) {
    const i = Math.floor(point.x / radius),
      j = Math.floor(point.y / radius);
    for (let dy = -1; dy <= 1; dy++) {
      const row = bins.get(j + dy);
      if (!row) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const neighbors = row.get(i + dx);
        if (!neighbors) continue;
        for (const other of neighbors) {
          const r2 = (point.x - other.x) ** 2 + (point.y - other.y) ** 2;
          if (r2 >= radius * radius) continue;
          const k =
            (rate * (1 - r2 / (radius * radius)) ** 2) /
            (point.mass + other.mass);
          const dx = k * (point.velocity.x - other.velocity.x),
            dy = k * (point.velocity.y - other.velocity.y);
          apply(point, { x: -dx * other.mass, y: -dy * other.mass });
          apply(other, { x: dx * point.mass, y: dy * point.mass });
        }
      }
    }
    let row = bins.get(j);
    if (!row) bins.set(j, (row = new Map()));
    const cell = row.get(i);
    if (cell) cell.push(point);
    else row.set(i, [point]);
  }
}
