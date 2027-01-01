import type { MaterialLook } from "./materials.js";
import type {
  RenderedShard,
  SlicePreviewSegment,
  StageSnapshot,
} from "./simulation.js";

export type ToolMode = "strike" | "slice";

export interface PointerOverlay {
  readonly mode: ToolMode;
  readonly hoverWorld: { x: number; y: number } | undefined;
  readonly hoverHitsPlate: boolean;
  readonly dragStartWorld: { x: number; y: number } | undefined;
  readonly dragCurrentWorld: { x: number; y: number } | undefined;
  readonly sliceSegments: readonly SlicePreviewSegment[];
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

const MOTES: readonly AmbientMote[] = Array.from({ length: 34 }, (_, i) => {
  const s1 = Math.sin(i * 12.9898) * 43758.5453;
  const s2 = Math.sin((i + 17) * 78.233) * 19283.4123;
  const f1 = s1 - Math.floor(s1);
  const f2 = s2 - Math.floor(s2);
  return {
    x: -4.6 + f1 * 9.2,
    y: 0.4 + f2 * 5.6,
    radius: 0.7 + (i % 3) * 0.55,
    alpha: 0.08 + (i % 5) * 0.035,
    drift: 0.12 + (i % 4) * 0.06,
    phase: i * 1.37,
  };
});

export function computeViewport(width: number, height: number): ViewportTransform {
  // Keep the full 4m plate, dual suspension cables (y=6.2), and floor (y=0)
  // framed cleanly across both wide desktop and compact phone viewports.
  const worldHeight = 7.45;
  const worldWidth = width < 560 ? 6.35 : 9.4;
  const scale = Math.min(width / worldWidth, height / worldHeight);
  const originX = width * 0.5;
  const floorPadding = Math.max(height * 0.145, scale * 0.9);
  const originY = height - floorPadding;
  return { width, height, scale, originX, originY };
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

function worldToScreen(
  vp: ViewportTransform,
  wx: number,
  wy: number,
  shake: { x: number; y: number },
): { x: number; y: number } {
  return {
    x: vp.originX + (wx + shake.x) * vp.scale,
    y: vp.originY - (wy + shake.y) * vp.scale,
  };
}

export function renderStage(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  snapshot: StageSnapshot,
  material: MaterialLook,
  overlay: PointerOverlay,
  wallClockSec: number,
): void {
  const { width, height, scale } = vp;
  const shake = snapshot.shake;
  const toScreen = (wx: number, wy: number) =>
    worldToScreen(vp, wx, wy, shake);

  ctx.save();

  // 1. Deep obsidian architectural studio backdrop.
  const bg = ctx.createLinearGradient(0, 0, 0, height);
  bg.addColorStop(0, "#07090e");
  bg.addColorStop(0.62, "#0b0f18");
  bg.addColorStop(1, "#06080d");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // 2. Soft feathered volumetric studio spotlight illuminating the suspended plate.
  const beamTop = toScreen(0, 6.9);
  const beamMid = toScreen(0, 3.3);
  const spotGrad = ctx.createRadialGradient(
    beamTop.x,
    beamTop.y,
    scale * 0.2,
    beamMid.x,
    beamMid.y,
    scale * 5.4,
  );
  spotGrad.addColorStop(0, material.spotlightTint);
  spotGrad.addColorStop(0.45, "rgba(20, 32, 52, 0.24)");
  spotGrad.addColorStop(0.8, "rgba(12, 18, 30, 0.08)");
  spotGrad.addColorStop(1, "rgba(9, 11, 16, 0)");
  ctx.fillStyle = spotGrad;
  ctx.fillRect(0, 0, width, height);

  // Soft elliptical studio softbox halo centered behind the plate (no hard edges).
  ctx.save();
  ctx.translate(beamMid.x, beamMid.y);
  ctx.scale(1.35, 0.92);
  const haloBack = ctx.createRadialGradient(0, 0, scale * 0.2, 0, 0, scale * 3.1);
  haloBack.addColorStop(0, material.spotlightTint);
  haloBack.addColorStop(0.65, "rgba(255, 255, 255, 0.02)");
  haloBack.addColorStop(1, "rgba(9, 11, 16, 0)");
  ctx.fillStyle = haloBack;
  ctx.beginPath();
  ctx.arc(0, 0, scale * 3.1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 3. Restrained ambient dust motes catching the studio light.
  ctx.save();
  for (const mote of MOTES) {
    const mx = mote.x + Math.sin(wallClockSec * mote.drift + mote.phase) * 0.14;
    const my = mote.y + Math.cos(wallClockSec * mote.drift * 0.7 + mote.phase) * 0.09;
    const p = toScreen(mx, my);
    ctx.fillStyle = `rgba(214, 230, 255, ${mote.alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, mote.radius, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // 4. Perspective studio floor + receding grid + grounded reflections & shadows.
  const floorScreenY = toScreen(0, 0).y;
  drawStudioFloor(ctx, vp, floorScreenY, snapshot, material, toScreen);

  // 5. Overhead rigging beam & steel suspension cables.
  drawCeilingAndCables(ctx, vp, snapshot, material, toScreen);

  // 6. Architectural plate & fractured polygon shards (2.5D beveled depth).
  for (const shard of snapshot.shards) {
    drawShard(ctx, vp, shard, material, toScreen);
  }

  // 7. Impact shockwave rings & laser slice preview.
  drawShockwaves(ctx, vp, snapshot, material, toScreen);
  drawPointerOverlay(ctx, vp, material, overlay, toScreen, wallClockSec);

  // 8. Incandescent ballistic sparks (additive glow + motion streaks).
  drawSparks(ctx, vp, snapshot, material, toScreen);

  // 9. Subtle edge vignette to focus the eye on the lit studio center.
  const vig = ctx.createRadialGradient(
    width * 0.5,
    height * 0.46,
    Math.min(width, height) * 0.34,
    width * 0.5,
    height * 0.5,
    Math.max(width, height) * 0.74,
  );
  vig.addColorStop(0, "rgba(0, 0, 0, 0)");
  vig.addColorStop(1, "rgba(4, 6, 10, 0.52)");
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, width, height);

  ctx.restore();
}

function drawStudioFloor(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  floorY: number,
  snapshot: StageSnapshot,
  material: MaterialLook,
  toScreen: (x: number, y: number) => { x: number; y: number },
): void {
  const { width, height, scale } = vp;
  const horizonY = floorY - Math.min(48, scale * 0.42);

  // Dark slate floor surface gradient.
  const floorGrad = ctx.createLinearGradient(0, horizonY, 0, height);
  floorGrad.addColorStop(0, "#0b1019");
  floorGrad.addColorStop(0.22, "#0d1320");
  floorGrad.addColorStop(1, "#06080d");
  ctx.fillStyle = floorGrad;
  ctx.fillRect(0, horizonY, width, height - horizonY);

  // Perspective grid lines converging toward a distant vanishing point.
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, horizonY, width, height - horizonY);
  ctx.clip();

  const vanishX = vp.originX + snapshot.shake.x * scale * 0.35;
  const vanishY = horizonY - scale * 1.15;

  // Horizontal perspective rows.
  const depthSteps = [0, 0.08, 0.19, 0.33, 0.52, 0.76, 1.05];
  for (let i = 0; i < depthSteps.length; i++) {
    const t = depthSteps[i]!;
    const y = horizonY + t * (height - horizonY);
    const alpha = i === 0 ? 0.22 : 0.06 + t * 0.07;
    ctx.strokeStyle = `rgba(148, 178, 224, ${alpha.toFixed(3)})`;
    ctx.lineWidth = i === 0 ? 1.2 : 1;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  // Radiating floor perspective meridians.
  for (let col = -9; col <= 9; col++) {
    const bottomX = vp.originX + col * scale * 0.95;
    const dx = bottomX - vanishX;
    const dy = height - vanishY;
    const tHorizon = (horizonY - vanishY) / dy;
    const topX = vanishX + dx * tHorizon;
    const centerFade = Math.max(0.03, 0.14 - Math.abs(col) * 0.012);
    ctx.strokeStyle = `rgba(148, 178, 224, ${centerFade.toFixed(3)})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(topX, horizonY);
    ctx.lineTo(bottomX, height);
    ctx.stroke();
  }

  // Crisp physical contact line at y = 0 where shards bounce and rest.
  const lineGrad = ctx.createLinearGradient(0, floorY, width, floorY);
  lineGrad.addColorStop(0, "rgba(130, 165, 220, 0)");
  lineGrad.addColorStop(0.25, "rgba(155, 198, 245, 0.26)");
  lineGrad.addColorStop(0.5, "rgba(186, 222, 255, 0.42)");
  lineGrad.addColorStop(0.75, "rgba(155, 198, 245, 0.26)");
  lineGrad.addColorStop(1, "rgba(130, 165, 220, 0)");
  ctx.strokeStyle = lineGrad;
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(0, floorY);
  ctx.lineTo(width, floorY);
  ctx.stroke();

  // Soft overhead studio floor reflection pool.
  const poolX = toScreen(0, 0).x;
  const pool = ctx.createRadialGradient(
    poolX,
    floorY + scale * 0.08,
    scale * 0.1,
    poolX,
    floorY + scale * 0.14,
    scale * 3.8,
  );
  pool.addColorStop(0, material.reflectionFill);
  pool.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = pool;
  ctx.fillRect(0, floorY - 4, width, height - floorY + 4);

  // Per-shard soft contact shadow + subtle inverted specular reflection on floor.
  for (const shard of snapshot.shards) {
    const minY = Math.min(
      ...shard.contours.flatMap((loop) => loop.map((p) => p.y)),
    );
    const minX = Math.min(
      ...shard.contours.flatMap((loop) => loop.map((p) => p.x)),
    );
    const maxX = Math.max(
      ...shard.contours.flatMap((loop) => loop.map((p) => p.x)),
    );
    const heightAbove = Math.max(0, minY);
    const span = Math.max(0.25, maxX - minX);
    const centerS = toScreen((minX + maxX) * 0.5, 0);

    const shadowAlpha = Math.max(0.06, 0.55 / (1 + heightAbove * 0.55));
    const rx = (span * 0.54 + heightAbove * 0.16) * scale;
    const ry = Math.max(4, (0.08 + heightAbove * 0.04) * scale);

    const shGrad = ctx.createRadialGradient(
      centerS.x,
      floorY + 2,
      rx * 0.1,
      centerS.x,
      floorY + 2,
      rx,
    );
    shGrad.addColorStop(0, `rgba(2, 4, 8, ${shadowAlpha.toFixed(3)})`);
    shGrad.addColorStop(1, "rgba(2, 4, 8, 0)");
    ctx.fillStyle = shGrad;
    ctx.beginPath();
    ctx.ellipse(centerS.x, floorY + 2, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();

    // Mirrored faint floor reflection for shards near the floor.
    if (heightAbove < 3.4) {
      const reflAlpha = Math.max(0.03, 0.24 * (1 - heightAbove / 3.4));
      ctx.save();
      ctx.globalAlpha = reflAlpha;
      ctx.fillStyle = material.reflectionFill;
      ctx.beginPath();
      for (const loop of shard.contours) {
        loop.forEach((pt, idx) => {
          // Squash mirrored y onto the perspective floor plane.
          const sp = toScreen(pt.x, -pt.y * 0.28);
          if (idx === 0) ctx.moveTo(sp.x, sp.y);
          else ctx.lineTo(sp.x, sp.y);
        });
        ctx.closePath();
      }
      ctx.fill("evenodd");
      ctx.restore();
    }
  }

  // Warm radial floor illumination from nearby incandescent sparks.
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (const spark of snapshot.sparks) {
    if (spark.y > 1.8 || spark.y < -0.2) continue;
    const closeness = 1 - Math.max(0, spark.y) / 1.8;
    const sp = toScreen(spark.x, 0);
    const radius = scale * (0.28 + closeness * 0.35);
    const alpha = closeness * spark.life * 0.22;
    const glow = ctx.createRadialGradient(sp.x, floorY + 1, 1, sp.x, floorY + 1, radius);
    glow.addColorStop(0, `rgba(255, 186, 92, ${alpha.toFixed(3)})`);
    glow.addColorStop(1, "rgba(255, 120, 40, 0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.ellipse(sp.x, floorY + 1, radius, radius * 0.28, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  ctx.restore();
}

function drawCeilingAndCables(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  snapshot: StageSnapshot,
  material: MaterialLook,
  toScreen: (x: number, y: number) => { x: number; y: number },
): void {
  const { width, scale } = vp;
  const railY = toScreen(0, 6.2).y;

  // Overhead studio rigging rail.
  const railGrad = ctx.createLinearGradient(0, railY - 12, 0, railY + 4);
  railGrad.addColorStop(0, "#141a26");
  railGrad.addColorStop(0.6, "#1f2737");
  railGrad.addColorStop(1, "#0d111a");
  ctx.fillStyle = railGrad;
  ctx.fillRect(0, Math.max(0, railY - 10), width, 12);

  ctx.strokeStyle = "rgba(182, 206, 238, 0.22)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, railY + 2);
  ctx.lineTo(width, railY + 2);
  ctx.stroke();

  for (const cable of snapshot.cables) {
    const a = toScreen(cable.top.x, cable.top.y);
    const b = toScreen(cable.bottom.x, cable.bottom.y);

    // Ceiling clamp block.
    ctx.fillStyle = "#263043";
    ctx.strokeStyle = "rgba(196, 214, 240, 0.4)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(a.x - 9, a.y - 6, 18, 12, 3);
    ctx.fill();
    ctx.stroke();

    // Braided steel tension cable with dark shadow + bright metallic core.
    ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
    ctx.lineWidth = Math.max(2.6, scale * 0.036);
    ctx.beginPath();
    ctx.moveTo(a.x + 1.5, a.y + 4);
    ctx.lineTo(b.x + 1.5, b.y);
    ctx.stroke();

    const cableGrad = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
    cableGrad.addColorStop(0, "rgba(176, 196, 224, 0.82)");
    cableGrad.addColorStop(0.5, "rgba(232, 242, 255, 0.92)");
    cableGrad.addColorStop(1, material.grommetMetal);
    ctx.strokeStyle = cableGrad;
    ctx.lineWidth = Math.max(1.5, scale * 0.02);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y + 3);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();

    // Free cable tip ferrule when snapped/detached.
    if (!cable.attached) {
      ctx.fillStyle = material.grommetMetal;
      ctx.beginPath();
      ctx.arc(b.x, b.y, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawShard(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  shard: RenderedShard,
  material: MaterialLook,
  toScreen: (x: number, y: number) => { x: number; y: number },
): void {
  const { scale } = vp;
  const screenLoops = shard.contours.map((loop) =>
    loop.map((pt) => toScreen(pt.x, pt.y)),
  );
  if (screenLoops.length === 0) return;

  const tracePath = (offsetX = 0, offsetY = 0) => {
    ctx.beginPath();
    for (const loop of screenLoops) {
      loop.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(pt.x + offsetX, pt.y + offsetY);
        else ctx.lineTo(pt.x + offsetX, pt.y + offsetY);
      });
      ctx.closePath();
    }
  };

  // Bounding box in screen space for lighting gradients.
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (const loop of screenLoops) {
    for (const pt of loop) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
  }

  // 2.5D thickness bevel offset aligned opposite the overhead key light.
  const bevelDepth = Math.max(3, Math.min(7, scale * 0.065));
  const bevelDx = Math.sin(shard.pose.angle) * 1.4 + bevelDepth * 0.35;
  const bevelDy = bevelDepth;

  // Back extruded slab edge (gives genuine physical plate thickness).
  ctx.save();
  tracePath(bevelDx, bevelDy);
  ctx.fillStyle = material.bevelFill;
  ctx.fill("evenodd");
  ctx.strokeStyle = "rgba(8, 12, 20, 0.72)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  // Main face fill with directional architectural studio gradient.
  ctx.save();
  tracePath(0, 0);
  const faceGrad = ctx.createLinearGradient(minX, minY, maxX, maxY);
  faceGrad.addColorStop(0, material.faceTop);
  faceGrad.addColorStop(0.52, material.faceMid);
  faceGrad.addColorStop(1, material.faceBottom);
  ctx.fillStyle = faceGrad;
  ctx.fill("evenodd");

  // Clip interior for specular sheen bands and subtle material texture.
  ctx.clip("evenodd");

  // Diagonal studio key-light sheen moving with shard orientation.
  const centerS = toScreen(shard.pose.x, shard.pose.y);
  const sheenSpan = Math.max(maxX - minX, maxY - minY) * 1.2;
  const sheenAngle = -0.62 + shard.pose.angle * 0.45;
  const sx = Math.cos(sheenAngle) * sheenSpan;
  const sy = Math.sin(sheenAngle) * sheenSpan;
  const sheenGrad = ctx.createLinearGradient(
    centerS.x - sx,
    centerS.y - sy,
    centerS.x + sx,
    centerS.y + sy,
  );
  sheenGrad.addColorStop(0, "rgba(255, 255, 255, 0)");
  sheenGrad.addColorStop(0.36, "rgba(255, 255, 255, 0)");
  sheenGrad.addColorStop(0.47, material.specularSheen);
  sheenGrad.addColorStop(0.53, "rgba(255, 255, 255, 0.03)");
  sheenGrad.addColorStop(0.72, material.internalVein);
  sheenGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = sheenGrad;
  ctx.fillRect(minX - 4, minY - 4, maxX - minX + 8, maxY - minY + 8);

  // Top-edge Fresnel catchlight inside the clipped shard face.
  const topCatch = ctx.createLinearGradient(0, minY, 0, minY + (maxY - minY) * 0.25);
  topCatch.addColorStop(0, "rgba(255, 255, 255, 0.14)");
  topCatch.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = topCatch;
  ctx.fillRect(minX, minY, maxX - minX, (maxY - minY) * 0.25);
  ctx.restore();

  // Crisp outer rim highlight (brighter on upward-facing facets).
  ctx.save();
  tracePath(0, 0);
  ctx.strokeStyle = material.rimStroke;
  ctx.lineWidth = 1.35;
  ctx.lineJoin = "miter";
  ctx.stroke();

  // Directional top-rim specular edge glints on individual polygon edges.
  for (const loop of screenLoops) {
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i]!;
      const b = loop[(i + 1) % loop.length]!;
      const ex = b.x - a.x;
      const ey = b.y - a.y;
      const len = Math.hypot(ex, ey) || 1;
      // Outward normal in screen space (y down, CCW world = CW screen).
      const nx = ey / len;
      const ny = -ex / len;
      // Light from upper-left (-0.35, -0.94).
      const lit = Math.max(0, nx * -0.35 + ny * -0.94);
      if (lit > 0.35) {
        ctx.strokeStyle = `rgba(245, 252, 255, ${(lit * 0.55).toFixed(3)})`;
        ctx.lineWidth = 1.7;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }
  }
  ctx.restore();

  // Freshly fractured crystalline seam glow!
  if (shard.freshSeams.length > 0) {
    ctx.save();
    for (const seam of shard.freshSeams) {
      const a = toScreen(seam.a.x, seam.a.y);
      const b = toScreen(seam.b.x, seam.b.y);
      // Permanent crisp crystalline cut facet edge.
      ctx.strokeStyle = "rgba(235, 248, 255, 0.42)";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();

      // Residual fracture heat bloom fading smoothly after impact/cut.
      if (seam.glow > 0.02) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = seam.glow;
        ctx.shadowColor = material.seamGlow;
        ctx.shadowBlur = 12 * seam.glow;
        ctx.strokeStyle = material.seamGlow;
        ctx.lineWidth = 3.2 * seam.glow + 1;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();

        ctx.strokeStyle = material.seamCore;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.restore();
      }
    }
    ctx.restore();
  }

  // Machined cable suspension grommets bolted through surviving anchor corners.
  for (const g of shard.grommets) {
    const gp = toScreen(g.x, g.y);
    const rOuter = Math.max(5.5, scale * 0.072);
    const rInner = rOuter * 0.46;

    ctx.save();
    ctx.fillStyle = "rgba(6, 9, 14, 0.8)";
    ctx.beginPath();
    ctx.arc(gp.x + 1, gp.y + 1.5, rOuter + 1, 0, Math.PI * 2);
    ctx.fill();

    const gGrad = ctx.createRadialGradient(
      gp.x - rOuter * 0.3,
      gp.y - rOuter * 0.3,
      1,
      gp.x,
      gp.y,
      rOuter,
    );
    gGrad.addColorStop(0, "#ffffff");
    gGrad.addColorStop(0.55, material.grommetMetal);
    gGrad.addColorStop(1, "#384558");
    ctx.fillStyle = gGrad;
    ctx.beginPath();
    ctx.arc(gp.x, gp.y, rOuter, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#0a0e16";
    ctx.beginPath();
    ctx.arc(gp.x, gp.y, rInner, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

function drawShockwaves(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  snapshot: StageSnapshot,
  material: MaterialLook,
  toScreen: (x: number, y: number) => { x: number; y: number },
): void {
  if (snapshot.shockwaves.length === 0) return;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (const sw of snapshot.shockwaves) {
    const p = toScreen(sw.x, sw.y);
    const ease = 1 - (1 - sw.progress) ** 3;
    const radius = Math.max(3, sw.radius * ease * vp.scale);
    const alpha = (1 - sw.progress) * (sw.kind === "miss" ? 0.35 : 0.82);

    if (sw.kind === "strike" && sw.progress < 0.28) {
      const flashAlpha = (1 - sw.progress / 0.28) * 0.72;
      const flashR = radius * 0.95 + 16;
      const flash = ctx.createRadialGradient(p.x, p.y, 1, p.x, p.y, flashR);
      flash.addColorStop(0, `rgba(255, 250, 232, ${flashAlpha.toFixed(3)})`);
      flash.addColorStop(0.4, `rgba(255, 194, 94, ${(flashAlpha * 0.45).toFixed(3)})`);
      flash.addColorStop(1, "rgba(255, 140, 40, 0)");
      ctx.fillStyle = flash;
      ctx.beginPath();
      ctx.arc(p.x, p.y, flashR, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.strokeStyle =
      sw.kind === "slice"
        ? material.laserGlow
        : sw.kind === "strike"
          ? `rgba(255, 214, 140, ${alpha.toFixed(3)})`
          : `rgba(170, 204, 240, ${alpha.toFixed(3)})`;
    ctx.lineWidth = sw.kind === "miss" ? 1.2 : Math.max(1, 2.8 * (1 - sw.progress));
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawPointerOverlay(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  material: MaterialLook,
  overlay: PointerOverlay,
  toScreen: (x: number, y: number) => { x: number; y: number },
  wallClockSec: number,
): void {
  // Strike mode precision reticle over interactive material.
  if (overlay.mode === "strike" && overlay.hoverWorld && overlay.hoverHitsPlate) {
    const p = toScreen(overlay.hoverWorld.x, overlay.hoverWorld.y);
    const pulse = 1 + Math.sin(wallClockSec * 5.2) * 0.08;
    const r = 13 * pulse;
    ctx.save();
    ctx.strokeStyle = material.seamGlow;
    ctx.lineWidth = 1.25;
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.stroke();

    // Precision crosshairs.
    ctx.beginPath();
    ctx.moveTo(p.x - r - 6, p.y);
    ctx.lineTo(p.x - r + 4, p.y);
    ctx.moveTo(p.x + r - 4, p.y);
    ctx.lineTo(p.x + r + 6, p.y);
    ctx.moveTo(p.x, p.y - r - 6);
    ctx.lineTo(p.x, p.y - r + 4);
    ctx.moveTo(p.x, p.y + r - 4);
    ctx.lineTo(p.x, p.y + r + 6);
    ctx.stroke();

    ctx.fillStyle = material.seamCore;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Slice mode glowing laser beam + live exact cut() intersection highlight.
  if (
    overlay.mode === "slice" &&
    overlay.dragStartWorld &&
    overlay.dragCurrentWorld
  ) {
    const a = toScreen(overlay.dragStartWorld.x, overlay.dragStartWorld.y);
    const b = toScreen(overlay.dragCurrentWorld.x, overlay.dragCurrentWorld.y);

    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    // Outer dashed guide beam.
    ctx.strokeStyle = material.laserGlow;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);

    // Glowing laser core across the full stroke.
    ctx.globalAlpha = 0.72;
    ctx.shadowColor = material.laserGlow;
    ctx.shadowBlur = 14;
    ctx.strokeStyle = material.laserBeam;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();

    // Intense incandescent highlight strictly along exact cut() material seams!
    for (const seg of overlay.sliceSegments) {
      const sa = toScreen(seg.a.x, seg.a.y);
      const sb = toScreen(seg.b.x, seg.b.y);
      ctx.globalAlpha = 0.98;
      ctx.shadowColor = material.laserGlow;
      ctx.shadowBlur = 20;
      ctx.strokeStyle = material.laserGlow;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(sa.x, sa.y);
      ctx.lineTo(sb.x, sb.y);
      ctx.stroke();

      ctx.shadowBlur = 0;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(sa.x, sa.y);
      ctx.lineTo(sb.x, sb.y);
      ctx.stroke();

      // Entry and exit cut hot-spots on the material rim.
      for (const tip of [sa, sb]) {
        const tipGlow = ctx.createRadialGradient(tip.x, tip.y, 1, tip.x, tip.y, 11);
        tipGlow.addColorStop(0, "#ffffff");
        tipGlow.addColorStop(0.45, material.laserGlow);
        tipGlow.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = tipGlow;
        ctx.beginPath();
        ctx.arc(tip.x, tip.y, 11, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Endpoint emitter reticles.
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = material.laserBeam;
    for (const end of [a, b]) {
      ctx.beginPath();
      ctx.arc(end.x, end.y, 3.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

function drawSparks(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  snapshot: StageSnapshot,
  material: MaterialLook,
  toScreen: (x: number, y: number) => { x: number; y: number },
): void {
  if (snapshot.sparks.length === 0) return;

  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.lineCap = "round";

  for (const spark of snapshot.sparks) {
    const head = toScreen(spark.x, spark.y);
    const alpha = Math.min(1, spark.life * 1.25);

    // Motion-streaked incandescent tail from real ballistic flight positions.
    if (spark.trail.length >= 2) {
      const first = spark.trail[0]!;
      const tail = toScreen(first.x, first.y);
      const streakGrad = ctx.createLinearGradient(tail.x, tail.y, head.x, head.y);
      streakGrad.addColorStop(0, "rgba(255, 76, 20, 0)");
      streakGrad.addColorStop(0.55, material.sparkTail);
      streakGrad.addColorStop(0.88, material.sparkMid);
      streakGrad.addColorStop(1, material.sparkCore);

      ctx.globalAlpha = alpha * 0.88;
      ctx.strokeStyle = streakGrad;
      ctx.lineWidth = Math.max(1.2, spark.size * (0.45 + spark.life * 0.55));
      ctx.beginPath();
      spark.trail.forEach((pt, idx) => {
        const sp = toScreen(pt.x, pt.y);
        if (idx === 0) ctx.moveTo(sp.x, sp.y);
        else ctx.lineTo(sp.x, sp.y);
      });
      ctx.stroke();
    }

    // Crisp radiant ember halo + pinpoint white-hot core.
    const haloR =
      spark.size * (1.75 + spark.heat * 1.15) * Math.max(0.55, vp.scale / 85);
    const halo = ctx.createRadialGradient(head.x, head.y, 0.4, head.x, head.y, haloR);
    halo.addColorStop(0, material.sparkCore);
    halo.addColorStop(0.32, material.sparkMid);
    halo.addColorStop(1, "rgba(255, 92, 30, 0)");

    ctx.globalAlpha = alpha;
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(head.x, head.y, haloR, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(head.x, head.y, Math.max(1, spark.size * 0.45), 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}
