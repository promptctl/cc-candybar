import { positive } from "./scale.js";
import type { Position } from "./flight.js";

// A population keeps its neighbor table across steps. No entries refer
// to bodies, so removals and births need no edits to the table.
export class MomentumGrid {
  private readonly side: number;
  private readonly first: Int32Array;
  private readonly last: Int32Array;
  private readonly next: Int32Array;

  constructor(
    capacity: number,
    private readonly radius: number,
    private readonly rate: number,
  ) {
    positive(radius, "exchange radius");
    this.side = Math.max(4, 2 ** Math.ceil(Math.log2(Math.sqrt(capacity))));
    this.first = new Int32Array(this.side * this.side);
    this.last = new Int32Array(this.first.length);
    this.next = new Int32Array(capacity + 1);
  }

  exchange<T extends Position & { velocity: Position; mass: number }>(
    points: readonly T[],
    pair: (a: T, b: T, ax: number, ay: number, bx: number, by: number) => void,
  ) {
    const { side, first, last, next, radius, rate } = this;
    const mask = side - 1,
      reach = radius * radius;
    first.fill(0);
    // Fold a uniform grid into a bounded table. Distant cells can share
    // a bucket, but a 3x3 neighborhood has nine distinct buckets. The
    // distance test discards the distant entries.
    for (let n = 0; n < points.length; n++) {
      const point = points[n]!;
      const { x: px, y: py, velocity, mass } = point;
      const i = Math.floor(px / radius),
        j = Math.floor(py / radius);
      for (let y = -1; y <= 1; y++) {
        const row = ((j + y) & mask) * side;
        for (let x = -1; x <= 1; x++) {
          const cell = row + ((i + x) & mask);
          for (let k = first[cell]!; k; k = next[k]!) {
            const other = points[k - 1]!;
            const r2 = (px - other.x) ** 2 + (py - other.y) ** 2;
            if (r2 >= reach) continue;
            const scale = (rate * (1 - r2 / reach) ** 2) / (mass + other.mass);
            const dx = scale * (velocity.x - other.velocity.x),
              dy = scale * (velocity.y - other.velocity.y);
            pair(
              point,
              other,
              -dx * other.mass,
              -dy * other.mass,
              dx * mass,
              dy * mass,
            );
          }
        }
      }
      // One-based links keep zero as the empty marker. Each insertion
      // overwrites the tail and terminates this step's chain in input order.
      const cell = (j & mask) * side + (i & mask);
      if (first[cell]) next[last[cell]!] = n + 1;
      else first[cell] = n + 1;
      last[cell] = n + 1;
      next[n + 1] = 0;
    }
  }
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
  new MomentumGrid(points.length, radius, rate).exchange(
    points,
    (a, b, ax, ay, bx, by) => {
      apply(a, { x: ax, y: ay });
      apply(b, { x: bx, y: by });
    },
  );
}
