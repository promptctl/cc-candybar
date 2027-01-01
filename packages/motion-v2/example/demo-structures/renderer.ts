import {
  HEAVY_DROP_HALF_HEIGHT,
  HEAVY_DROP_HALF_WIDTH,
  PROJECTILE_SPHERE_RADIUS,
  type BlockRole,
} from "./presets.js";
import type { RenderedBody, StageSnapshot } from "./simulation.js";

export type ToolMode = "launch" | "drop" | "grab";

export interface PointerOverlay {
  readonly mode: ToolMode;
  readonly hoverWorld: { readonly x: number; readonly y: number } | undefined;
  readonly hoverBodyKey: symbol | undefined;
  readonly dragging: boolean;
  readonly dragStartWorld: { readonly x: number; readonly y: number } | undefined;
  readonly dragCurrentWorld: { readonly x: number; readonly y: number } | undefined;
  readonly trajectory: ReadonlyArray<{ readonly x: number; readonly y: number }>;
  readonly launchOrigin: { readonly x: number; readonly y: number } | undefined;
  readonly launchSpeed: number;
}

export interface ViewportTransform {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly originX: number;
  readonly originY: number;
}

interface AmbientMote {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly alpha: number;
  readonly drift: number;
  readonly phase: number;
}

const MOTES: readonly AmbientMote[] = Array.from({ length: 32 }, (_, i) => {
  const s1 = Math.sin(i * 12.9898) * 43758.5453;
  const s2 = Math.sin((i + 19) * 78.233) * 19283.4123;
  const f1 = s1 - Math.floor(s1);
  const f2 = s2 - Math.floor(s2);
  return {
    x: -5.8 + f1 * 11.6,
    y: 0.4 + f2 * 5.6,
    radius: 0.7 + (i % 3) * 0.5,
    alpha: 0.06 + (i % 5) * 0.028,
    drift: 0.1 + (i % 4) * 0.05,
    phase: i * 1.41,
  };
});

interface RolePalette {
  readonly top: string;
  readonly bottom: string;
  readonly bevelLight: string;
  readonly bevelDark: string;
  readonly stroke: string;
  readonly innerLine: string;
  readonly accent?: string;
}

