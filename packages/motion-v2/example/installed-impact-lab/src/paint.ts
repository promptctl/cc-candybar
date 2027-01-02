import {
  centroid,
  locate,
  plateFrame,
  type Region,
} from "@promptctl/candymotion";
import { asMark, type XY, type stock } from "./geometry.js";
import { bounds, duration, type strike } from "./sheet.js";
import type { Finish } from "./finish.js";
import { relief } from "./relief.js";
import type { impactLab, PieceMark } from "./study.js";

export type Scene = ReturnType<ReturnType<typeof impactLab>["snapshot"]>;
type Piece = Scene["bodies"][number];
type Material = Region<typeof stock>;
type Cut = ReturnType<typeof strike>;
type Camera = ReturnType<typeof camera>;

export function camera(
  canvas: HTMLCanvasElement,
  upright?: boolean,
  compact = false,
) {
  const { width, height } = canvas.getBoundingClientRect();
  const portrait = upright ?? height > width;
  const size = compact ? { x: 2.13, y: 1.12 } : bounds(portrait);
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const scale = Math.min(width / (2 * size.x), height / (2 * size.y));
  const x = width / 2,
    y = height / 2;
  return {
    width,
    height,
    x,
    y,
    scale,
    ratio,
    portrait,
    size,
    client(p: MouseEvent): XY {
      const { left, top } = canvas.getBoundingClientRect();
      return {
        x: (p.clientX - left - x) / scale,
        y: (y + top - p.clientY) / scale,
      };
    },
    screen(at: XY): XY {
      return { x: x + at.x * scale, y: y - at.y * scale };
    },
  };
}

export function arrowPosition(
  e: KeyboardEvent,
  at: XY,
  size: XY,
): XY | undefined {
  const step = e.shiftKey ? 0.03 : 0.13;
  const clamp = (v: number, limit: number) =>
    Math.min(limit, Math.max(-limit, v));
  switch (e.key) {
    case "ArrowRight":
      return { x: clamp(at.x + step, size.x), y: at.y };
    case "ArrowLeft":
      return { x: clamp(at.x - step, size.x), y: at.y };
    case "ArrowUp":
      return { x: at.x, y: clamp(at.y + step, size.y) };
    case "ArrowDown":
      return { x: at.x, y: clamp(at.y - step, size.y) };
    default:
      return undefined;
  }
}

function outline(region: Material) {
  const path = new Path2D();
  for (const loop of region.contours) {
    path.moveTo(loop[0]!.x, loop[0]!.y);
    for (const p of loop.slice(1)) path.lineTo(p.x, p.y);
    path.closePath();
  }
  return { path, c: centroid(region), frame: plateFrame(region, 1) };
}

const contours = new WeakMap<Material, ReturnType<typeof outline>>();
function local(region: Material) {
  let data = contours.get(region);
  if (!data) {
    data = outline(region);
    contours.set(region, data);
  }
  return data;
}

export function pick(scene: Scene, at: XY): PieceMark | undefined {
  for (const p of [...scene.bodies].reverse()) {
    const pt = local(p.region).frame.fromWorld(
      { frame: "world", ...at },
      p.pose,
    );
    const where = locate(p.region, pt);
    if (where === "material" || where === "boundary")
      return { id: p.id, at: pt };
  }
  return undefined;
}

export function onWorld(piece: Piece, at: XY): XY {
  return local(piece.region).frame.world(asMark(at), piece.pose);
}

export interface Ink {
  readonly hit?: { at: XY; mark: XY; cut: Cut; seconds: number };
  readonly reticle?: XY;
  readonly drag?: { from: XY; to: XY };
  readonly held: readonly PieceMark[];
  readonly source?: XY;
  readonly fan?: { at: XY; to: XY };
}

function line(g: CanvasRenderingContext2D, a: XY, b: XY) {
  g.beginPath();
  g.moveTo(a.x, a.y);
  g.lineTo(b.x, b.y);
  g.stroke();
}

function circle(g: CanvasRenderingContext2D, at: XY, r: number, fill?: string) {
  g.beginPath();
  g.arc(at.x, at.y, r, 0, 2 * Math.PI);
  if (fill) {
    g.fillStyle = fill;
    g.fill();
  }
  g.stroke();
}

function trace(hit: NonNullable<Ink["hit"]>) {
  const path = new Path2D(),
    glint = new Path2D();
  for (const {
    wall: { start: a, end: b },
    seconds,
  } of hit.cut.cracks) {
    if (hit.seconds < seconds) break;
    path.moveTo(a.x, a.y);
    path.lineTo(b.x, b.y);
    if (hit.seconds < duration && hit.seconds - seconds < duration * 0.14) {
      glint.moveTo(a.x, a.y);
      glint.lineTo(b.x, b.y);
    }
  }
  return { path, glint };
}

function fissures(
  g: CanvasRenderingContext2D,
  { path, glint }: ReturnType<typeof trace>,
  unit: number,
  kind: Finish["pattern"]["kind"],
) {
  g.lineCap = "round";
  g.strokeStyle = "#100e26d9";
  g.lineWidth =
    (kind === "granular" ? 2.6 : kind === "radial" ? 1.45 : 1.9) * unit;
  g.stroke(path);
  g.save();
  g.translate(-unit * 0.55, unit * 0.8);
  g.strokeStyle = kind === "radial" ? "#eeffff" : "#fff2ddbc";
  g.lineWidth = (kind === "radial" ? 1.05 : 0.86) * unit;
  g.stroke(path);
  g.shadowColor = "#ffb26d";
  g.shadowBlur = 8;
  g.strokeStyle = "#fff9d7";
  g.lineWidth = 1.9 * unit;
  g.stroke(glint);
  g.restore();
}

