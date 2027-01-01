import type { PresetId } from "./presets.js";
import type {
  RenderedBody,
  RenderedPin,
  RenderedTrail,
  StageSnapshot,
  TrailPalette,
} from "./simulation.js";

export interface ViewportTransform {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly originX: number;
  readonly originY: number;
}

export function computeViewport(
  width: number,
  height: number,
  drawerOpen: boolean,
  preset: PresetId = "multi-pendulum",
): ViewportTransform {
  const safeW = Math.max(320, width);
  const safeH = Math.max(320, height);
  const portrait = safeW < 768;

  // Reserve space for the open floating Controls drawer on wide screens so
  // every pendulum, bridge abutment, and block tower remains unobstructed.
  const rightInset = !portrait && drawerOpen ? 320 : 14;
  const leftInset = 14;
  const usableW = Math.max(280, safeW - rightInset - leftInset);

  // Frame tighter horizontally on portrait phones for vertically oriented pendulums.
  const worldW =
    portrait && (preset === "multi-pendulum" || preset === "double-pendulum")
      ? 6.6
      : portrait
        ? 9.8
        : 10.6;
  const worldH = 6.75;

  const scale = Math.min(usableW / worldW, (safeH - 28) / worldH);
  const originX = leftInset + usableW * 0.5;
  const usedHeight = worldH * scale;
  const bottomReserve = portrait ? Math.max(66, (safeH - usedHeight) * 0.48 + 38) : Math.max(40, scale * 0.64);
  const originY = safeH - bottomReserve;

  return { width: safeW, height: safeH, scale, originX, originY };
}

export function worldToScreen(
  vp: ViewportTransform,
  wx: number,
  wy: number,
): { x: number; y: number } {
  return {
    x: vp.originX + wx * vp.scale,
    y: vp.originY - wy * vp.scale,
  };
}

export function screenToWorld(
  vp: ViewportTransform,
  clientX: number,
  clientY: number,
  rect: DOMRect,
): { x: number; y: number } {
  const sx = clientX - rect.left;
  const sy = clientY - rect.top;
  return {
    x: (sx - vp.originX) / vp.scale,
    y: (vp.originY - sy) / vp.scale,
  };
}

