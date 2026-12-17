import { Oklch } from "@promptctl/rich-js";
import type { ImpactFrame } from "../render/impact.js";
import type { Glyph, Rect } from "../render/picture.js";
import { ink, incandescence } from "./motion-ink.js";
import { motionContext } from "./paint.js";

const levels = 48;
const tones = Array.from({ length: levels + 1 }, (_, i) =>
  ink(incandescence(i / levels)),
);
const tone = (heat: number) => tones[Math.round(heat * levels)]!;

// Build the halo strip once. A thousand hot fragments only need blits.
function halos(doc: Document) {
  const canvas = doc.createElement("canvas");
  canvas.width = (levels + 1) * 32;
  canvas.height = 32;
  const c = motionContext(canvas)!;
  for (let i = 0; i <= levels; i++) {
    const x = i * 32;
    const { l, c: chroma, h } = incandescence(Math.max(0, i / levels - 0.24));
    const g = c.createRadialGradient(x + 16, 16, 0, x + 16, 16, 16);
    for (const [r, power] of [
      [0, 0.79],
      [0.14, 0.38],
      [0.35, 0.105],
      [0.65, 0.018],
      [1, 0],
    ] as const)
      g.addColorStop(r, ink(new Oklch(l, chroma, h, (power * i) / levels)));
    c.fillStyle = g;
    c.fillRect(x, 0, 32, 32);
  }
  return canvas;
}

function reflection(glyph: Glyph) {
  // Browser-resolved system colors can participate alongside panel hex.
  const color = glyph.paper ?? glyph.ink!;
  return `color-mix(in oklch, ${color} 67%, ${glyph.ink ?? "white"})`;
}

// [LAW:decomposition] Air shares only the bar's coordinate system. The
// canvas can extend far beyond its bounds. No label mask reaches this layer.
export function sparks(canvas: HTMLCanvasElement, view: Rect, scale: number) {
  const { x, y, w, h } = view;
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  Object.assign(canvas.style, {
    position: "absolute",
    pointerEvents: "none",
    left: x + "px",
    top: y + "px",
    width: w + "px",
    height: h + "px",
  });
  const ctx = motionContext(canvas);
  if (!ctx) throw Error("Cannot draw sparks without a 2D canvas");
  const c = ctx;
  const sheet = halos(canvas.ownerDocument);
  c.scale(canvas.width / w, canvas.height / h);
  c.translate(-x, -y);
  c.globalCompositeOperation = "lighter";
  function glow(x: number, y: number, heat: number, r: number, height = r) {
    c.drawImage(
      sheet,
      Math.round(heat * levels) * 32,
      0,
      32,
      32,
      x - r,
      y - height,
      2 * r,
      2 * height,
    );
  }
  function streak(
    x: number,
    y: number,
    dx: number,
    dy: number,
    width: number,
    color: string,
  ) {
    c.beginPath();
    c.moveTo(x - dx, y - dy);
    c.lineTo(x, y);
    c.lineWidth = width;
    c.strokeStyle = color;
    c.stroke();
  }

  return ({ faces, particles }: ImpactFrame) => {
    c.clearRect(x, y, w, h);
    for (const { solid, edge, air, light, shift, strain = 0 } of faces) {
      const heat = Math.max(light, strain * 0.62);
      if (heat > 0) {
        for (const b of solid.section.boxes) {
          c.globalAlpha = heat * 0.89;
          glow(
            b.x + b.w / 2,
            b.y + b.h / 2 + shift,
            0.52 + heat * 0.48,
            b.w * 0.8 + b.h,
            b.h * 2.8,
          );
        }
      }
      if (edge)
        for (const { tile, heat } of edge) {
          c.globalAlpha = 0.92 * heat;
          c.fillStyle = tone(0.56 + 0.44 * heat);
          c.fillRect(tile.x, tile.y + shift, tile.w, tile.h);
        }
      if (air)
        for (const p of air) {
          const { x, y, tail, glyph, light, size } = p;
          const color = reflection(glyph);
          c.globalAlpha = 0.59;
          streak(x, y, x - tail.x, y - tail.y, size * 1.1, color);
          c.globalAlpha = 0.24;
          c.fillStyle = color;
          c.fillRect(x - 2 * size, y - 2 * size, 4 * size, 4 * size);
          c.globalAlpha = 0.97;
          if (light > 0) glow(x, y, 0.46 + light * 0.54, size * 10);
          c.fillStyle =
            light > 0 ? tone(0.48 + 0.52 * light) : (glyph.ink ?? color);
          c.fillRect(x - size, y - size, 2 * size, 2 * size);
        }
    }
    for (const { x, y, vx, vy, heat, launch } of particles) {
      const r = launch.radius * (0.68 + 0.32 * heat);
      const exposure = 0.015 * heat;
      c.globalAlpha = Math.min(1, heat * 7);
      if (heat > 0.24) glow(x, y, heat, r * (3 + heat * 5.5));
      if (Math.hypot(vx, vy) * exposure > 1)
        streak(x, y, vx * exposure, vy * exposure, r, tone(heat * 0.75));
      c.fillStyle = tone(heat);
      if (launch.mass > 1) {
        c.save();
        c.translate(x, y);
        c.rotate(Math.atan2(vy, vx));
        c.fillRect(-1.2 * r, -0.68 * r, 2.4 * r, 1.36 * r);
        c.restore();
      } else c.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
  };
}