const PALETTES: Readonly<Record<BlockRole, RolePalette>> = {
  "stone-light": {
    top: "#d5cab6",
    bottom: "#a99a82",
    bevelLight: "rgba(255, 250, 238, 0.52)",
    bevelDark: "rgba(18, 20, 28, 0.52)",
    stroke: "rgba(18, 21, 30, 0.85)",
    innerLine: "rgba(255, 248, 234, 0.22)",
  },
  "stone-warm": {
    top: "#c49b6c",
    bottom: "#8e6943",
    bevelLight: "rgba(255, 232, 196, 0.46)",
    bevelDark: "rgba(22, 16, 12, 0.56)",
    stroke: "rgba(20, 16, 14, 0.88)",
    innerLine: "rgba(255, 224, 178, 0.2)",
  },
  "stone-slate": {
    top: "#59687e",
    bottom: "#354052",
    bevelLight: "rgba(196, 220, 255, 0.32)",
    bevelDark: "rgba(8, 11, 18, 0.62)",
    stroke: "rgba(11, 15, 24, 0.9)",
    innerLine: "rgba(180, 208, 245, 0.16)",
  },
  capstone: {
    top: "#f3b963",
    bottom: "#bd7826",
    bevelLight: "rgba(255, 246, 212, 0.72)",
    bevelDark: "rgba(44, 24, 6, 0.56)",
    stroke: "rgba(38, 22, 8, 0.9)",
    innerLine: "rgba(255, 238, 190, 0.42)",
    accent: "rgba(255, 198, 96, 0.28)",
  },
  "voussoir-light": {
    top: "#dcd1bd",
    bottom: "#b0a087",
    bevelLight: "rgba(255, 250, 238, 0.55)",
    bevelDark: "rgba(18, 20, 28, 0.52)",
    stroke: "rgba(16, 19, 28, 0.88)",
    innerLine: "rgba(255, 248, 234, 0.24)",
  },
  "voussoir-warm": {
    top: "#c79e70",
    bottom: "#926c46",
    bevelLight: "rgba(255, 234, 200, 0.46)",
    bevelDark: "rgba(24, 17, 12, 0.55)",
    stroke: "rgba(20, 16, 14, 0.88)",
    innerLine: "rgba(255, 226, 182, 0.2)",
  },
  keystone: {
    top: "#f6be67",
    bottom: "#c27c24",
    bevelLight: "rgba(255, 248, 220, 0.78)",
    bevelDark: "rgba(48, 26, 6, 0.58)",
    stroke: "rgba(40, 22, 8, 0.92)",
    innerLine: "rgba(255, 242, 196, 0.48)",
    accent: "rgba(255, 186, 82, 0.34)",
  },
  "card-ivory": {
    top: "#f3ece0",
    bottom: "#d7ccb8",
    bevelLight: "rgba(255, 255, 255, 0.7)",
    bevelDark: "rgba(22, 24, 34, 0.45)",
    stroke: "rgba(16, 20, 30, 0.92)",
    innerLine: "rgba(196, 148, 72, 0.55)",
  },
  "card-crimson": {
    top: "#b6484e",
    bottom: "#7b262d",
    bevelLight: "rgba(255, 198, 196, 0.42)",
    bevelDark: "rgba(24, 8, 12, 0.6)",
    stroke: "rgba(18, 10, 14, 0.92)",
    innerLine: "rgba(245, 202, 128, 0.48)",
  },
  column: {
    top: "#637288",
    bottom: "#3c475a",
    bevelLight: "rgba(202, 224, 255, 0.36)",
    bevelDark: "rgba(10, 13, 20, 0.62)",
    stroke: "rgba(11, 15, 24, 0.9)",
    innerLine: "rgba(200, 222, 255, 0.16)",
  },
  lintel: {
    top: "#d9ceba",
    bottom: "#aba08b",
    bevelLight: "rgba(255, 250, 238, 0.52)",
    bevelDark: "rgba(20, 22, 30, 0.52)",
    stroke: "rgba(16, 19, 28, 0.88)",
    innerLine: "rgba(255, 248, 234, 0.24)",
  },
  "projectile-sphere": {
    top: "#f5cd82",
    bottom: "#7c5220",
    bevelLight: "rgba(255, 250, 230, 0.85)",
    bevelDark: "rgba(26, 16, 8, 0.72)",
    stroke: "rgba(28, 18, 8, 0.92)",
    innerLine: "rgba(255, 224, 152, 0.45)",
  },
  "projectile-weight": {
    top: "#4e5c72",
    bottom: "#252e3e",
    bevelLight: "rgba(255, 206, 126, 0.52)",
    bevelDark: "rgba(6, 9, 14, 0.72)",
    stroke: "rgba(10, 14, 22, 0.94)",
    innerLine: "rgba(245, 188, 92, 0.48)",
  },
};

export function computeViewport(width: number, height: number): ViewportTransform {
  const isCompact = width < 768;
  const worldHeight = isCompact ? 6.5 : 6.45;
  const worldWidth = isCompact ? 7.6 : 11.4;
  const scale = Math.min(width / worldWidth, height / worldHeight);
  // Shift focal center slightly left on wide viewports so structures sit cleanly
  // in the open studio space beside the floating Controls drawer.
  const originX = isCompact ? width * 0.5 : width * 0.435;
  const floorPadding = Math.max(height * 0.135, scale * 0.72);
  const originY = height - floorPadding;
  return { width, height, scale, originX, originY };
}

export function screenToWorld(
  vp: ViewportTransform,
  clientX: number,
  clientY: number,
  rect: DOMRect,
): { readonly x: number; readonly y: number } {
  const sx = clientX - rect.left;
  const sy = clientY - rect.top;
  return {
    x: (sx - vp.originX) / vp.scale,
    y: (vp.originY - sy) / vp.scale,
  };
}

function worldToScreen(
  vp: ViewportTransform,
  wx: number,
  wy: number,
  shake: { readonly x: number; readonly y: number },
): { readonly x: number; readonly y: number } {
  return {
    x: vp.originX + (wx + shake.x) * vp.scale,
    y: vp.originY - (wy + shake.y) * vp.scale,
  };
}