function velocityColor(
  palette: TrailPalette,
  speed: number,
  alpha: number,
): string {
  const t = Math.max(0, Math.min(1, speed / 11.5));

  if (palette === "cyan") {
    const r = Math.round(52 + t * 145);
    const g = Math.round(205 + t * 48);
    const b = 255;
    return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
  }

  if (palette === "amber") {
    const r = 255;
    const g = Math.round(118 + t * 116);
    const b = Math.round(78 + t * 112);
    return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
  }

  if (palette === "gold") {
    const r = 255;
    const g = Math.round(166 + t * 72);
    const b = Math.round(72 + t * 118);
    return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
  }

  // Velocity-mapped spectrum: electric cyan -> amber gold -> incandescent coral.
  if (t < 0.5) {
    const k = t * 2;
    const r = Math.round(70 + k * 185);
    const g = Math.round(216 - k * 32);
    const b = Math.round(255 - k * 160);
    return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
  }
  const k = (t - 0.5) * 2;
  const r = 255;
  const g = Math.round(184 - k * 66 + k * 90 * k);
  const b = Math.round(95 + k * 125);
  return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawStudioBackdrop(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
): void {
  // Obsidian studio base gradient.
  const bg = ctx.createLinearGradient(0, 0, 0, vp.height);
  bg.addColorStop(0, "#090c13");
  bg.addColorStop(0.68, "#0a0d15");
  bg.addColorStop(1, "#06080d");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, vp.width, vp.height);

  // Overhead tungsten/cool studio spotlight cone centered on the mechanism.
  const spotX = vp.originX;
  const spotY = vp.originY - vp.scale * 5.8;
  const spot = ctx.createRadialGradient(
    spotX,
    spotY,
    vp.scale * 0.3,
    spotX,
    spotY + vp.scale * 2.4,
    vp.scale * 7.2,
  );
  spot.addColorStop(0, "rgba(116, 174, 245, 0.16)");
  spot.addColorStop(0.36, "rgba(74, 114, 176, 0.08)");
  spot.addColorStop(0.75, "rgba(26, 36, 56, 0.025)");
  spot.addColorStop(1, "rgba(9, 11, 16, 0)");
  ctx.fillStyle = spot;
  ctx.fillRect(0, 0, vp.width, vp.height);

  // Subtle architectural drafting grid on the back studio wall.
  ctx.save();
  ctx.strokeStyle = "rgba(120, 150, 198, 0.048)";
  ctx.lineWidth = 1;
  const minX = Math.floor(-vp.originX / vp.scale) - 1;
  const maxX = Math.ceil((vp.width - vp.originX) / vp.scale) + 1;
  for (let gx = minX; gx <= maxX; gx++) {
    const sx = Math.round(vp.originX + gx * vp.scale) + 0.5;
    ctx.beginPath();
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, vp.originY);
    ctx.stroke();
  }
  for (let gy = 1; gy <= 6; gy++) {
    const sy = Math.round(vp.originY - gy * vp.scale) + 0.5;
    if (sy < 0) continue;
    ctx.beginPath();
    ctx.moveTo(0, sy);
    ctx.lineTo(vp.width, sy);
    ctx.stroke();
  }
  ctx.restore();

  // Perspective studio floor plane below y = 0.
  const floorY = vp.originY;
  const floorGrad = ctx.createLinearGradient(0, floorY, 0, vp.height);
  floorGrad.addColorStop(0, "#111723");
  floorGrad.addColorStop(0.28, "#0b0f18");
  floorGrad.addColorStop(1, "#06080d");
  ctx.fillStyle = floorGrad;
  ctx.fillRect(0, floorY, vp.width, vp.height - floorY);

  // Perspective floor depth rays.
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, floorY, vp.width, vp.height - floorY);
  ctx.clip();
  ctx.strokeStyle = "rgba(126, 162, 214, 0.075)";
  ctx.lineWidth = 1;
  const vanishX = vp.originX;
  const vanishY = floorY - vp.scale * 2.4;
  for (let i = -9; i <= 9; i++) {
    const bx = vp.originX + i * vp.scale * 1.15;
    const dx = bx - vanishX;
    const dy = floorY - vanishY;
    ctx.beginPath();
    ctx.moveTo(bx, floorY);
    ctx.lineTo(bx + dx * 2.2, floorY + dy * 2.2);
    ctx.stroke();
  }
  ctx.restore();

  // Specular horizon edge on the studio floor.
  const edgeGrad = ctx.createLinearGradient(
    vp.originX - vp.scale * 5.6,
    floorY,
    vp.originX + vp.scale * 5.6,
    floorY,
  );
  edgeGrad.addColorStop(0, "rgba(103, 216, 255, 0)");
  edgeGrad.addColorStop(0.25, "rgba(148, 184, 232, 0.24)");
  edgeGrad.addColorStop(0.5, "rgba(182, 214, 255, 0.42)");
  edgeGrad.addColorStop(0.75, "rgba(148, 184, 232, 0.24)");
  edgeGrad.addColorStop(1, "rgba(103, 216, 255, 0)");
  ctx.strokeStyle = edgeGrad;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, floorY + 0.5);
  ctx.lineTo(vp.width, floorY + 0.5);
  ctx.stroke();
}

