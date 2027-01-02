import type { BondPattern } from "@promptctl/candymotion";
import { duration, type strike } from "./sheet.js";

type Cut = ReturnType<typeof strike>;
const cache = new WeakMap<Cut, HTMLCanvasElement>();

function progress(seconds: number, onset: number) {
  return seconds >= duration
    ? 1
    : Math.min(1, Math.max(0, (seconds - onset) / (duration * 0.12)));
}

// Approximate the out-of-plane impression from the permanent in-plane
// opening. Its area sets the footprint. Strong slips locate the bottom
// and bias its shape without tracing every mesh boundary as a scratch.
function dent(g: CanvasRenderingContext2D, cut: Cut, seconds: number) {
  let area = 0,
    weight = 0,
    mx = 0,
    my = 0,
    xx = 0,
    xy = 0,
    yy = 0;
  for (const {
    wall: { start: a, end: b },
    permanentOpening,
    seconds: onset,
  } of cut.yielding) {
    const slip = permanentOpening * progress(seconds, onset);
    const opened = slip * Math.hypot(b.x - a.x, b.y - a.y);
    const w = opened * slip * slip;
    const x = (a.x + b.x) / 2,
      y = (a.y + b.y) / 2;
    area += opened;
    weight += w;
    mx += x * w;
    my += y * w;
    xx += x * x * w;
    xy += x * y * w;
    yy += y * y * w;
  }
  if (!weight) return;
  const cx = mx / weight,
    cy = my / weight;
  const u = xx / weight - cx * cx,
    v = yy / weight - cy * cy;
  const axis = (u - v) / (u + v + 0.01),
    shear = (2 * (xy / weight - cx * cy)) / (u + v + 0.01);
  const radius = 0.08 + 2 * Math.sqrt(area);
  const depth = Math.min(1, (area / 0.038) ** 0.32);
  const scale = g.canvas.width / 4;
  const span = Math.ceil(1.8 * radius * scale);
  const image = g.createImageData(2 * span, 2 * span);
  const left = Math.round(cx * scale) - span,
    bottom = Math.round(cy * scale) - span;
  for (let j = 0; j < image.height; j++) {
    for (let i = 0; i < image.width; i++) {
      const x = ((i + left) / scale - cx) / radius,
        y = ((j + bottom) / scale - cy) / radius;
      const dx = x - 0.4 * (axis * x + shear * y),
        dy = y + 0.4 * (axis * y - shear * x);
      const r = Math.sqrt(x * dx + y * dy);
      if (r > 1.35 || !r) continue;
      // Broad inward slope, then the much narrower reverse slope of
      // displaced stock at the rim. Light comes from the upper left.
      const face = (dx - 0.75 * dy) / (1.25 * r);
      const slope =
        3.6 * r * Math.exp(-2.8 * r * r) -
        0.44 * Math.exp(-(((r - 0.98) / 0.14) ** 2));
      const light =
        Math.tanh(face * slope * 1.55) - 0.22 * Math.exp(-6 * r * r);
      const p = 4 * (i + j * image.width);
      image.data[p] = light > 0 ? 255 : 9;
      image.data[p + 1] = light > 0 ? 255 : 15;
      image.data[p + 2] = light > 0 ? 255 : 32;
      image.data[p + 3] = Math.abs(light) * depth * 222;
    }
  }
  g.putImageData(image, left, bottom);
}

// Show local loss of cohesion as fine exposed fibers, with the directions
// of the actual layup. Only the through-cracks get a dark open edge.
function fray(
  g: CanvasRenderingContext2D,
  cut: Cut,
  seconds: number,
  axes: readonly number[],
) {
  const scale = g.canvas.width / 4;
  g.scale(scale, scale);
  g.lineCap = "round";
  for (const {
    wall: { start: a, end: b },
    fraction,
    seconds: onset,
  } of cut.softening) {
    const wear = fraction ** 2 * progress(seconds, onset);
    if (wear < 0.03) continue;
    g.save();
    g.translate((a.x + b.x) / 2, (a.y + b.y) / 2);
    g.globalAlpha = wear;
    // Expose the ply closest to the local split, not a repeated cross
    // at every site where the matrix has begun to weaken.
    const tangent = (angle: number) =>
      Math.abs((b.x - a.x) * Math.cos(angle) + (b.y - a.y) * Math.sin(angle));
    const angle = axes.reduce((best, axis) =>
      tangent(axis) > tangent(best) ? axis : best,
    );
    g.rotate(angle);
    for (let i = -3; i <= 3; i++) {
      const shift = Math.sin(a.x * 214 + b.y * 391 + i * 1.9);
      const length = (0.04 + 0.06 * wear) * (1 - i * i * 0.06);
      g.beginPath();
      g.moveTo(length * (shift * 0.6 - 1), i * 0.009);
      g.lineTo(length * (shift * 0.6 + 1), i * 0.009);
      g.lineWidth = i % 2 ? 0.008 : 0.012;
      g.strokeStyle = i % 2 ? "#130e1e8a" : "#fff5deb0";
      g.stroke();
    }
    g.restore();
  }
}

export function relief(
  cut: Cut,
  seconds: number,
  pattern: BondPattern,
  angle: number,
) {
  const saved = cache.get(cut);
  if (saved && seconds >= duration) return saved;
  if (
    !cut.yielding.length &&
    (pattern.kind !== "fibers" || !cut.softening.length)
  )
    return;
  const layer = document.createElement("canvas");
  layer.width = 768;
  layer.height = 384;
  const g = layer.getContext("2d")!;
  if (cut.yielding.length) dent(g, cut, seconds);
  if (pattern.kind === "fibers")
    fray(
      g,
      cut,
      seconds,
      pattern.plies.map((orientation) => orientation + angle),
    );
  if (seconds >= duration) cache.set(cut, layer);
  return layer;
}