function drawStudioFloor(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  floorY: number,
  snapshot: StageSnapshot,
  toScreen: (wx: number, wy: number) => { readonly x: number; readonly y: number },
): void {
  const { width, height, scale } = vp;

  // Deep reflective obsidian studio floor gradient
  const floorGrad = ctx.createLinearGradient(0, floorY, 0, height);
  floorGrad.addColorStop(0, "#0e131e");
  floorGrad.addColorStop(0.28, "#0a0e16");
  floorGrad.addColorStop(1, "#05070c");
  ctx.fillStyle = floorGrad;
  ctx.fillRect(0, floorY, width, height - floorY);

  // Warm overhead spotlight pool on the studio floor
  const floorCenter = toScreen(0, 0);
  const poolGrad = ctx.createRadialGradient(
    floorCenter.x,
    floorY + scale * 0.08,
    scale * 0.1,
    floorCenter.x,
    floorY + scale * 0.18,
    scale * 4.4,
  );
  poolGrad.addColorStop(0, "rgba(255, 198, 118, 0.12)");
  poolGrad.addColorStop(0.5, "rgba(103, 184, 240, 0.05)");
  poolGrad.addColorStop(1, "rgba(9, 11, 16, 0)");
  ctx.fillStyle = poolGrad;
  ctx.fillRect(0, floorY, width, height - floorY);

  // Subtle receding architectural drafting grid
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, floorY, width, height - floorY);
  ctx.clip();

  const horizonX = floorCenter.x;
  ctx.strokeStyle = "rgba(148, 178, 224, 0.07)";
  ctx.lineWidth = 1;
  for (let gx = -9; gx <= 9; gx++) {
    const pTop = toScreen(gx, 0);
    const spread = (pTop.x - horizonX) * 1.85;
    ctx.beginPath();
    ctx.moveTo(pTop.x, floorY);
    ctx.lineTo(horizonX + spread, height + 24);
    ctx.stroke();
  }
  const rows = [0.16, 0.38, 0.68, 1.05];
  for (const r of rows) {
    const yLine = floorY + (height - floorY) * r;
    ctx.strokeStyle = `rgba(148, 178, 224, ${(0.065 * (1 - r * 0.55)).toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(0, yLine);
    ctx.lineTo(width, yLine);
    ctx.stroke();
  }
  ctx.restore();

  // Crisp studio plinth horizon rule
  const ruleGrad = ctx.createLinearGradient(0, floorY, width, floorY);
  ruleGrad.addColorStop(0, "rgba(148, 178, 224, 0.04)");
  ruleGrad.addColorStop(0.25, "rgba(255, 206, 136, 0.24)");
  ruleGrad.addColorStop(0.5, "rgba(255, 222, 168, 0.42)");
  ruleGrad.addColorStop(0.75, "rgba(128, 198, 245, 0.22)");
  ruleGrad.addColorStop(1, "rgba(148, 178, 224, 0.04)");
  ctx.strokeStyle = ruleGrad;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(0, floorY + 0.5);
  ctx.lineTo(width, floorY + 0.5);
  ctx.stroke();

  // Grounded per-body contact shadows projected smoothly onto y = 0
  for (const body of snapshot.bodies) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    for (const v of body.worldVertices) {
      if (v.x < minX) minX = v.x;
      if (v.x > maxX) maxX = v.x;
      if (v.y < minY) minY = v.y;
    }
    if (!Number.isFinite(minX) || minY > 5.5) continue;
    const heightAboveFloor = Math.max(0, minY);
    const centerX = (minX + maxX) * 0.5;
    const halfSpan = Math.max(0.12, (maxX - minX) * 0.5) * (1 + heightAboveFloor * 0.22);
    const proximity = Math.exp(-heightAboveFloor * 0.85);
    const alpha = Math.min(0.62, 0.14 + proximity * 0.46);
    const p = toScreen(centerX, 0);
    const rx = halfSpan * scale * 1.12;
    const ry = Math.max(2.5, scale * (0.06 + heightAboveFloor * 0.025));

    ctx.save();
    ctx.translate(p.x, floorY + 2);
    ctx.scale(1, ry / Math.max(1, rx));
    const shadowGrad = ctx.createRadialGradient(0, 0, rx * 0.1, 0, 0, rx);
    shadowGrad.addColorStop(0, `rgba(2, 4, 8, ${alpha.toFixed(3)})`);
    shadowGrad.addColorStop(0.7, `rgba(2, 4, 8, ${(alpha * 0.45).toFixed(3)})`);
    shadowGrad.addColorStop(1, "rgba(2, 4, 8, 0)");
    ctx.fillStyle = shadowGrad;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

function drawProjectileTrail(
  ctx: CanvasRenderingContext2D,
  body: RenderedBody,
  toScreen: (wx: number, wy: number) => { readonly x: number; readonly y: number },
  scale: number,
): void {
  if (body.trail.length < 2) return;
  ctx.save();
  ctx.lineCap = "round";
  for (let i = 1; i < body.trail.length; i++) {
    const a = body.trail[i - 1]!;
    const b = body.trail[i]!;
    const t = i / body.trail.length;
    const sa = toScreen(a.x, a.y);
    const sb = toScreen(b.x, b.y);
    const alpha = t * t * (body.role === "projectile-sphere" ? 0.42 : 0.24);
    ctx.strokeStyle =
      body.role === "projectile-sphere"
        ? `rgba(255, 186, 86, ${alpha.toFixed(3)})`
        : `rgba(103, 216, 255, ${alpha.toFixed(3)})`;
    ctx.lineWidth = Math.max(1.5, scale * (body.role === "projectile-sphere" ? 0.24 : 0.16) * t);
    ctx.beginPath();
    ctx.moveTo(sa.x, sa.y);
    ctx.lineTo(sb.x, sb.y);
    ctx.stroke();
  }
  ctx.restore();
}

function drawProjectileSphere(
  ctx: CanvasRenderingContext2D,
  body: RenderedBody,
  toScreen: (wx: number, wy: number) => { readonly x: number; readonly y: number },
  scale: number,
  isSelected: boolean,
): void {
  const center = toScreen(body.pose.x, body.pose.y);
  const r = (body.radius ?? PROJECTILE_SPHERE_RADIUS) * scale;

  ctx.save();
  ctx.translate(center.x, center.y);

  // Subtle warm studio glow around heavy brass sphere
  const halo = ctx.createRadialGradient(0, 0, r * 0.5, 0, 0, r * 1.9);
  halo.addColorStop(0, "rgba(255, 184, 84, 0.22)");
  halo.addColorStop(1, "rgba(255, 184, 84, 0)");
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, 0, r * 1.9, 0, Math.PI * 2);
  ctx.fill();

  // Metallic burnished brass sphere body
  const sphereGrad = ctx.createRadialGradient(
    -r * 0.34,
    -r * 0.36,
    r * 0.08,
    0,
    0,
    r * 1.04,
  );
  sphereGrad.addColorStop(0, "#fff4d2");
  sphereGrad.addColorStop(0.28, "#f0bd62");
  sphereGrad.addColorStop(0.68, "#9b6424");
  sphereGrad.addColorStop(1, "#3b230d");

  ctx.fillStyle = sphereGrad;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();

  // Machined spinning equatorial groove & rivets so rotation reads clearly
  ctx.save();
  ctx.rotate(-body.pose.angle);
  ctx.strokeStyle = "rgba(42, 24, 8, 0.55)";
  ctx.lineWidth = Math.max(1.2, r * 0.09);
  ctx.beginPath();
  ctx.moveTo(-r * 0.88, 0);
  ctx.lineTo(r * 0.88, 0);
  ctx.stroke();

  ctx.strokeStyle = "rgba(255, 232, 178, 0.42)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(-r * 0.84, -r * 0.07);
  ctx.lineTo(r * 0.84, -r * 0.07);
  ctx.stroke();

  for (const offset of [-0.52, 0, 0.52]) {
    ctx.fillStyle = "rgba(255, 240, 198, 0.65)";
    ctx.beginPath();
    ctx.arc(offset * r, 0, Math.max(1.3, r * 0.085), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Crisp metallic rim light + impact flash
  ctx.strokeStyle = isSelected
    ? "#67d8ff"
    : body.flash > 0
      ? `rgba(255, 245, 214, ${(0.55 + body.flash * 0.45).toFixed(3)})`
      : "rgba(255, 212, 138, 0.52)";
  ctx.lineWidth = isSelected ? 2.2 : 1.3;
  ctx.beginPath();
  ctx.arc(0, 0, r - 0.5, 0, Math.PI * 2);
  ctx.stroke();

  ctx.restore();
}

function drawArchitecturalBlock(
  ctx: CanvasRenderingContext2D,
  body: RenderedBody,
  toScreen: (wx: number, wy: number) => { readonly x: number; readonly y: number },
  scale: number,
  isSelected: boolean,
): void {
  const palette = PALETTES[body.role];
  const verts = body.worldVertices.map((v) => toScreen(v.x, v.y));
  if (verts.length < 3) return;

  let minY = Infinity;
  let maxY = -Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  let cx = 0;
  let cy = 0;
  for (const p of verts) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    cx += p.x;
    cy += p.y;
  }
  cx /= verts.length;
  cy /= verts.length;

  ctx.save();

  // Optional warm halo behind keystone / capstone focal blocks
  if (palette.accent) {
    const r = Math.max(maxX - minX, maxY - minY) * 0.95;
    const glow = ctx.createRadialGradient(cx, cy, r * 0.15, cx, cy, r);
    glow.addColorStop(0, palette.accent);
    glow.addColorStop(1, "rgba(255, 180, 84, 0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Main polygon path
  ctx.beginPath();
  ctx.moveTo(verts[0]!.x, verts[0]!.y);
  for (let i = 1; i < verts.length; i++) {
    ctx.lineTo(verts[i]!.x, verts[i]!.y);
  }
  ctx.closePath();

  // Directional top-left studio key-light gradient across face
  const grad = ctx.createLinearGradient(minX, minY, maxX, maxY);
  grad.addColorStop(0, palette.top);
  grad.addColorStop(1, palette.bottom);
  ctx.fillStyle = grad;
  ctx.fill();

  // Clip inside face for beveled architectural chamfer & surface accents
  ctx.save();
  ctx.clip();

  // Per-edge directional bevel shading based on world normal facing key light (-0.65, -0.76) in screen space
  const lightX = -0.62;
  const lightY = -0.78;
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i]!;
    const b = verts[(i + 1) % verts.length]!;
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const len = Math.hypot(ex, ey);
    if (len < 1) continue;
    // Outward normal for screen-space polygon (since y flips, check sign via centroid)
    let nx = -ey / len;
    let ny = ex / len;
    const midX = (a.x + b.x) * 0.5;
    const midY = (a.y + b.y) * 0.5;
    if (nx * (midX - cx) + ny * (midY - cy) < 0) {
      nx = -nx;
      ny = -ny;
    }
    const facing = nx * lightX + ny * lightY;
    ctx.strokeStyle = facing > 0.08 ? palette.bevelLight : palette.bevelDark;
    ctx.lineWidth = Math.max(2.2, Math.min(4.2, scale * 0.055));
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  // Subtle recessed architectural face detail
  if (body.role === "card-ivory" || body.role === "card-crimson") {
    // Playing card crisp filigree centerline + diamond pip
    const center = toScreen(body.pose.x, body.pose.y);
    ctx.save();
    ctx.translate(center.x, center.y);
    ctx.rotate(-body.pose.angle);
    const hw = (body.boxExtents?.halfWidth ?? 0.03) * scale;
    const hh = (body.boxExtents?.halfHeight ?? 0.58) * scale;
    ctx.strokeStyle = palette.innerLine;
    ctx.lineWidth = 1;
    if (hh > hw) {
      ctx.beginPath();
      ctx.moveTo(0, -hh * 0.68);
      ctx.lineTo(0, hh * 0.68);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(-hw * 0.72, 0);
      ctx.lineTo(hw * 0.72, 0);
      ctx.stroke();
    }
    ctx.restore();
  } else if (body.role === "projectile-weight") {
    // Forged iron weight brass corner band & center emblem
    const center = toScreen(body.pose.x, body.pose.y);
    ctx.save();
    ctx.translate(center.x, center.y);
    ctx.rotate(-body.pose.angle);
    const hw = HEAVY_DROP_HALF_WIDTH * scale;
    const hh = HEAVY_DROP_HALF_HEIGHT * scale;
    ctx.strokeStyle = "rgba(245, 188, 92, 0.58)";
    ctx.lineWidth = 1.6;
    ctx.strokeRect(-hw * 0.78, -hh * 0.72, hw * 1.56, hh * 1.44);
    for (const sx of [-0.62, 0.62]) {
      for (const sy of [-0.52, 0.52]) {
        ctx.fillStyle = "rgba(255, 224, 152, 0.7)";
        ctx.beginPath();
        ctx.arc(sx * hw, sy * hh, Math.max(1.6, scale * 0.032), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  } else if (body.role === "column") {
    // Subtle architectural fluting lines along column height
    const center = toScreen(body.pose.x, body.pose.y);
    ctx.save();
    ctx.translate(center.x, center.y);
    ctx.rotate(-body.pose.angle);
    const hw = (body.boxExtents?.halfWidth ?? 0.12) * scale;
    const hh = (body.boxExtents?.halfHeight ?? 0.29) * scale;
    ctx.strokeStyle = "rgba(12, 16, 26, 0.32)";
    ctx.lineWidth = 1;
    for (const frac of [-0.35, 0.35]) {
      ctx.beginPath();
      ctx.moveTo(hw * frac, -hh * 0.76);
      ctx.lineTo(hw * frac, hh * 0.76);
      ctx.stroke();
    }
    ctx.restore();
  } else {
    // Inset beveled stone face line for dressed ashlar / voussoir / keystone blocks
    ctx.beginPath();
    for (let i = 0; i < verts.length; i++) {
      const p = verts[i]!;
      const ix = cx + (p.x - cx) * 0.82;
      const iy = cy + (p.y - cy) * 0.82;
      if (i === 0) ctx.moveTo(ix, iy);
      else ctx.lineTo(ix, iy);
    }
    ctx.closePath();
    ctx.strokeStyle = palette.innerLine;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Impact contact warm flash sheen
  if (body.flash > 0.02) {
    ctx.fillStyle = `rgba(255, 214, 132, ${(body.flash * 0.26).toFixed(3)})`;
    ctx.fillRect(minX, minY, maxX - minX, maxY - minY);
  }

  ctx.restore(); // end clip

  // Outer crisp edge stroke
  ctx.beginPath();
  ctx.moveTo(verts[0]!.x, verts[0]!.y);
  for (let i = 1; i < verts.length; i++) {
    ctx.lineTo(verts[i]!.x, verts[i]!.y);
  }
  ctx.closePath();
  ctx.strokeStyle = isSelected
    ? "#67d8ff"
    : body.flash > 0.1
      ? `rgba(255, 216, 134, ${(0.55 + body.flash * 0.4).toFixed(3)})`
      : palette.stroke;
  ctx.lineWidth = isSelected ? 2.2 : 1.1;
  ctx.stroke();

  ctx.restore();
}

function drawSparksAndShockwaves(
  ctx: CanvasRenderingContext2D,
  snapshot: StageSnapshot,
  toScreen: (wx: number, wy: number) => { readonly x: number; readonly y: number },
  scale: number,
): void {
  // Shockwaves
  for (const sw of snapshot.shockwaves) {
    const p = toScreen(sw.x, sw.y);
    const radius = sw.radius * (0.2 + sw.progress * 0.95) * scale;
    const alpha = (1 - sw.progress) * (1 - sw.progress) * 0.55 * sw.intensity;
    ctx.save();
    ctx.strokeStyle = `rgba(255, 206, 124, ${alpha.toFixed(3)})`;
    ctx.lineWidth = Math.max(1, (1 - sw.progress) * 2.8);
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Incandescent ballistic collision sparks
  if (snapshot.sparks.length === 0) return;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.lineCap = "round";

  for (const spark of snapshot.sparks) {
    if (spark.life <= 0.02) continue;
    const head = toScreen(spark.x, spark.y);
    const alpha = Math.min(1, spark.life * 1.25);

    if (spark.trail.length >= 2) {
      const tailPt = spark.trail[0]!;
      const tail = toScreen(tailPt.x, tailPt.y);
      const grad = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
      grad.addColorStop(0, "rgba(255, 118, 36, 0)");
      grad.addColorStop(0.65, `rgba(255, 174, 72, ${(alpha * 0.72).toFixed(3)})`);
      grad.addColorStop(1, `rgba(255, 246, 212, ${alpha.toFixed(3)})`);
      ctx.strokeStyle = grad;
      ctx.lineWidth = spark.size * (0.55 + spark.life * 0.55);
      ctx.beginPath();
      ctx.moveTo(tail.x, tail.y);
      ctx.lineTo(head.x, head.y);
      ctx.stroke();
    }

    ctx.fillStyle = `rgba(255, 250, 224, ${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(head.x, head.y, Math.max(1, spark.size * 0.65), 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

function drawPointerOverlay(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  snapshot: StageSnapshot,
  overlay: PointerOverlay,
  toScreen: (wx: number, wy: number) => { readonly x: number; readonly y: number },
): void {
  const { scale } = vp;

  // Active grab spring tether
  if (snapshot.grab) {
    const a = toScreen(snapshot.grab.anchorWorld.x, snapshot.grab.anchorWorld.y);
    const b = toScreen(snapshot.grab.targetWorld.x, snapshot.grab.targetWorld.y);
    ctx.save();
    ctx.strokeStyle = "rgba(103, 216, 255, 0.82)";
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = "#67d8ff";
    ctx.beginPath();
    ctx.arc(a.x, a.y, 4.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = "#e6f9ff";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(b.x, b.y, 7, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (overlay.mode === "launch") {
    if (overlay.dragging && overlay.dragStartWorld && overlay.dragCurrentWorld) {
      const start = toScreen(overlay.dragStartWorld.x, overlay.dragStartWorld.y);
      const curr = toScreen(overlay.dragCurrentWorld.x, overlay.dragCurrentWorld.y);

      ctx.save();
      // Pullback elastic vector
      const bandGrad = ctx.createLinearGradient(start.x, start.y, curr.x, curr.y);
      bandGrad.addColorStop(0, "rgba(255, 198, 102, 0.92)");
      bandGrad.addColorStop(1, "rgba(103, 216, 255, 0.55)");
      ctx.strokeStyle = bandGrad;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(curr.x, curr.y);
      ctx.stroke();

      // Pull handle
      ctx.fillStyle = "rgba(103, 216, 255, 0.28)";
      ctx.strokeStyle = "rgba(103, 216, 255, 0.85)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(curr.x, curr.y, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Luminous dotted parabolic trajectory arc
      if (overlay.trajectory.length >= 2) {
        for (let i = 1; i < overlay.trajectory.length; i++) {
          const pt = overlay.trajectory[i]!;
          const sp = toScreen(pt.x, pt.y);
          const frac = 1 - i / overlay.trajectory.length;
          ctx.fillStyle = `rgba(255, 204, 112, ${(0.18 + frac * 0.78).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, Math.max(1.8, 4.2 * frac + 1.2), 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Ghost sphere sitting at slingshot origin
      const r = PROJECTILE_SPHERE_RADIUS * scale;
      ctx.fillStyle = "rgba(245, 190, 96, 0.28)";
      ctx.strokeStyle = "rgba(255, 224, 152, 0.88)";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(start.x, start.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Speed readout pill near slingshot origin
      if (overlay.launchSpeed > 0.6) {
        const label = `${overlay.launchSpeed.toFixed(1)} m/s`;
        ctx.font = '600 11.5px "JetBrains Mono", Menlo, monospace';
        const metrics = ctx.measureText(label);
        const pw = metrics.width + 14;
        const ph = 22;
        const bx = start.x - pw * 0.5;
        const by = start.y - r - ph - 10;
        ctx.fillStyle = "rgba(11, 15, 24, 0.84)";
        ctx.strokeStyle = "rgba(255, 194, 102, 0.45)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(bx, by, pw, ph, 6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "#ffdfb0";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, start.x, by + ph * 0.5 + 0.5);
      }

      ctx.restore();
      return;
    }

    // Subtle hover quick-launch reticle + faint trajectory preview
    if (overlay.hoverWorld && overlay.launchOrigin && overlay.trajectory.length >= 2) {
      const origin = toScreen(overlay.launchOrigin.x, overlay.launchOrigin.y);
      const target = toScreen(overlay.hoverWorld.x, overlay.hoverWorld.y);

      ctx.save();
      ctx.strokeStyle = "rgba(255, 198, 108, 0.24)";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 6]);
      ctx.beginPath();
      const first = toScreen(overlay.trajectory[0]!.x, overlay.trajectory[0]!.y);
      ctx.moveTo(first.x, first.y);
      for (let i = 1; i < overlay.trajectory.length; i++) {
        const sp = toScreen(overlay.trajectory[i]!.x, overlay.trajectory[i]!.y);
        ctx.lineTo(sp.x, sp.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Flank cannon origin marker
      ctx.fillStyle = "rgba(255, 190, 92, 0.22)";
      ctx.strokeStyle = "rgba(255, 206, 128, 0.55)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(origin.x, origin.y, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Clean crosshair at hover point
      ctx.strokeStyle = "rgba(255, 214, 140, 0.6)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(target.x, target.y, 10, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(target.x - 14, target.y);
      ctx.lineTo(target.x - 6, target.y);
      ctx.moveTo(target.x + 6, target.y);
      ctx.lineTo(target.x + 14, target.y);
      ctx.moveTo(target.x, target.y - 14);
      ctx.lineTo(target.x, target.y - 6);
      ctx.moveTo(target.x, target.y + 6);
      ctx.lineTo(target.x, target.y + 14);
      ctx.stroke();
      ctx.restore();
    }
    return;
  }

  if (overlay.mode === "drop" && overlay.hoverWorld) {
    const xSafe = Math.max(-5.8, Math.min(5.8, overlay.hoverWorld.x));
    const ySafe = Math.max(HEAVY_DROP_HALF_HEIGHT + 0.2, Math.min(6.4, overlay.hoverWorld.y));
    const center = toScreen(xSafe, ySafe);
    const floorPt = toScreen(xSafe, 0);
    const w = HEAVY_DROP_HALF_WIDTH * 2 * scale;
    const h = HEAVY_DROP_HALF_HEIGHT * 2 * scale;

    ctx.save();
    // Vertical plumb drop guide
    ctx.strokeStyle = "rgba(103, 216, 255, 0.28)";
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 5]);
    ctx.beginPath();
    ctx.moveTo(center.x, center.y + h * 0.5);
    ctx.lineTo(floorPt.x, floorPt.y);
    ctx.stroke();
    ctx.setLineDash([]);

    // Ghost forged iron demolition weight
    ctx.fillStyle = "rgba(78, 92, 114, 0.26)";
    ctx.strokeStyle = "rgba(103, 216, 255, 0.78)";
    ctx.lineWidth = 1.5;
    ctx.fillRect(center.x - w * 0.5, center.y - h * 0.5, w, h);
    ctx.strokeRect(center.x - w * 0.5, center.y - h * 0.5, w, h);
    ctx.restore();
  }
}

export function renderStage(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  snapshot: StageSnapshot,
  overlay: PointerOverlay,
  wallClockSec: number,
): void {
  const { width, height, scale } = vp;
  const shake = snapshot.shake;
  const toScreen = (wx: number, wy: number) => worldToScreen(vp, wx, wy, shake);

  ctx.save();

  // 1. Deep obsidian architectural studio backdrop
  const bg = ctx.createLinearGradient(0, 0, 0, height);
  bg.addColorStop(0, "#07090e");
  bg.addColorStop(0.65, "#0c111b");
  bg.addColorStop(1, "#06080d");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // 2. Overhead warm architectural gallery spotlight + soft backdrop halo
  const beamTop = toScreen(0, 6.8);
  const beamMid = toScreen(0, 2.5);
  const spotGrad = ctx.createRadialGradient(
    beamTop.x,
    beamTop.y,
    scale * 0.3,
    beamMid.x,
    beamMid.y,
    scale * 5.8,
  );
  spotGrad.addColorStop(0, "rgba(255, 198, 122, 0.16)");
  spotGrad.addColorStop(0.45, "rgba(26, 38, 60, 0.24)");
  spotGrad.addColorStop(0.82, "rgba(12, 18, 30, 0.08)");
  spotGrad.addColorStop(1, "rgba(9, 11, 16, 0)");
  ctx.fillStyle = spotGrad;
  ctx.fillRect(0, 0, width, height);

  // 3. Subtle studio dust motes
  for (const mote of MOTES) {
    const mx = mote.x + Math.sin(wallClockSec * mote.drift + mote.phase) * 0.14;
    const my = mote.y + Math.cos(wallClockSec * mote.drift * 0.7 + mote.phase) * 0.08;
    const p = toScreen(mx, my);
    ctx.fillStyle = `rgba(224, 232, 248, ${mote.alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, mote.radius, 0, Math.PI * 2);
    ctx.fill();
  }

  // 4. Perspective studio floor + receding grid + grounded shadows
  const floorScreenY = toScreen(0, 0).y;
  drawStudioFloor(ctx, vp, floorScreenY, snapshot, toScreen);

  // 5. Projectile motion trails behind bodies
  for (const body of snapshot.bodies) {
    if (body.isProjectile) {
      drawProjectileTrail(ctx, body, toScreen, scale);
    }
  }

  // 6. Architectural blocks & projectiles
  const activeKey = snapshot.grab?.bodyKey ?? (overlay.mode === "grab" ? overlay.hoverBodyKey : undefined);
  for (const body of snapshot.bodies) {
    const isSelected = activeKey !== undefined && body.key === activeKey;
    if (body.role === "projectile-sphere") {
      drawProjectileSphere(ctx, body, toScreen, scale, isSelected);
    } else {
      drawArchitecturalBlock(ctx, body, toScreen, scale, isSelected);
    }
  }

  // 7. Impact shockwaves & ballistic sparks
  drawSparksAndShockwaves(ctx, snapshot, toScreen, scale);

  // 8. Interactive aiming / slingshot / drop / grab overlay
  drawPointerOverlay(ctx, vp, snapshot, overlay, toScreen);

  ctx.restore();
}
