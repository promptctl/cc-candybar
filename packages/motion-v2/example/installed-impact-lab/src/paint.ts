import {
  centroid,
  locate,
  materialSpans,
  nearest,
  plateFrame,
  worldPoint,
} from "@promptctl/candymotion";
import { mark, type XY } from "./geometry.js";
import type { impactLab, PieceMark } from "./study.js";

export type Scene = ReturnType<ReturnType<typeof impactLab>["snapshot"]>;
export type Piece = Scene["bodies"][number];
export type Camera = ReturnType<typeof camera>;

// [LAW:one-source-of-truth] Painting and input use the same current canvas
// rectangle and world mapping, including after a resize or device rotation.
export function camera(canvas: HTMLCanvasElement) {
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, rect.width),
    height = Math.max(1, rect.height);
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const scale = Math.min(width / 9.2, height / 5.4);
  const x = width / 2 - 4.25 * scale,
    y = height / 2 + 2.2 * scale;
  return {
    width,
    height,
    ratio,
    scale,
    x,
    y,
    client(at: { clientX: number; clientY: number }): XY {
      const live = canvas.getBoundingClientRect();
      return {
        x: (at.clientX - live.left - x) / scale,
        y: (y - at.clientY + live.top) / scale,
      };
    },
    screen(at: XY): XY {
      return { x: x + at.x * scale, y: y - at.y * scale };
    },
  };
}

export function localAt(piece: Piece, at: XY) {
  return plateFrame(piece.region, 1).fromWorld(
    { frame: "world", ...at },
    piece.pose,
  );
}

export function pick(
  scene: Scene,
  at: XY,
  preferred?: PieceMark,
  inspectVoid = false,
): PieceMark | undefined {
  const ordered = [...scene.bodies].reverse();
  if (preferred)
    ordered.sort(
      (a, b) => Number(b.id === preferred.id) - Number(a.id === preferred.id),
    );
  for (const piece of ordered) {
    const point = localAt(piece, at),
      where = locate(piece.region, point);
    if (
      where === "material" ||
      where === "boundary" ||
      (inspectVoid && where === "void")
    )
      return { id: piece.id, at: point };
  }
  return undefined;
}

export function nearestGrain(scene: Scene, at: XY, radius: number) {
  let chosen: Scene["grains"][number] | undefined;
  let distance = radius;
  for (const grain of scene.grains) {
    const d = Math.hypot(grain.x - at.x, grain.y - at.y);
    if (d <= distance && (!chosen || d < distance)) {
      chosen = grain;
      distance = d;
    }
  }
  return chosen;
}

export function middle(piece: Piece): XY {
  const centre = centroid(piece.region);
  if (locate(piece.region, centre) === "material") return centre;
  const points = piece.region.contours.flat();
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y);
  const l = Math.min(...xs),
    r = Math.max(...xs),
    b = Math.min(...ys),
    t = Math.max(...ys);
  // Between consecutive vertex heights the horizontal material intervals
  // have positive width. Sample their actual spans, even for a thin frame.
  const heights = [...new Set(ys)].sort((a, b) => a - b);
  let best: { at: XY; width: number } | undefined;
  for (let i = 1; i < heights.length; i++) {
    const y = heights[i - 1]! + (heights[i]! - heights[i - 1]!) / 2;
    for (const span of materialSpans(piece.region, mark(l, y), mark(r, y))) {
      const at = mark(span.start.x + (span.end.x - span.start.x) / 2, y);
      if (
        (!best || span.length > best.width) &&
        locate(piece.region, at) === "material"
      )
        best = { at, width: span.length };
    }
  }
  // A captured contour vertex remains a valid boundary mark even if no
  // interior midpoint is representable at this coordinate scale.
  return best?.at ?? points[0]!;
}

export function strikeMark(piece: Piece, preferred?: XY): XY {
  const points = piece.region.contours.flat();
  const top = Math.max(...points.map((p) => p.y)),
    bottom = Math.min(...points.map((p) => p.y));
  const x = preferred?.x ?? middle(piece).x;
  const rim = nearest(piece.region, mark(x, top + 1)).points[0];
  // Use an interior point close to the rim. The solver measures the real
  // contact patch, including on sloping edges.
  const inside = middle(piece);
  for (const fraction of [0.002, 0.01, 0.05, 0.2, 0.5, 1]) {
    const p = mark(
      rim.x + (inside.x - rim.x) * fraction,
      rim.y + (inside.y - rim.y) * fraction,
    );
    if (p.y >= bottom && locate(piece.region, p) === "material") return p;
  }
  return inside;
}

