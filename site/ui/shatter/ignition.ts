import { draws } from "../../../src/utils/seed";
import type { Site, Support, SurfaceMotion } from "../../../src/render/shatter/matter";

// [LAW:one-source-of-truth] The bounding boxes overlap at an arrow. Use the
// occupied pixels at the chosen height to find its actual shared contour.
function contact(site: Site, other: Site, fraction: number) {
  const top = site.rows[0]!, bottom = site.rows.at(-1)!;
  const otherBottom = other.rows.at(-1)!, otherTop = other.rows[0]!;
  function across(a: typeof top, b: typeof top) {
    const left = Math.max(a.x, b.x), right = Math.min(a.x + a.w, b.x + b.w);
    return left < right ? { x: left + (right - left) * fraction, y: a.y + .5 } : undefined;
  }
  if (otherBottom.y + 1 === top.y) return across(top, otherBottom);
  if (bottom.y + 1 === otherTop.y) return across(bottom, otherTop);
  const first = Math.max(top.y, otherTop.y), last = Math.min(bottom.y, otherBottom.y);
  if (first > last) return;
  const y = first + Math.floor(fraction * (last - first + 1));
  const a = site.rows[y - top.y]!, b = other.rows[y - otherTop.y]!;
  if (a.x === b.x + b.w) return { x: a.x + .5, y: y + .5 };
  if (a.x + a.w === b.x) return { x: a.x + a.w - .5, y: y + .5 };
  return undefined;
}

// [LAW:no-ambient-temporal-coupling] An earlier flame can already be gone
// when we seek here. Its start stays on the support for the whole pass.
export function ignition(s: Support, supports: readonly Support[], motion: SurfaceMotion, width: number) {
  const draw = draws(s.seed);
  const spread = .13 + .82 * draw("spread") ** 2;
  if (motion.effect === "burn") {
    const fraction = .12 + .76 * draw("height");
    let latest = -1, point;
    for (const neighbor of supports) {
      const fire = motion.phase === "entry" ? neighbor.arrival?.motion
        : neighbor.press?.kind === "effect" ? neighbor.press.motion : undefined;
      if (fire?.effect !== "burn" || fire.start >= motion.start || fire.start <= latest) continue;
      const edge = contact(s.site, neighbor.site, fraction);
      if (!edge) continue;
      point = edge;
      latest = fire.start;
    }
    if (point) {
      const { center, rows } = s.site;
      return { x: .5 + (point.x - center.x) / width, y: .5 + (point.y - center.y) / rows.length,
        second: -1, spread: rows.length / width * (.75 + spread) };
    }
  }
  const x = .05 + .9 * draw("origin");
  const second = draw("second") < .36 ? (x < .5 ? .72 : .04) + .24 * draw("other edge") : -1;
  return { x, y: draw("height"), second, spread };
}
