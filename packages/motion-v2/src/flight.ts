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
  // Fold a uniform grid into a bounded table. Distant cells can share a
  // bucket, but a 3x3 neighborhood always has nine distinct buckets. The
  // distance test discards the distant entries. Appending by index preserves
  // the order of accumulation, including for negative coordinates.
  const side = Math.max(
    4,
    2 ** Math.ceil(Math.log2(Math.sqrt(points.length * 2))),
  );
  const mask = side - 1;
  const first = new Int32Array(side * side);
  const last = new Int32Array(side * side);
  const next = new Int32Array(points.length);
  const reach = radius * radius;
  for (let n = 0; n < points.length; n++) {
    const point = points[n]!;
    const i = Math.floor(point.x / radius),
      j = Math.floor(point.y / radius);
    for (let y = -1; y <= 1; y++) {
      const row = ((j + y) & mask) * side;
      for (let x = -1; x <= 1; x++) {
        const cell = row + ((i + x) & mask);
        for (let k = first[cell]!; k; k = next[k - 1]!) {
          const other = points[k - 1]!;
          const r2 = (point.x - other.x) ** 2 + (point.y - other.y) ** 2;
          if (r2 >= reach) continue;
          const scale =
            (rate * (1 - r2 / reach) ** 2) / (point.mass + other.mass);
          const dx = scale * (point.velocity.x - other.velocity.x),
            dy = scale * (point.velocity.y - other.velocity.y);
          apply(point, { x: -dx * other.mass, y: -dy * other.mass });
          apply(other, { x: dx * point.mass, y: dy * point.mass });
        }
      }
    }
    // One-based links let zero stand for the end of a chain.
    const cell = (j & mask) * side + (i & mask);
    const tail = last[cell]!;
    if (tail) next[tail - 1] = n + 1;
    else first[cell] = n + 1;
    last[cell] = n + 1;
  }
}