export function onWorld(piece: Piece, at: XY): XY {
  return plateFrame(piece.region, 1).world(mark(at.x, at.y), piece.pose);
}

export interface Ink {
  readonly selected?: PieceMark;
  readonly grain?: symbol;
  readonly grainName?: string;
  readonly join?: PieceMark;
  readonly nozzle: XY;
  readonly gesture?: readonly XY[];
  readonly mode: string;
  readonly probe?: {
    readonly from: XY;
    readonly to?: XY;
    readonly nearest?: XY;
  };
}

export function paint(canvas: HTMLCanvasElement, scene: Scene, ink: Ink) {
  const cam = camera(canvas),
    ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = Math.round(cam.width * cam.ratio),
    h = Math.round(cam.height * cam.ratio);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  ctx.setTransform(cam.ratio, 0, 0, cam.ratio, 0, 0);
  ctx.clearRect(0, 0, cam.width, cam.height);
  const bg = ctx.createRadialGradient(
    cam.width * 0.4,
    cam.height * 0.3,
    0,
    cam.width / 2,
    cam.height / 2,
    cam.width * 0.8,
  );
  bg.addColorStop(0, "#19323d");
  bg.addColorStop(1, "#0a1521");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, cam.width, cam.height);
  ctx.setTransform(
    cam.ratio * cam.scale,
    0,
    0,
    -cam.ratio * cam.scale,
    cam.ratio * cam.x,
    cam.ratio * cam.y,
  );
  const line = (
    a: XY,
    b: XY,
    colour: string,
    width = 1,
    dash: number[] = [],
  ) => {
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = colour;
    ctx.lineWidth = width / cam.scale;
    ctx.setLineDash(dash.map((n) => n / cam.scale));
    ctx.stroke();
    ctx.setLineDash([]);
  };
  const dot = (p: XY, radius: number, fill: string, stroke?: string) => {
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.5 / cam.scale;
      ctx.stroke();
    }
  };
  const label = (at: XY, value: string, colour = "#b4c9d0") => {
    const p = cam.screen(at);
    ctx.save();
    ctx.setTransform(cam.ratio, 0, 0, cam.ratio, 0, 0);
    ctx.font = "600 11px ui-monospace, monospace";
    ctx.fillStyle = colour;
    const width = ctx.measureText(value).width;
    ctx.fillText(
      value,
      Math.max(2, Math.min(cam.width - width - 3, p.x + 6)),
      Math.max(12, Math.min(cam.height - 3, p.y - 6)),
    );
    ctx.restore();
  };
  for (let x = 0; x <= 8.5; x += 0.25)
    line({ x, y: 0 }, { x, y: 4.4 }, x % 1 === 0 ? "#31505c" : "#203844");
  for (let y = 0; y <= 4.4; y += 0.25)
    line({ x: 0, y }, { x: 8.5, y }, y % 1 === 0 ? "#31505c" : "#203844");
  line({ x: 0, y: 0 }, { x: 8.5, y: 0 }, "#62818b", 1.5);
  label({ x: 0, y: 0 }, "0 m");
  label({ x: 7.8, y: 0 }, "8.5 m");
  scene.settings.fans.forEach((fan, i) => {
    const [dx, dy] = fan.direction,
      length = Math.hypot(dx, dy),
      u = dx / length,
      v = dy / length;
    const colour = i ? "#d399ff" : "#65c9ff";
    if (fan.enabled)
      for (let d = 0.55; d < 5; d += 0.55) {
        const p = { x: fan.at.x + d * u, y: fan.at.y + d * v };
        line(
          { x: p.x - 0.14 * u - 0.09 * v, y: p.y - 0.14 * v + 0.09 * u },
          p,
          colour,
          1.5,
        );
        line(
          { x: p.x - 0.14 * u + 0.09 * v, y: p.y - 0.14 * v - 0.09 * u },
          p,
          colour,
          1.5,
        );
      }
    dot(fan.at, 0.12, fan.enabled ? colour : "#32434e", colour);
    label(fan.at, `FAN ${i ? "B" : "A"}${fan.enabled ? "" : " · off"}`, colour);
  });
  for (const piece of scene.bodies) {
    const frame = plateFrame(piece.region, 1),
      path = new Path2D();
    for (const loop of piece.region.contours) {
      loop.forEach((p, i) => {
        const q = frame.world(p, piece.pose);
        if (!i) path.moveTo(q.x, q.y);
        else path.lineTo(q.x, q.y);
      });
      path.closePath();
    }
    const selected = ink.selected?.id === piece.id;
    ctx.fillStyle = selected ? "#317c89" : "#256171";
    ctx.fill(path, "evenodd");
    ctx.strokeStyle = selected ? "#9ef4df" : "#71c6d5";
    ctx.lineWidth = (selected ? 2.5 : 1.5) / cam.scale;
    ctx.stroke(path);
    if (selected) {
      const p = onWorld(piece, ink.selected!.at);
      dot(p, 0.055, "#d5ffb0", "#0b2833");
    }
  }
  const link = (connection: Scene["mount"], colour: string) => {
    if (!connection) return;
    const point = (p: typeof connection.a): XY => {
      const piece = scene.bodies.find((b) => b.id === p.frame.local);
      return piece ? worldPoint(piece.pose, p) : p;
    };
    const a = point(connection.a),
      b = point(connection.b);
    line(a, b, colour, 2);
    dot(a, 0.075, "#10212b", colour);
    dot(b, 0.045, colour);
  };
  link(scene.mount, "#ffca72");
  link(scene.catch, "#ffca72");
  for (const grain of scene.grains) {
    dot(grain, 0.055, "#ffc46a", "#ffe5a4");
    line(
      grain,
      { x: grain.x + grain.vx * 0.035, y: grain.y + grain.vy * 0.035 },
      "#ffe6a2",
      1.2,
    );
    if (grain.id === ink.grain) {
      ctx.beginPath();
      ctx.arc(grain.x, grain.y, Math.max(0.11, 7 / cam.scale), 0, Math.PI * 2);
      ctx.strokeStyle = "#f5a7f5";
      ctx.lineWidth = 2 / cam.scale;
      ctx.stroke();
      if (ink.grainName) label(grain, ink.grainName, "#f5a7f5");
    }
  }
  if (scene.hammer) {
    const p = scene.hammer;
    line(p, { x: p.x, y: p.y + 0.35 }, "#c1d1d8", 4);
    dot(p, 0.1, "#f8aa68", "#ffe1b7");
  } else {
    const piece = scene.bodies.find((p) => p.id === ink.selected?.id);
    if (piece && ink.selected) {
      const target = onWorld(piece, strikeMark(piece, ink.selected.at)),
        p = { x: target.x, y: target.y + 0.55 };
      line(p, { x: p.x, y: p.y + 0.35 }, "#c1d1d8", 4);
      dot(p, 0.1, "#f8aa68", "#ffe1b7");
      line(target, p, "#e3aa6a", 1.5, [3, 4]);
      label(p, "STRIKER", "#ffca83");
    }
  }
  dot(ink.nozzle, 0.085, "#98b9ff", "#e0eaff");
  label(ink.nozzle, "NOZZLE", "#a9c4ff");
  if (ink.join) {
    const p = scene.bodies.find((b) => b.id === ink.join!.id);
    if (p) dot(onWorld(p, ink.join.at), 0.09, "#ffca72");
  }
  if (ink.probe) {
    const p = scene.bodies.find((b) => b.id === ink.selected?.id);
    if (p) {
      const a = onWorld(p, ink.probe.from);
      dot(a, 0.07, "#f5a7f5");
      if (ink.probe.to) line(a, onWorld(p, ink.probe.to), "#f5a7f5", 2, [5, 4]);
      if (ink.probe.nearest)
        line(a, onWorld(p, ink.probe.nearest), "#f5a7f5", 1.5, [3, 3]);
    }
  }
  if (ink.gesture?.length) {
    ctx.beginPath();
    ink.gesture.forEach((p, i) =>
      i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y),
    );
    ctx.strokeStyle = "#f5a7f5";
    ctx.lineWidth = 2 / cam.scale;
    ctx.setLineDash([5 / cam.scale, 4 / cam.scale]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}
