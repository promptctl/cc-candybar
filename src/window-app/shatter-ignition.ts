import { draws } from "../utils/seed.js";
import type { Segment } from "./shatter-layout.js";

type Contour = Pick<Segment, "box" | "rows">;
type Origin = readonly [x: number, y: number, second: number, spread: number];

// A chevron's bounding box overlaps both of its neighbors. Intersect
// the actual spans at the spark height to find the edge it shares.
function touching(a: Contour, b: Contour, fraction: number) {
  const dy = b.box.y - a.box.y;
  if (dy === 0) {
    const i = Math.floor(fraction * a.rows.length);
    const row = a.rows[i]!,
      other = b.rows[i]!;
    const x =
      row.left === other.right
        ? row.left + 0.5
        : row.right === other.left
          ? row.right - 0.5
          : undefined;
    if (x !== undefined) return { x, y: i + 0.5 };
  } else if (dy === a.rows.length || -dy === b.rows.length) {
    const i = dy > 0 ? a.rows.length - 1 : 0;
    const row = a.rows[i]!,
      other = dy > 0 ? b.rows[0]! : b.rows.at(-1)!;
    const start = Math.max(row.left, other.left),
      end = Math.min(row.right, other.right);
    if (end > start) return { x: start + fraction * (end - start), y: i + 0.5 };
  }
  return undefined;
}

export interface Flame {
  contour: Contour;
  start: number;
}

// Keep ignition independent of display cadence. A neighbor can already
// have finished when WebKit supplies the first frame of the next fire.
export function ignition(
  seed: number,
  earlier: readonly Flame[],
  fire?: Flame,
): Origin {
  const draw = draws(seed);
  const spread = 0.13 + 0.82 * draw("spread") ** 2;
  if (fire) {
    const fraction = 0.12 + 0.76 * draw("height");
    let latest = -Infinity,
      origin;
    for (const candidate of earlier) {
      if (candidate.start >= fire.start || candidate.start <= latest) continue;
      const point = touching(fire.contour, candidate.contour, fraction);
      if (point) {
        origin = point;
        latest = candidate.start;
      }
    }
    if (origin) {
      const { x, w, h } = fire.contour.box;
      return [(origin.x - x) / w, origin.y / h, -1, (h / w) * (0.75 + spread)];
    }
  }
  const x = 0.05 + 0.9 * draw("origin");
  const second =
    draw("second") < 0.36
      ? (x < 0.5 ? 0.72 : 0.04) + 0.24 * draw("other edge")
      : -1;
  return [x, draw("height"), second, spread];
}
