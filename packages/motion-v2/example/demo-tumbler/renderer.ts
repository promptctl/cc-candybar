import { RESTITUTION_COLUMNS } from "./shapes.js";
import {
  RESTITUTION_FLOOR_TOP_Y,
  RESTITUTION_RELEASE_Y,
  type RenderedBody,
  type RenderedRotor,
  type RenderedWall,
  type StageSnapshot,
} from "./simulation.js";

export interface PointerOverlay {
  readonly hoverWorld: { x: number; y: number } | undefined;
  readonly stirring: boolean;
  readonly stirWorld: { x: number; y: number } | undefined;
  readonly stirVel: { x: number; y: number };
}

export interface ViewportTransform {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly originX: number;
  readonly originY: number;
}

export function computeViewport(width: number, height: number): ViewportTransform {
  // Frame the full collision stage with clear bottom breathing room above the
  // hint pill and clean leftward balance alongside the floating desktop drawer.
  const worldHeight = 7.15;
  const worldWidth = width < 580 ? 7.8 : 9.8;
  const scale = Math.min(width / worldWidth, height / worldHeight);
  const offsetX = width >= 920 ? -width * 0.055 : 0;
  const originX = width * 0.5 + offsetX;
  const bottomMargin = Math.max(38, scale * 0.45);
  const originY = height - bottomMargin;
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
): { x: number; y: number } {
  return {
    x: vp.originX + wx * vp.scale,
    y: vp.originY - wy * vp.scale,
  };
}

function traceContours(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  contours: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>,
): void {
  ctx.beginPath();
  for (const contour of contours) {
    for (let i = 0; i < contour.length; i++) {
      const p = contour[i]!;
      const s = worldToScreen(vp, p.x, p.y);
      if (i === 0) ctx.moveTo(s.x, s.y);
      else ctx.lineTo(s.x, s.y);
    }
    ctx.closePath();
  }
}