function marker(g: CanvasRenderingContext2D, at: XY, color: string) {
  g.strokeStyle = "#14172d";
  g.lineWidth = 2;
  circle(g, at, 8, color);
  circle(g, at, 2, "#ffe6be");
}

function guides(
  g: CanvasRenderingContext2D,
  view: Camera,
  ink: Ink,
  scene: Scene,
) {
  const { screen } = view;
  const held = ink.held.flatMap(({ id, at }) => {
    const piece = scene.bodies.find((p) => p.id === id);
    return piece ? [screen(onWorld(piece, at))] : [];
  });
  if (held.length === 2) {
    g.strokeStyle = "#ffcb8b";
    g.lineWidth = 3;
    line(g, held[0]!, held[1]!);
  }
  for (const at of held) marker(g, at, "#ff825d");
  if (ink.source) marker(g, screen(ink.source), "#ffdf81");
  if (ink.fan || ink.drag) {
    const a = screen(ink.drag?.from ?? ink.fan!.at),
      b = screen(ink.drag?.to ?? ink.fan!.to);
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    g.save();
    g.lineWidth = 2;
    g.strokeStyle = ink.drag ? "#fff2cb" : "#89f9fa";
    g.setLineDash([5, 4]);
    line(g, a, b);
    g.setLineDash([]);
    for (const d of [-0.55, 0.55])
      line(g, b, {
        x: b.x - 10 * Math.cos(angle + d),
        y: b.y - 10 * Math.sin(angle + d),
      });
    marker(g, a, ink.drag ? "#ffad72" : "#74f1ff");
    g.restore();
  }
  if (ink.reticle) {
    const a = screen(ink.reticle);
    g.save();
    g.strokeStyle = "#fff";
    g.lineWidth = 1.8;
    g.shadowBlur = 5;
    g.shadowColor = "#180f28";
    circle(g, a, 14, "#15172a44");
    circle(g, a, 2, "#fff");
    g.translate(a.x, a.y);
    for (let i = 0; i < 4; i++) {
      g.rotate(Math.PI / 2);
      line(g, { x: 0, y: 11 }, { x: 0, y: 19 });
    }
    g.restore();
  }
}

export function paint(
  canvas: HTMLCanvasElement,
  view: Camera,
  { image: print, printed, pattern, angle }: Finish,
  scene: Scene,
  ink: Ink,
) {
  const { width, height, x, y, scale, ratio, screen } = view;
  if (canvas.width !== Math.round(width * ratio))
    canvas.width = Math.round(width * ratio);
  if (canvas.height !== Math.round(height * ratio))
    canvas.height = Math.round(height * ratio);
  const g = canvas.getContext("2d")!;
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.clearRect(0, 0, width, height);
  g.lineJoin = "round";
  g.lineCap = "round";
  const unit = 1 / scale;
  const separated = scene.bodies.length > 1;
  const cracks = ink.hit && trace(ink.hit);
  const damage =
    ink.hit && relief(ink.hit.cut, ink.hit.seconds, pattern, angle);
  for (const piece of scene.bodies) {
    const { pose, region } = piece,
      { path, c } = local(region);
    g.save();
    g.translate(x + pose.x * scale, y - pose.y * scale);
    g.scale(scale, -scale);
    g.rotate(pose.angle);
    g.translate(-c.x, -c.y);
    g.save();
    g.translate(0, -4 * unit);
    g.fillStyle = "#3c3e62";
    g.shadowColor = "#040412b5";
    g.shadowBlur = separated ? 10 : 35;
    g.shadowOffsetY = separated ? 7 : 18;
    g.fill(path, "evenodd");
    g.restore();
    g.save();
    g.clip(path, "evenodd");
    g.save();
    g.translate(2, 1);
    if (view.portrait && printed) g.rotate(-Math.PI / 2);
    g.scale(1, -1);
    if (view.portrait && printed)
      g.drawImage(print, 836, 0, 512, 1024, -1, -2, 2, 4);
    else g.drawImage(print, -2, -1, 4, 2);
    g.restore();
    if (damage) g.drawImage(damage, 0, 0, 4, 2);
    if (cracks) fissures(g, cracks, Math.min(0.021, unit), pattern.kind);
    g.restore();
    const highlighted = ink.held.some((h) => h.id === piece.id);
    g.lineWidth = unit * (highlighted ? 2 : 1);
    g.strokeStyle = highlighted
      ? "#ffba79"
      : separated
        ? "#fff1e2ac"
        : "#c2d9ff73";
    g.stroke(path);
    g.restore();
  }
  if (ink.hit && ink.hit.seconds < duration * 0.52) {
    const progress = ink.hit.seconds / (duration * 0.52);
    g.save();
    g.globalAlpha = 1 - progress;
    g.lineWidth = 2;
    g.strokeStyle = "#ffebbb";
    circle(g, screen(ink.hit.at), 5 + progress * 0.46 * scale, "#fff8e022");
    g.restore();
  }
  g.save();
  g.globalCompositeOperation = "lighter";
  g.shadowColor = "#ff7e24";
  g.shadowBlur = 6;
  for (const p of scene.grains) {
    const a = screen(p);
    g.strokeStyle = "#ffad61";
    g.lineWidth = 2.5;
    line(g, a, screen({ x: p.x - 0.022 * p.vx, y: p.y - 0.022 * p.vy }));
    g.fillStyle = "#fff0ac";
    g.fillRect(a.x - 1, a.y - 1, 2, 2);
  }
  g.restore();
  guides(g, view, ink, scene);
}
