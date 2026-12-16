import type { WebMotion } from "../bar-window/motion.js";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export const TRACE_MS = 1250;
type Call = NonNullable<WebMotion["trace"]>;
interface Point {
  x: number;
  y: number;
}

// A call can return before the next presentation. Its completed observation
// drives one outgoing and one returning pulse, independent of the live label.
export function traceCall(
  ctx: CanvasRenderingContext2D,
  source: Rect,
  target: Rect,
  call: Call,
  age: number,
) {
  const t = age / TRACE_MS;
  if (t >= 1) return false;
  const bottom = (box: Rect): Point => ({
    x: box.x + box.w / 2,
    y: box.y + box.h - 3,
  });
  const a = bottom(source),
    b = bottom(target);
  const top = Math.min(a.y, b.y) - source.h * 1.45;
  const mid = (a.x + b.x) / 2;
  const at = (u: number) => ({
    x: (1 - u) ** 2 * a.x + 2 * u * (1 - u) * mid + u * u * b.x,
    y: (1 - u) ** 2 * a.y + 2 * u * (1 - u) * top + u * u * b.y,
  });
  const out = t < 0.5;
  const color = out
    ? "#7cffff"
    : {
        fail: "#ff3357",
        pass: "#10ef97",
        warn: "#ffbc32",
        returned: "#b89fff",
      }[call.result];
  ctx.save();
  ctx.globalAlpha = Math.min(1, (1 - t) * 6);
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.quadraticCurveTo(mid, top, b.x, b.y);
  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(30,14,57,.34)";
  ctx.stroke();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(255,255,255,.46)";
  ctx.stroke();
  const u = (1 - Math.cos(t * Math.PI * 2)) / 2;
  const head = at(u);
  ctx.shadowColor = color;
  ctx.shadowBlur = 6;
  const tail = out ? Math.max(0, u - 0.22) : Math.min(1, u + 0.22);
  for (let i = 0; i < 14; i++) {
    const p = at(tail + ((u - tail) * i) / 14);
    ctx.beginPath();
    ctx.arc(p.x, p.y, i / 8, 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
  }
  ctx.beginPath();
  ctx.arc(head.x, head.y, 4, 0, 2 * Math.PI);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.fillStyle = "white";
  ctx.fill();
  ctx.stroke();
  ctx.restore();
  return true;
}