function drawStudioBackdrop(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  snapshot: StageSnapshot,
): void {
  const { width, height, scale } = vp;

  // Deep obsidian studio gradient
  const bg = ctx.createLinearGradient(0, 0, 0, height);
  bg.addColorStop(0, "#080a10");
  bg.addColorStop(0.54, "#0c1019");
  bg.addColorStop(1, "#06080d");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // Studio softbox halo centered behind the chamber
  const center = worldToScreen(vp, 0, 3.25);
  const halo = ctx.createRadialGradient(
    center.x,
    center.y - scale * 0.6,
    scale * 0.25,
    center.x,
    center.y,
    scale * 4.9,
  );
  halo.addColorStop(0, "rgba(72, 136, 205, 0.14)");
  halo.addColorStop(0.45, "rgba(28, 46, 78, 0.08)");
  halo.addColorStop(1, "rgba(9, 11, 16, 0)");
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, width, height);

  // Subtle machined engineering grid (1m major, 0.5m minor)
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(130, 158, 204, 0.045)";
  const minWx = Math.floor(-vp.originX / scale) - 1;
  const maxWx = Math.ceil((width - vp.originX) / scale) + 1;
  const minWy = 0;
  const maxWy = 7;

  ctx.beginPath();
  for (let gx = minWx; gx <= maxWx; gx++) {
    const sx = vp.originX + gx * scale;
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, height);
  }
  for (let gy = minWy; gy <= maxWy; gy++) {
    const sy = vp.originY - gy * scale;
    ctx.moveTo(0, sy);
    ctx.lineTo(width, sy);
  }
  ctx.stroke();

  // Ambient shadow glow behind the hexagonal tumbler drum
  if (snapshot.preset === "tumbler") {
    const drumGlow = ctx.createRadialGradient(
      center.x,
      center.y,
      scale * 1.4,
      center.x,
      center.y,
      scale * 3.45,
    );
    drumGlow.addColorStop(0, "rgba(103, 216, 255, 0.05)");
    drumGlow.addColorStop(0.75, "rgba(255, 180, 84, 0.04)");
    drumGlow.addColorStop(1, "rgba(9, 11, 16, 0)");
    ctx.fillStyle = drumGlow;
    ctx.beginPath();
    ctx.arc(center.x, center.y, scale * 3.45, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawRestitutionGuides(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
): void {
  const bayWidth = 1.18;
  const halfSpan = (RESTITUTION_COLUMNS.length * bayWidth) / 2;
  const left = worldToScreen(vp, -halfSpan, 0).x;
  const right = worldToScreen(vp, halfSpan, 0).x;
  const dropSpan = RESTITUTION_RELEASE_Y - RESTITUTION_FLOOR_TOP_Y;

  ctx.save();
  const fractions = [0, 0.25, 0.5, 0.75, 1.0];
  ctx.font = '500 10.5px "JetBrains Mono", ui-monospace, monospace';
  ctx.textBaseline = "middle";

  for (const frac of fractions) {
    const wy = RESTITUTION_FLOOR_TOP_Y + dropSpan * frac;
    const sy = worldToScreen(vp, 0, wy).y;

    ctx.strokeStyle =
      frac === 1
        ? "rgba(103, 216, 255, 0.26)"
        : "rgba(148, 178, 224, 0.11)";
    ctx.lineWidth = frac === 1 ? 1.2 : 1;
    ctx.setLineDash(frac === 1 ? [5, 5] : [2, 6]);
    ctx.beginPath();
    ctx.moveTo(left, sy);
    ctx.lineTo(right, sy);
    ctx.stroke();

    ctx.setLineDash([]);
    ctx.fillStyle =
      frac === 1 ? "rgba(165, 228, 255, 0.75)" : "rgba(132, 148, 173, 0.65)";
    ctx.textAlign = "right";
    ctx.fillText(`${Math.round(frac * 100)}%`, left - 8, sy);
  }
  ctx.restore();
}

function drawWall(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  wall: RenderedWall,
): void {
  const { scale } = vp;

  if (wall.kind === "peg" && wall.contours) {
    const center = worldToScreen(vp, wall.x, wall.y);
    const r = wall.halfWidth * scale;

    ctx.save();
    // Subtle dark recess shadow
    ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
    ctx.beginPath();
    ctx.arc(center.x + 1.5, center.y + 2, r + 1.5, 0, Math.PI * 2);
    ctx.fill();

    // Machined brushed brass/titanium peg
    const grad = ctx.createRadialGradient(
      center.x - r * 0.35,
      center.y - r * 0.35,
      r * 0.1,
      center.x,
      center.y,
      r,
    );
    grad.addColorStop(0, "#ffe4b0");
    grad.addColorStop(0.55, "#c28f48");
    grad.addColorStop(1, "#5c3f1c");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(center.x, center.y, r, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = "rgba(255, 232, 186, 0.6)";
    ctx.lineWidth = 1;
    ctx.stroke();

    // Tiny machined center dimple
    ctx.fillStyle = "rgba(28, 20, 12, 0.65)";
    ctx.beginPath();
    ctx.arc(center.x, center.y, r * 0.28, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  const center = worldToScreen(vp, wall.x, wall.y);
  const w = wall.halfWidth * 2 * scale;
  const h = wall.halfHeight * 2 * scale;

  ctx.save();
  ctx.translate(center.x, center.y);
  ctx.rotate(-wall.angle);

  if (wall.kind === "divider") {
    const grad = ctx.createLinearGradient(-w * 0.5, 0, w * 0.5, 0);
    grad.addColorStop(0, "rgba(100, 124, 162, 0.18)");
    grad.addColorStop(0.5, "rgba(182, 208, 245, 0.36)");
    grad.addColorStop(1, "rgba(100, 124, 162, 0.18)");
    ctx.fillStyle = grad;
    ctx.fillRect(-w * 0.5, -h * 0.5, w, h);

    ctx.strokeStyle = "rgba(180, 208, 245, 0.28)";
    ctx.lineWidth = 1;
    ctx.strokeRect(-w * 0.5, -h * 0.5, w, h);
    ctx.restore();
    return;
  }

  if (wall.kind === "pad") {
    const accent = wall.accent ?? "#67d8ff";
    const grad = ctx.createLinearGradient(0, -h * 0.5, 0, h * 0.5);
    grad.addColorStop(0, "#232c3f");
    grad.addColorStop(1, "#121722");
    ctx.fillStyle = grad;
    ctx.fillRect(-w * 0.5, -h * 0.5, w, h);

    // Anodized restitution top strip
    ctx.fillStyle = accent;
    ctx.fillRect(-w * 0.5, -h * 0.5, w, Math.max(3, h * 0.22));

    ctx.strokeStyle = "rgba(210, 226, 248, 0.22)";
    ctx.lineWidth = 1;
    ctx.strokeRect(-w * 0.5, -h * 0.5, w, h);

    // Crisp calibration badge right beneath the anvil pad
    if (wall.label) {
      ctx.font = '600 11px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillStyle = accent;
      ctx.fillText(wall.label, 0, h * 0.5 + 8);
    }
    ctx.restore();
    return;
  }

  // Brushed gunmetal chamber walls & chamfer chutes
  const grad = ctx.createLinearGradient(-w * 0.5, -h * 0.5, w * 0.5, h * 0.5);
  grad.addColorStop(0, "#263144");
  grad.addColorStop(0.5, "#192131");
  grad.addColorStop(1, "#111722");
  ctx.fillStyle = grad;
  ctx.fillRect(-w * 0.5, -h * 0.5, w, h);

  ctx.strokeStyle = "rgba(170, 198, 238, 0.28)";
  ctx.lineWidth = 1.15;
  ctx.strokeRect(-w * 0.5 + 0.5, -h * 0.5 + 0.5, w - 1, h - 1);

  ctx.restore();
}

function drawRotor(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  rotor: RenderedRotor,
): void {
  const { scale } = vp;
  const center = worldToScreen(vp, rotor.x, rotor.y);
  const screenRadius = rotor.radius * scale;

  ctx.save();

  // Metallic body fill with studio directional lighting
  traceContours(ctx, vp, rotor.contours);
  const metalGrad = ctx.createLinearGradient(
    center.x - screenRadius,
    center.y - screenRadius,
    center.x + screenRadius,
    center.y + screenRadius,
  );
  if (rotor.kind === "hex-drum") {
    metalGrad.addColorStop(0, "#3b4963");
    metalGrad.addColorStop(0.35, "#232d40");
    metalGrad.addColorStop(0.7, "#1a2232");
    metalGrad.addColorStop(1, "#2f3b52");
  } else if (rotor.kind === "paddle-wheel") {
    metalGrad.addColorStop(0, "#465674");
    metalGrad.addColorStop(0.5, "#242e42");
    metalGrad.addColorStop(1, "#18202e");
  } else {
    metalGrad.addColorStop(0, "#c8964e");
    metalGrad.addColorStop(0.5, "#7d5827");
    metalGrad.addColorStop(1, "#4a3214");
  }
  ctx.fillStyle = metalGrad;
  ctx.fill("evenodd");

  // Crisp machined specular bevel edge
  ctx.strokeStyle =
    rotor.kind === "deflector"
      ? "rgba(255, 224, 166, 0.72)"
      : "rgba(182, 214, 255, 0.48)";
  ctx.lineWidth = rotor.kind === "hex-drum" ? 1.8 : 1.5;
  ctx.lineJoin = "round";
  ctx.stroke();

  // Machined bolts along the outer corners of the Hexagonal Tumbler
  if (rotor.kind === "hex-drum") {
    const boltRing = (rotor.radius - 0.19) * scale;
    for (let i = 0; i < 6; i++) {
      const a = rotor.angle + (i * Math.PI) / 3;
      const bx = center.x + Math.cos(a) * boltRing;
      const by = center.y - Math.sin(a) * boltRing;
      ctx.fillStyle = "#101622";
      ctx.beginPath();
      ctx.arc(bx, by, Math.max(2.6, scale * 0.048), 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(176, 206, 245, 0.42)";
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  // Central machined bearing hub + live rotation indicator arc
  const hubR =
    rotor.kind === "hex-drum"
      ? Math.max(13, scale * 0.24)
      : rotor.kind === "paddle-wheel"
        ? Math.max(11, scale * 0.22)
        : Math.max(8, scale * 0.14);

  // Subtle recessed hub socket
  ctx.fillStyle = "#0e131e";
  ctx.beginPath();
  ctx.arc(center.x, center.y, hubR + 3, 0, Math.PI * 2);
  ctx.fill();

  const hubGrad = ctx.createRadialGradient(
    center.x - hubR * 0.3,
    center.y - hubR * 0.3,
    1,
    center.x,
    center.y,
    hubR,
  );
  hubGrad.addColorStop(0, "#7589ab");
  hubGrad.addColorStop(0.6, "#2c384e");
  hubGrad.addColorStop(1, "#141a26");
  ctx.fillStyle = hubGrad;
  ctx.beginPath();
  ctx.arc(center.x, center.y, hubR, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(195, 222, 255, 0.45)";
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Rotating index ticks on the bearing cap so angular velocity is always visible
  ctx.strokeStyle = "rgba(220, 238, 255, 0.55)";
  ctx.lineWidth = 1.4;
  for (let i = 0; i < 3; i++) {
    const a = -rotor.angle + (i * Math.PI * 2) / 3;
    ctx.beginPath();
    ctx.moveTo(center.x + Math.cos(a) * hubR * 0.32, center.y + Math.sin(a) * hubR * 0.32);
    ctx.lineTo(center.x + Math.cos(a) * hubR * 0.82, center.y + Math.sin(a) * hubR * 0.82);
    ctx.stroke();
  }

  // Live glowing torque/speed arc around hub (cyan = CCW, warm amber = CW)
  if (Math.abs(rotor.spin) > 0.06) {
    const arcColor = rotor.spin > 0 ? "#67d8ff" : "#ffb454";
    const span = Math.min(Math.PI * 1.35, Math.abs(rotor.spin) * 0.75);
    const startAngle = -rotor.angle;
    const endAngle = rotor.spin > 0 ? startAngle - span : startAngle + span;
    ctx.strokeStyle = arcColor;
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(
      center.x,
      center.y,
      hubR + 5.5,
      startAngle,
      endAngle,
      rotor.spin > 0,
    );
    ctx.stroke();
  }

  ctx.restore();
}

function drawRestitutionTrails(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  bodies: readonly RenderedBody[],
): void {
  const { scale } = vp;
  ctx.save();

  for (const body of bodies) {
    if (body.trail.length >= 2) {
      for (let i = 1; i < body.trail.length; i++) {
        const a = worldToScreen(vp, body.trail[i - 1]!.x, body.trail[i - 1]!.y);
        const b = worldToScreen(vp, body.trail[i]!.x, body.trail[i]!.y);
        const t = i / body.trail.length;
        ctx.strokeStyle = body.finish.rim;
        ctx.globalAlpha = t * 0.45;
        ctx.lineWidth = 1.5 + t * 2.2;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }

    // Peak rebound height markers inside each column
    if (body.peakHeights.length > 0 && body.galleryColumn !== undefined) {
      const col = RESTITUTION_COLUMNS[body.galleryColumn];
      if (col) {
        for (let i = 0; i < body.peakHeights.length; i++) {
          const py = body.peakHeights[i]!;
          const pt = worldToScreen(vp, col.centerX, py);
          const halfTick = 0.34 * scale;
          const fade = 0.32 + (i / body.peakHeights.length) * 0.55;
          ctx.globalAlpha = fade;
          ctx.strokeStyle = col.accent;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(pt.x - halfTick, pt.y);
          ctx.lineTo(pt.x + halfTick, pt.y);
          ctx.stroke();
        }
      }
    }
  }

  ctx.restore();
}

function drawBody(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  body: RenderedBody,
): void {
  const { scale } = vp;
  const center = worldToScreen(vp, body.x, body.y);
  const r = body.radius * scale;
  const { finish } = body;

  ctx.save();

  // Contact-reactive soft halo glow when freshly impacted
  if (body.impactGlow > 0.04) {
    const aura = ctx.createRadialGradient(
      center.x,
      center.y,
      r * 0.2,
      center.x,
      center.y,
      r * 1.9,
    );
    aura.addColorStop(0, finish.glow);
    aura.addColorStop(1, "rgba(9, 11, 16, 0)");
    ctx.globalAlpha = body.impactGlow * 0.65;
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(center.x, center.y, r * 1.9, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  traceContours(ctx, vp, body.contours);

  // Screen-space upper-left key-light shading so jewel bodies catch the studio light as they rotate
  const grad = ctx.createLinearGradient(
    center.x - r * 0.9,
    center.y - r * 0.95,
    center.x + r * 0.85,
    center.y + r * 0.95,
  );
  grad.addColorStop(0, finish.fillTop);
  grad.addColorStop(1, finish.fillBottom);
  ctx.fillStyle = grad;
  ctx.fill();

  // Subtle top-left specular gleam inside the body
  ctx.save();
  ctx.clip();
  const sheen = ctx.createRadialGradient(
    center.x - r * 0.35,
    center.y - r * 0.38,
    0,
    center.x - r * 0.2,
    center.y - r * 0.2,
    r * 1.05,
  );
  sheen.addColorStop(0, finish.specular);
  sheen.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = sheen;
  ctx.fillRect(center.x - r * 1.4, center.y - r * 1.4, r * 2.8, r * 2.8);

  // For discs/orbs add a sleek anodized orientation notch so rolling spin reads clearly
  if (body.isDisc) {
    const a = -body.angle;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.34)";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(center.x, center.y);
    ctx.lineTo(
      center.x + Math.cos(a) * r * 0.72,
      center.y + Math.sin(a) * r * 0.72,
    );
    ctx.stroke();
  }
  ctx.restore();

  // Crisp luminous rim edge (intensifies on impact)
  traceContours(ctx, vp, body.contours);
  ctx.strokeStyle = body.impactGlow > 0.35 ? "#ffffff" : finish.rim;
  ctx.globalAlpha = 0.75 + body.impactGlow * 0.25;
  ctx.lineWidth = 1.15 + body.impactGlow * 0.85;
  ctx.lineJoin = "round";
  ctx.stroke();

  ctx.restore();
}

function drawContactEffects(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  snapshot: StageSnapshot,
): void {
  const { scale } = vp;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";

  // Glowing contact-impulse flashes at exact Rapier solver contact points
  for (const flash of snapshot.flashes) {
    const fade = (1 - flash.progress) ** 1.7;
    if (fade <= 0.01) continue;
    const pos = worldToScreen(vp, flash.x, flash.y);
    const radius = (0.1 + flash.intensity * 0.24 + flash.progress * 0.12) * scale;

    const grad = ctx.createRadialGradient(
      pos.x,
      pos.y,
      0,
      pos.x,
      pos.y,
      radius,
    );
    grad.addColorStop(0, `rgba(255, 250, 236, ${0.65 * fade})`);
    grad.addColorStop(0.35, flash.color);
    grad.addColorStop(1, "rgba(0, 0, 0, 0)");

    ctx.globalAlpha = fade * (0.28 + flash.intensity * 0.42);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, radius, 0, Math.PI * 2);
    ctx.fill();

    // Expanding crisp impulse ring
    ctx.globalAlpha = fade * 0.58;
    ctx.strokeStyle = flash.color;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.arc(
      pos.x,
      pos.y,
      (0.05 + flash.progress * (0.16 + flash.intensity * 0.2)) * scale,
      0,
      Math.PI * 2,
    );
    ctx.stroke();
  }

  // Incandescent contact sparks
  for (const sp of snapshot.sparks) {
    if (sp.alpha <= 0.02) continue;
    const head = worldToScreen(vp, sp.x, sp.y);
    const tail = worldToScreen(
      vp,
      sp.x - sp.vx * 0.028,
      sp.y - sp.vy * 0.028,
    );
    ctx.globalAlpha = sp.alpha * 0.9;
    ctx.strokeStyle = sp.color;
    ctx.lineWidth = sp.size;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(tail.x, tail.y);
    ctx.lineTo(head.x, head.y);
    ctx.stroke();
  }

  // Spawn pulse rings
  for (const pulse of snapshot.pulses) {
    const fade = 1 - pulse.progress;
    const pos = worldToScreen(vp, pulse.x, pulse.y);
    ctx.globalAlpha = fade * 0.7;
    ctx.strokeStyle = pulse.color;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, (0.12 + pulse.progress * 0.52) * scale, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.restore();
}

function drawPointerOverlay(
  ctx: CanvasRenderingContext2D,
  vp: ViewportTransform,
  overlay: PointerOverlay,
  wallClockSec: number,
): void {
  const { scale } = vp;

  if (overlay.stirring && overlay.stirWorld) {
    const center = worldToScreen(vp, overlay.stirWorld.x, overlay.stirWorld.y);
    const r = 1.55 * scale;

    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    const glow = ctx.createRadialGradient(
      center.x,
      center.y,
      r * 0.08,
      center.x,
      center.y,
      r,
    );
    glow.addColorStop(0, "rgba(103, 216, 255, 0.24)");
    glow.addColorStop(0.55, "rgba(103, 216, 255, 0.08)");
    glow.addColorStop(1, "rgba(103, 216, 255, 0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(center.x, center.y, r, 0, Math.PI * 2);
    ctx.fill();

    // Animated counterclockwise swirl arcs visualizing the live impulse field
    const spin = wallClockSec * 4.5;
    ctx.strokeStyle = "rgba(134, 228, 255, 0.72)";
    ctx.lineWidth = 1.8;
    ctx.lineCap = "round";
    for (let i = 0; i < 3; i++) {
      const a0 = spin + (i * Math.PI * 2) / 3;
      ctx.beginPath();
      ctx.arc(center.x, center.y, r * 0.48, a0, a0 + 0.95);
      ctx.stroke();
    }

    // Outer radius indicator ring
    ctx.strokeStyle = "rgba(103, 216, 255, 0.26)";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 6]);
    ctx.beginPath();
    ctx.arc(center.x, center.y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (overlay.hoverWorld) {
    const pos = worldToScreen(vp, overlay.hoverWorld.x, overlay.hoverWorld.y);
    ctx.save();
    ctx.strokeStyle = "rgba(134, 228, 255, 0.36)";
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, 11, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(pos.x - 4, pos.y);
    ctx.lineTo(pos.x + 4, pos.y);
    ctx.moveTo(pos.x, pos.y - 4);
    ctx.lineTo(pos.x, pos.y + 4);
    ctx.stroke();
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
  ctx.save();

  drawStudioBackdrop(ctx, vp, snapshot);

  if (snapshot.preset === "restitution") {
    drawRestitutionGuides(ctx, vp);
    drawRestitutionTrails(ctx, vp, snapshot.bodies);
  }

  for (const wall of snapshot.walls) {
    drawWall(ctx, vp, wall);
  }

  for (const rotor of snapshot.rotors) {
    drawRotor(ctx, vp, rotor);
  }

  for (const body of snapshot.bodies) {
    drawBody(ctx, vp, body);
  }

  drawContactEffects(ctx, vp, snapshot);
  drawPointerOverlay(ctx, vp, overlay, wallClockSec);

  ctx.restore();
}