function drawFloorShadows(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  bodies: readonly RenderedBody[],
): void {
  const floorY = vp.originY + 3;
  ctx.save();
  for (const body of bodies) {
    if (!body.dynamic) continue;
    const height = Math.max(0, body.y);
    const fade = Math.max(0, 1 - height / 6.2);
    if (fade <= 0.04) continue;
    const sx = vp.originX + body.x * vp.scale;
    const baseSpan =
      body.shapeKind === "disc"
        ? body.radius
        : Math.max(body.halfWidth, body.halfHeight * 0.65);
    const rx = (baseSpan * (0.95 + height * 0.16)) * vp.scale;
    const ry = Math.max(3, Math.min(10, rx * 0.16));

    const grad = ctx.createRadialGradient(sx, floorY, 1, sx, floorY, rx);
    grad.addColorStop(0, `rgba(0, 0, 0, ${(0.52 * fade).toFixed(3)})`);
    grad.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(sx, floorY, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawTrails(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  trails: readonly RenderedTrail[],
): void {
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // Additive bloom pass for luminous studio ribbons.
  ctx.globalCompositeOperation = "lighter";
  for (const trail of trails) {
    const pts = trail.points;
    if (pts.length < 2) continue;

    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const frac = i / (pts.length - 1);
      const fade = frac * frac;
      const p0 = worldToScreen(vp, a.x, a.y);
      const p1 = worldToScreen(vp, b.x, b.y);
      const speed = (a.speed + b.speed) * 0.5;

      // Soft outer glow stroke.
      ctx.strokeStyle = velocityColor(
        trail.palette,
        speed,
        fade * 0.24 * trail.weight,
      );
      ctx.lineWidth = (2.6 + fade * 10.5) * trail.weight;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();

      // Crisp luminous core ribbon.
      ctx.strokeStyle = velocityColor(
        trail.palette,
        speed,
        fade * 0.88 * trail.weight,
      );
      ctx.lineWidth = (0.9 + fade * 3.1) * trail.weight;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawAnchorHardware(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  body: RenderedBody,
): void {
  const pos = worldToScreen(vp, body.x, body.y);
  const w = body.halfWidth * 2 * vp.scale;
  const h = body.halfHeight * 2 * vp.scale;

  ctx.save();
  ctx.translate(pos.x, pos.y);
  ctx.rotate(-body.angle);

  // Overhead support struts down from top edge for ceiling mounts.
  if (body.role === "anchor" && body.y > 3.2) {
    ctx.strokeStyle = "rgba(92, 114, 148, 0.32)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-w * 0.34, -h * 0.5);
    ctx.lineTo(-w * 0.34, -pos.y);
    ctx.moveTo(w * 0.34, -h * 0.5);
    ctx.lineTo(w * 0.34, -pos.y);
    ctx.stroke();
  }

  const grad = ctx.createLinearGradient(-w * 0.5, -h * 0.5, w * 0.5, h * 0.5);
  grad.addColorStop(0, "#2b3549");
  grad.addColorStop(0.5, "#1b2333");
  grad.addColorStop(1, "#121824");
  ctx.fillStyle = grad;
  drawRoundedRectPath(ctx, -w * 0.5, -h * 0.5, w, h, 6);
  ctx.fill();

  ctx.strokeStyle = "rgba(154, 184, 226, 0.34)";
  ctx.lineWidth = 1.25;
  ctx.stroke();

  // Top bevel specular highlight.
  ctx.strokeStyle = "rgba(220, 236, 255, 0.25)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(-w * 0.44, -h * 0.5 + 1.5);
  ctx.lineTo(w * 0.44, -h * 0.5 + 1.5);
  ctx.stroke();

  // Machined corner bolts.
  const bx = Math.max(4, w * 0.5 - 8);
  const by = Math.max(4, h * 0.5 - 8);
  ctx.fillStyle = "#526583";
  for (const [cx, cy] of [
    [-bx, -by],
    [bx, -by],
    [-bx, by],
    [bx, by],
  ] as const) {
    if (h < 22 && cy > 0) continue;
    ctx.beginPath();
    ctx.arc(cx, cy, 2.3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawMachinedLink(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  body: RenderedBody,
): void {
  const pos = worldToScreen(vp, body.x, body.y);
  const w = body.halfWidth * 2 * vp.scale;
  const h = body.halfHeight * 2 * vp.scale;
  const isBrass = body.finish === "brass";

  ctx.save();
  ctx.translate(pos.x, pos.y);
  ctx.rotate(-body.angle);

  if (body.hovered || body.grabbed) {
    ctx.save();
    ctx.strokeStyle = body.grabbed
      ? "rgba(255, 198, 108, 0.85)"
      : "rgba(103, 216, 255, 0.72)";
    ctx.lineWidth = 3;
    drawRoundedRectPath(ctx, -w * 0.5 - 3, -h * 0.5 - 3, w + 6, h + 6, w * 0.6);
    ctx.stroke();
    ctx.restore();
  }

  const grad = ctx.createLinearGradient(-w * 0.5, 0, w * 0.5, 0);
  if (isBrass) {
    grad.addColorStop(0, "#755122");
    grad.addColorStop(0.28, "#e6b462");
    grad.addColorStop(0.55, "#f7d48c");
    grad.addColorStop(0.84, "#a87633");
    grad.addColorStop(1, "#5c3d17");
  } else {
    grad.addColorStop(0, "#3b485e");
    grad.addColorStop(0.28, "#93a7c4");
    grad.addColorStop(0.54, "#cdd9eb");
    grad.addColorStop(0.82, "#647692");
    grad.addColorStop(1, "#2f394c");
  }

  ctx.fillStyle = grad;
  drawRoundedRectPath(ctx, -w * 0.5, -h * 0.5, w, h, w * 0.5);
  ctx.fill();

  ctx.strokeStyle = isBrass
    ? "rgba(255, 224, 158, 0.48)"
    : "rgba(220, 236, 255, 0.42)";
  ctx.lineWidth = 1;
  ctx.stroke();

  // Machined recessed lightening slot along center of longer pendulum bars.
  if (h > w * 2.5) {
    const slotW = Math.max(2, w * 0.28);
    const slotH = h * 0.48;
    ctx.fillStyle = isBrass
      ? "rgba(42, 26, 9, 0.52)"
      : "rgba(15, 21, 32, 0.56)";
    drawRoundedRectPath(
      ctx,
      -slotW * 0.5,
      -slotH * 0.5,
      slotW,
      slotH,
      slotW * 0.5,
    );
    ctx.fill();
  }
  ctx.restore();
}

function drawChainLink(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  body: RenderedBody,
): void {
  const pos = worldToScreen(vp, body.x, body.y);
  const w = body.halfWidth * 2 * vp.scale;
  const h = body.halfHeight * 2 * vp.scale;

  ctx.save();
  ctx.translate(pos.x, pos.y);
  ctx.rotate(-body.angle);

  if (body.hovered || body.grabbed) {
    ctx.strokeStyle = body.grabbed
      ? "rgba(255, 198, 108, 0.85)"
      : "rgba(103, 216, 255, 0.72)";
    ctx.lineWidth = 2.5;
    drawRoundedRectPath(ctx, -w * 0.5 - 3, -h * 0.5 - 3, w + 6, h + 6, w * 0.55);
    ctx.stroke();
  }

  // Forged steel oval chain shackle.
  const ringGrad = ctx.createLinearGradient(-w * 0.5, -h * 0.5, w * 0.5, h * 0.5);
  ringGrad.addColorStop(0, "#aab9cf");
  ringGrad.addColorStop(0.45, "#5c6d86");
  ringGrad.addColorStop(1, "#2a3345");

  ctx.strokeStyle = ringGrad;
  ctx.lineWidth = Math.max(3, w * 0.34);
  drawRoundedRectPath(
    ctx,
    -w * 0.36,
    -h * 0.44,
    w * 0.72,
    h * 0.88,
    w * 0.36,
  );
  ctx.stroke();

  ctx.strokeStyle = "rgba(226, 238, 255, 0.38)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

function drawBridgePlank(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  body: RenderedBody,
): void {
  const pos = worldToScreen(vp, body.x, body.y);
  const w = body.halfWidth * 2 * vp.scale;
  const h = body.halfHeight * 2 * vp.scale;

  ctx.save();
  ctx.translate(pos.x, pos.y);
  ctx.rotate(-body.angle);

  if (body.hovered || body.grabbed) {
    ctx.strokeStyle = body.grabbed
      ? "rgba(255, 198, 108, 0.85)"
      : "rgba(103, 216, 255, 0.72)";
    ctx.lineWidth = 2.5;
    drawRoundedRectPath(ctx, -w * 0.5 - 3, -h * 0.5 - 3, w + 6, h + 6, 6);
    ctx.stroke();
  }

  const grad = ctx.createLinearGradient(0, -h * 0.5, 0, h * 0.5);
  grad.addColorStop(0, "#46556e");
  grad.addColorStop(0.35, "#283347");
  grad.addColorStop(1, "#141a26");
  ctx.fillStyle = grad;
  drawRoundedRectPath(ctx, -w * 0.5, -h * 0.5, w, h, 4);
  ctx.fill();

  // Warm brass deck inlay strip across the top of each plank.
  ctx.fillStyle = "rgba(244, 188, 98, 0.72)";
  ctx.fillRect(-w * 0.44, -h * 0.5 + 1.5, w * 0.88, 2.2);

  ctx.strokeStyle = "rgba(164, 194, 236, 0.32)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

function drawArchitecturalBlock(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  body: RenderedBody,
): void {
  const pos = worldToScreen(vp, body.x, body.y);
  const w = body.halfWidth * 2 * vp.scale;
  const h = body.halfHeight * 2 * vp.scale;
  const isBrass = body.finish === "brass";

  ctx.save();
  ctx.translate(pos.x, pos.y);
  ctx.rotate(-body.angle);

  if (body.hovered || body.grabbed) {
    ctx.strokeStyle = body.grabbed
      ? "rgba(255, 198, 108, 0.85)"
      : "rgba(103, 216, 255, 0.72)";
    ctx.lineWidth = 2.5;
    drawRoundedRectPath(ctx, -w * 0.5 - 3, -h * 0.5 - 3, w + 6, h + 6, 5);
    ctx.stroke();
  }

  const grad = ctx.createLinearGradient(-w * 0.5, -h * 0.5, w * 0.5, h * 0.5);
  if (isBrass) {
    grad.addColorStop(0, "#b88940");
    grad.addColorStop(0.5, "#6b4c1e");
    grad.addColorStop(1, "#382710");
  } else {
    grad.addColorStop(0, "#3a465c");
    grad.addColorStop(0.5, "#222b3c");
    grad.addColorStop(1, "#141a26");
  }

  ctx.fillStyle = grad;
  drawRoundedRectPath(ctx, -w * 0.5, -h * 0.5, w, h, 4);
  ctx.fill();

  ctx.strokeStyle = isBrass
    ? "rgba(255, 215, 138, 0.45)"
    : "rgba(156, 184, 224, 0.34)";
  ctx.lineWidth = 1.1;
  ctx.stroke();

  // Inner chamfer bevel line.
  ctx.strokeStyle = isBrass
    ? "rgba(255, 232, 184, 0.22)"
    : "rgba(210, 228, 255, 0.14)";
  ctx.lineWidth = 1;
  drawRoundedRectPath(ctx, -w * 0.5 + 3, -h * 0.5 + 3, w - 6, h - 6, 2.5);
  ctx.stroke();
  ctx.restore();
}

function drawMetallicDisc(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  body: RenderedBody,
): void {
  const pos = worldToScreen(vp, body.x, body.y);
  const r = body.radius * vp.scale;

  ctx.save();
  ctx.translate(pos.x, pos.y);

  // Soft radiant aura for glowing dropped spheres & fast bobs.
  const isOrb = body.finish === "orb-cyan" || body.finish === "orb-amber";
  if (isOrb || body.speed > 4.2) {
    const aura = ctx.createRadialGradient(0, 0, r * 0.5, 0, 0, r * 2.25);
    if (body.finish === "orb-cyan") {
      aura.addColorStop(0, "rgba(103, 216, 255, 0.34)");
      aura.addColorStop(1, "rgba(103, 216, 255, 0)");
    } else {
      const intensity = isOrb ? 0.34 : Math.min(0.24, (body.speed - 4.2) * 0.03);
      aura.addColorStop(0, `rgba(255, 184, 88, ${intensity.toFixed(3)})`);
      aura.addColorStop(1, "rgba(255, 184, 88, 0)");
    }
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(0, 0, r * 2.25, 0, Math.PI * 2);
    ctx.fill();
  }

  if (body.hovered || body.grabbed) {
    ctx.strokeStyle = body.grabbed
      ? "rgba(255, 198, 108, 0.9)"
      : "rgba(103, 216, 255, 0.8)";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(0, 0, r + 4.5, 0, Math.PI * 2);
    ctx.stroke();
  }

  // 3D studio-lit sphere gradient.
  const grad = ctx.createRadialGradient(
    -r * 0.34,
    -r * 0.36,
    r * 0.08,
    0,
    0,
    r,
  );
  if (body.finish === "orb-cyan") {
    grad.addColorStop(0, "#eefcff");
    grad.addColorStop(0.28, "#7ce2ff");
    grad.addColorStop(0.68, "#1e7da6");
    grad.addColorStop(1, "#0b2c42");
  } else if (body.finish === "orb-amber") {
    grad.addColorStop(0, "#fff7e0");
    grad.addColorStop(0.28, "#ffc66d");
    grad.addColorStop(0.68, "#b85c1b");
    grad.addColorStop(1, "#3d1b09");
  } else if (body.finish === "steel") {
    grad.addColorStop(0, "#f2f7ff");
    grad.addColorStop(0.3, "#9eb3d1");
    grad.addColorStop(0.72, "#465670");
    grad.addColorStop(1, "#1a2230");
  } else {
    // Machined forged brass / wrecking ball.
    grad.addColorStop(0, "#fff1c7");
    grad.addColorStop(0.26, "#f0bd67");
    grad.addColorStop(0.68, "#946322");
    grad.addColorStop(1, "#2f1e0b");
  }

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();

  // Rotating machined equatorial ring + orientation tick so spin is readable.
  ctx.rotate(-body.angle);
  ctx.strokeStyle = isOrb
    ? "rgba(255, 255, 255, 0.32)"
    : "rgba(255, 240, 200, 0.36)";
  ctx.lineWidth = Math.max(1.2, r * 0.08);
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.68, 0, Math.PI * 2);
  ctx.stroke();

  if (body.role === "wrecking-ball" || body.role === "bob") {
    ctx.strokeStyle = "rgba(18, 22, 32, 0.45)";
    ctx.lineWidth = Math.max(1.5, r * 0.09);
    ctx.beginPath();
    ctx.moveTo(-r * 0.68, 0);
    ctx.lineTo(r * 0.68, 0);
    ctx.stroke();

    // Orientation index pip.
    ctx.fillStyle =
      body.finish === "steel"
        ? "#67d8ff"
        : "rgba(255, 232, 178, 0.9)";
    ctx.beginPath();
    ctx.arc(0, -r * 0.68, Math.max(2, r * 0.12), 0, Math.PI * 2);
    ctx.fill();
  }

  // Crisp outer metallic rim highlight.
  ctx.strokeStyle = isOrb
    ? "rgba(255, 255, 255, 0.45)"
    : "rgba(240, 220, 185, 0.42)";
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawPinJoints(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  pins: readonly RenderedPin[],
): void {
  for (const pin of pins) {
    const pos = worldToScreen(vp, pin.x, pin.y);
    const outerR =
      pin.style === "pivot" ? 7.5 : pin.style === "shackle" ? 5.2 : 5.8;
    const innerR = outerR * 0.48;

    // Subtle rotational velocity glow around fast-spinning joints.
    if (pin.speed > 4.5) {
      const glowAlpha = Math.min(0.45, (pin.speed - 4.5) * 0.045);
      const g = ctx.createRadialGradient(pos.x, pos.y, innerR, pos.x, pos.y, outerR * 2.4);
      g.addColorStop(0, `rgba(103, 216, 255, ${glowAlpha.toFixed(3)})`);
      g.addColorStop(1, "rgba(103, 216, 255, 0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, outerR * 2.4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Outer machined bearing collar.
    ctx.fillStyle = "#121824";
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, outerR, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle =
      pin.style === "pivot"
        ? "rgba(244, 192, 104, 0.85)"
        : "rgba(182, 206, 240, 0.72)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Inner brass/steel axle pin.
    ctx.fillStyle = pin.style === "pivot" ? "#f4c36c" : "#d6e4fa";
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, innerR, 0, Math.PI * 2);
    ctx.fill();

    // Specular glint.
    ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
    ctx.beginPath();
    ctx.arc(pos.x - innerR * 0.35, pos.y - innerR * 0.35, 1.1, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawImpacts(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  snapshot: StageSnapshot,
): void {
  ctx.save();
  ctx.globalCompositeOperation = "lighter";

  for (const ring of snapshot.rings) {
    const pos = worldToScreen(vp, ring.x, ring.y);
    const r = (0.12 + ring.progress * ring.radius) * vp.scale;
    const alpha = (1 - ring.progress) * 0.65;
    ctx.strokeStyle = ring.warm
      ? `rgba(255, 186, 92, ${alpha.toFixed(3)})`
      : `rgba(103, 216, 255, ${alpha.toFixed(3)})`;
    ctx.lineWidth = Math.max(1, 2.6 * (1 - ring.progress));
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.lineCap = "round";
  for (const sp of snapshot.sparks) {
    const pos = worldToScreen(vp, sp.x, sp.y);
    const tailX = pos.x - sp.vx * vp.scale * 0.018;
    const tailY = pos.y + sp.vy * vp.scale * 0.018;
    ctx.strokeStyle = sp.warm
      ? `rgba(255, 204, 118, ${(sp.life * 0.92).toFixed(3)})`
      : `rgba(136, 228, 255, ${(sp.life * 0.92).toFixed(3)})`;
    ctx.lineWidth = 1.4 + sp.life * 1.4;
    ctx.beginPath();
    ctx.moveTo(tailX, tailY);
    ctx.lineTo(pos.x, pos.y);
    ctx.stroke();
  }

  ctx.restore();
}

function drawDragTether(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  snapshot: StageSnapshot,
): void {
  const tether = snapshot.dragTether;
  if (!tether) return;

  const a = worldToScreen(vp, tether.anchorX, tether.anchorY);
  const b = worldToScreen(vp, tether.targetX, tether.targetY);
  const tension = Math.min(1, tether.stretch / 2.6);

  ctx.save();
  const grad = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
  grad.addColorStop(0, "rgba(255, 198, 108, 0.92)");
  grad.addColorStop(1, "rgba(103, 216, 255, 0.92)");

  // Soft outer tether glow.
  ctx.strokeStyle = `rgba(103, 216, 255, ${(0.22 + tension * 0.28).toFixed(3)})`;
  ctx.lineWidth = 6;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();

  // Crisp dashed spring tether.
  ctx.strokeStyle = grad;
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 5]);
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
  ctx.setLineDash([]);

  // Anchor ring on body + pointer target ring.
  ctx.fillStyle = "#ffcb74";
  ctx.beginPath();
  ctx.arc(a.x, a.y, 4.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = "#67d8ff";
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.arc(b.x, b.y, 7.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

export function renderStage(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  snapshot: StageSnapshot,
): void {
  drawStudioBackdrop(ctx, vp);
  drawFloorShadows(ctx, vp, snapshot.bodies);

  if (snapshot.trailsEnabled && snapshot.trails.length > 0) {
    drawTrails(ctx, vp, snapshot.trails);
  }

  // Layer order: fixed anchors/plinths -> structural blocks/planks/links -> bobs/spheres -> pins.
  for (const body of snapshot.bodies) {
    if (body.role === "floor") continue;
    if (body.role === "anchor" || body.role === "plinth") {
      drawAnchorHardware(ctx, vp, body);
    }
  }

  for (const body of snapshot.bodies) {
    if (body.role === "block") drawArchitecturalBlock(ctx, vp, body);
    else if (body.role === "plank") drawBridgePlank(ctx, vp, body);
    else if (body.role === "chain-link") drawChainLink(ctx, vp, body);
    else if (body.role === "link") drawMachinedLink(ctx, vp, body);
  }

  for (const body of snapshot.bodies) {
    if (
      body.role === "bob" ||
      body.role === "wrecking-ball" ||
      body.role === "sphere"
    ) {
      drawMetallicDisc(ctx, vp, body);
    } else if (body.tipBob) {
      // Draw integral machined flywheel / bob mounted cleanly at the arm's tip.
      const sinA = Math.sin(body.angle);
      const cosA = Math.cos(body.angle);
      const bobX = body.x - body.tipBob.localY * sinA;
      const bobY = body.y + body.tipBob.localY * cosA;
      drawMetallicDisc(ctx, vp, {
        ...body,
        role: "bob",
        finish: body.tipBob.finish,
        shapeKind: "disc",
        radius: body.tipBob.radius,
        x: bobX,
        y: bobY,
      });
    }
  }

  drawPinJoints(ctx, vp, snapshot.pins);
  drawImpacts(ctx, vp, snapshot);
  drawDragTether(ctx, vp, snapshot);
}
