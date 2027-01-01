import { cornerRadius } from "./block-face.js";
import { type Point, type Tile, width, height } from "./sandbox.js";

const colours = [
  "#a6fa4a",
  "#4ba7ff",
  "#ff567b",
  "#ffad38",
  "#9770ff",
  "#37e2c6",
];

// Cache the moulded faces at display density. Rotation and translation
// belong to the live picture, so they never allocate another sprite.
function sprite(tile: Tile, scale: number) {
  const w = 2 * tile.halfWidth * scale,
    h = 2 * tile.halfHeight * scale;
  const size = Math.min(w, h);
  const colour =
    colours[
      (tile.index * 5 + Math.floor(tile.index / 6) * 3) % colours.length
    ]!;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(w + 4);
  canvas.height = Math.ceil(h + 4);
  const pen = canvas.getContext("2d")!;
  pen.translate(canvas.width / 2, canvas.height / 2);
  function rect(inset: number, fill: string | CanvasGradient) {
    pen.beginPath();
    pen.roundRect(
      -w / 2 + inset,
      -h / 2 + inset,
      w - 2 * inset,
      h - 2 * inset,
      cornerRadius(tile) * scale - inset / 2,
    );
    pen.fillStyle = fill;
    pen.fill();
  }
  function gloss(from: string, mid: string, to: string) {
    const grad = pen.createLinearGradient(-w / 3, -h / 2, w / 3, h / 2);
    grad.addColorStop(0, from);
    grad.addColorStop(0.45, mid);
    grad.addColorStop(1, to);
    return grad;
  }
  rect(0, colour);
  rect(0, gloss("#ffffffee", "#ffffff30", "#14062bb0"));
  rect(size * 0.035, colour);
  rect(size * 0.035, gloss("#ffffff55", "#ffffff00", "#15002040"));
  pen.lineWidth = Math.max(1, size * 0.012);
  pen.strokeStyle = "#ffffff70";
  pen.stroke();
  const die = (tile.index % 6) + 1;
  function pip(x: number, y: number) {
    const r = size * 0.081;
    const cx = x * size * 0.246,
      cy = y * size * 0.246;
    pen.beginPath();
    pen.arc(cx, cy + r * 0.17, r, 0, 2 * Math.PI);
    pen.fillStyle = "#ffffff80";
    pen.fill();
    pen.beginPath();
    pen.arc(cx, cy, r, 0, 2 * Math.PI);
    pen.fillStyle = "#0e1422";
    pen.fill();
  }
  if (w < h * 0.5) {
    pen.fillStyle = "#10132388";
    pen.fillRect(-size * 0.4, -1, size * 0.8, 2);
    for (let i = 0; i < die; i++) pip(0, (i - (die - 1) / 2) * 1.3 - h / size);
  } else {
    if (die % 2) pip(0, 0);
    if (die >= 2) {
      pip(-1, 1);
      pip(1, -1);
    }
    if (die >= 4) {
      pip(-1, -1);
      pip(1, 1);
    }
    if (die === 6) {
      pip(-1, 0);
      pip(1, 0);
    }
  }
  return canvas;
}

export function stage(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d")!;
  const faces = new Map<Tile["id"], HTMLCanvasElement>();
  function point(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) * width) / rect.width,
      y: ((rect.bottom - event.clientY) * height) / rect.height,
    };
  }
  function arrow(from: Point, to: Point, ink: string) {
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    for (const turn of [-0.5, 0.5]) {
      ctx.moveTo(to.x, to.y);
      ctx.lineTo(
        to.x - 0.16 * Math.cos(angle + turn),
        to.y - 0.16 * Math.sin(angle + turn),
      );
    }
    ctx.lineCap = "round";
    ctx.lineWidth = 0.077;
    ctx.strokeStyle = "#040b1c99";
    ctx.stroke();
    ctx.strokeStyle = ink;
    ctx.lineWidth = 0.04;
    ctx.stroke();
  }
  function draw(
    tiles: readonly Tile[],
    vectors: boolean,
    aim?: { from: Point; to: Point },
  ) {
    const density = Math.min(2, devicePixelRatio);
    const w = Math.round(canvas.clientWidth * density),
      h = Math.round(canvas.clientHeight * density);
    if (!w || !h) return;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      faces.clear();
    }
    const scale = w / width;
    ctx.setTransform(scale, 0, 0, -h / height, 0, h);
    ctx.clearRect(0, 0, width, height);
    ctx.lineWidth = 1 / scale;
    ctx.strokeStyle = "#7eb6ff14";
    ctx.beginPath();
    for (let x = 1; x < width; x++) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    for (let y = 1; y < height; y++) {
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();
    ctx.fillStyle = "#8195b654";
    for (let x = 1; x < width; x++)
      for (let y = 1; y < height; y++)
        ctx.fillRect(x - 0.018, y - 0.018, 0.036, 0.036);
    for (const tile of tiles) {
      const { x, y, angle, id } = tile;
      let face = faces.get(id);
      if (!face) {
        face = sprite(tile, scale);
        faces.set(id, face);
      }
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      ctx.scale(1 / scale, -1 / scale);
      ctx.shadowColor = "#0008";
      ctx.shadowBlur = scale * 0.16;
      ctx.shadowOffsetY = scale * 0.08;
      ctx.drawImage(face, -face.width / 2, -face.height / 2);
      ctx.restore();
    }
    if (vectors)
      for (const t of tiles) {
        if (Math.hypot(t.vx, t.vy) > 0.05)
          arrow(t, { x: t.x + t.vx * 0.4, y: t.y + t.vy * 0.4 }, "#fff");
      }
    if (aim) {
      arrow(aim.from, aim.to, "#c1fb69");
      ctx.fillStyle = "white";
      ctx.beginPath();
      ctx.arc(aim.from.x, aim.from.y, 0.09, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return { draw, point, clear: () => faces.clear() };
}
