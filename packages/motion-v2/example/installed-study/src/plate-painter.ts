import type { StudyReading } from "./study.js";
import type { Variant } from "./stock.js";

export type Shape = ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
type Bodies = { carrier: Shape; hinge: Shape; marked: Shape; cut: number };
type Role = { role: string; life: number };
type Inventory = {
  rows: readonly { id: Role; x: number; y: number; vx: number; vy: number }[];
};
export type PlateReading = Omit<StudyReading, "bonds" | "dust" | "peer"> & {
  bonds: readonly Role[];
  dust?: Inventory;
  peer?: Inventory;
};

import type { stockOf } from "./stock.js";
export const ink = "#a5f0dd",
  amber = "#ffbb76";
type Rigid = Pick<NonNullable<StudyReading["right"]>, "x" | "y" | "angle">;
export function outlines(stock: ReturnType<typeof stockOf>): Bodies {
  const loops = (
    region: typeof stock.source,
    centre: { x: number; y: number },
  ): Shape =>
    region.contours.map((ring) =>
      ring.map((p) => [p.x - centre.x, p.y - centre.y]),
    );
  return {
    carrier: loops(stock.source, stock.parentMass.centroid),
    hinge: loops(stock.left.region, stock.leftMass.centroid),
    marked: loops(stock.right.region, stock.rightMass.centroid),
    cut: stock.spec.cutX,
  };
}
export function point(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  fill: string,
) {
  ctx.beginPath();
  ctx.arc(x, y, size, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}
export function line(
  ctx: CanvasRenderingContext2D,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  color: string,
  thickness = 0.022,
) {
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.strokeStyle = color;
  ctx.lineWidth = thickness;
  ctx.stroke();
}
export function polygon(
  ctx: CanvasRenderingContext2D,
  shape: Shape,
  fill: string,
  edge: string,
) {
  ctx.beginPath();
  for (const loop of shape) {
    if (!loop.length) continue;
    ctx.moveTo(...loop[0]!);
    for (const pt of loop.slice(1)) ctx.lineTo(...pt);
    ctx.closePath();
  }
  ctx.fillStyle = fill;
  ctx.fill("evenodd");
  ctx.strokeStyle = edge;
  ctx.lineWidth = 0.032;
  ctx.stroke();
}
export function rectangle(hw: number, hh: number): Shape {
  return [
    [
      [-hw, -hh],
      [hw, -hh],
      [hw, hh],
      [-hw, hh],
    ],
  ];
}
export function rigid(
  ctx: CanvasRenderingContext2D,
  pose: Rigid | undefined,
  shape: Shape,
  fill: string,
  edge: string,
) {
  if (!pose) return;
  ctx.save();
  ctx.translate(pose.x, pose.y);
  ctx.rotate(pose.angle);
  polygon(ctx, shape, fill, edge);
  ctx.restore();
}
function sector(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  reach: number,
  half: number,
  color: string,
  rim: string,
) {
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.arc(x, y, reach, angle - half, angle + half);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = rim;
  ctx.setLineDash([0.075, 0.06]);
  ctx.lineWidth = 0.022;
  ctx.stroke();
  ctx.setLineDash([]);
}
export function worldLabel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  color: string,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(1, -1);
  ctx.font = "600 .16px ui-monospace, monospace";
  ctx.fillStyle = color;
  ctx.fillText(text, 0, 0);
  ctx.restore();
}
function paintPlate(
  ctx: CanvasRenderingContext2D,
  frame: PlateReading,
  variant: Variant,
  shapes: Bodies,
  highlight: number,
) {
  const light = frame.lamp;
  sector(
    ctx,
    light.at.x,
    light.at.y,
    Math.atan2(light.forward[1], light.forward[0]),
    2.2,
    Math.acos(0.9),
    "#efbd5730",
    "#edbc65c0",
  );
  point(ctx, light.at.x, light.at.y, 0.065, "#fff3b3");
  if (frame.dust) {
    sector(ctx, -0.5, 5.5, 0, 1.5, Math.acos(0.9), "#2eb39927", "#6db6a8ad");
    if (variant === "offset") {
      ctx.strokeStyle = "#a8e4d6ac";
      ctx.lineWidth = 0.02;
      ctx.strokeRect(-0.25, 5.25, 0.95, 0.5);
    }
    worldLabel(
      ctx,
      -0.55,
      6.26,
      variant === "ring" ? "FINITE FAN" : "FAN / CHANNEL FIELD",
      ink,
    );
  }
  rigid(ctx, frame.carrier, shapes.carrier, "#517d83", "#afd5d0");
  rigid(ctx, frame.left, shapes.hinge, "#517d83", "#afd5d0");
  rigid(ctx, frame.right, shapes.marked, "#a36548", amber);
  rigid(ctx, frame.bracket, rectangle(0.16, 0.16), "#7d8b8e", "#b9d1d0");
  rigid(ctx, frame.roller, rectangle(0.2, 0.2), "#bd8f5b", "#f1c893");
  line(ctx, -10, 0, 10, 0, "#a7bfbd", 0.04);
  for (let x = -10; x <= 10; x += 0.24)
    line(ctx, x, -0.16, x + 0.14, 0, "#4c666b", 0.019);
  const carrier = frame.carrier;
  if (carrier) {
    ctx.save();
    ctx.translate(carrier.x, carrier.y);
    ctx.rotate(carrier.angle);
    for (const bridge of frame.bonds) {
      const y = bridge.role === "bridge upper" ? 1.52 : -1.52;
      line(ctx, shapes.cut - 0.24, y, shapes.cut + 0.24, y, amber, 0.075);
    }
    ctx.restore();
  }
  if (frame.pin && frame.bracket)
    point(ctx, frame.bracket.x, frame.bracket.y - 0.17, 0.085, amber);
  point(ctx, frame.mark.x, frame.mark.y, 0.09, ink);
  ctx.beginPath();
  ctx.arc(frame.mark.x, frame.mark.y, 0.17, 0, 7);
  ctx.strokeStyle = ink;
  ctx.lineWidth = 0.03;
  ctx.stroke();
  if (highlight > 0) {
    ctx.save();
    ctx.globalAlpha = highlight;
    ctx.beginPath();
    ctx.arc(frame.mark.x, frame.mark.y, 0.33, 0, 7);
    ctx.strokeStyle = amber;
    ctx.stroke();
    ctx.restore();
  }
  for (const pop of [frame.dust, frame.peer]) {
    if (!pop) continue;
    for (const row of pop.rows) {
      const color = pop === frame.dust ? ink : amber;
      point(
        ctx,
        row.x,
        row.y,
        row.id.role === "marked grain" ? 0.115 : 0.073,
        color,
      );
      if (row.id.role === "marked grain")
        line(
          ctx,
          row.x,
          row.y,
          row.x + 0.35 * row.vx,
          row.y + 0.35 * row.vy,
          color,
        );
    }
  }
  worldLabel(ctx, -3.44, 0.24, "SUPPORT", "#c3d6d4");
}

export function grid(
  canvas: HTMLCanvasElement,
  worldWidth: number,
  worldHeight: number,
  floor: number,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx || canvas.clientWidth === 0) return;
  const dpr = window.devicePixelRatio || 1;
  const { clientWidth: w, clientHeight: h } = canvas;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#0d1c23";
  ctx.fillRect(0, 0, w, h);
  const scale = Math.min(w / worldWidth, h / worldHeight);
  ctx.translate(w * 0.49, h * floor);
  ctx.scale(scale, -scale);
  for (let x = -18; x <= 18; x++)
    line(ctx, x * 0.5, -10, x * 0.5, 10, "#243941", 0.01);
  for (let y = -18; y <= 18; y++)
    line(ctx, -10, y * 0.5, 10, y * 0.5, "#243941", 0.01);
  return ctx;
}

export function paint(
  canvas: HTMLCanvasElement,
  frame: PlateReading,
  variant: Variant,
  shapes: Bodies,
  highlight: number,
) {
  const ctx = grid(canvas, 10, 8.2, 0.91);
  if (!ctx) return;
  paintPlate(ctx, frame, variant, shapes, highlight);
  canvas.dataset.tick = String(frame.tick);
  canvas.dataset.revision = String(frame.revision);
}
