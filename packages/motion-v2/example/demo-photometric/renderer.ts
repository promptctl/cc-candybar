import {
  encodeLinearToCss,
  PEDESTALS,
  ROOM,
  type BaffleEndpoints,
  type CompiledFixture,
  type PedestalSpec,
  type PhotometricFieldSolution,
  type SceneParams,
} from "./photometrics.js";

export type DragTarget =
  | { readonly kind: "fixture-pos"; readonly index: number }
  | { readonly kind: "fixture-aim"; readonly index: number }
  | { readonly kind: "baffle-move" }
  | { readonly kind: "baffle-rotate"; readonly end: "a" | "b" };

export interface StageViewport {
  readonly width: number;
  readonly height: number;
  readonly wallLeft: number;
  readonly wallTop: number;
  readonly wallWidth: number;
  readonly wallHeight: number;
  readonly floorBottom: number;
  readonly pxPerMeter: number;
}

export const AIM_HANDLE_DISTANCE_M = 1.28;

export function computeViewport(cssWidth: number, cssHeight: number): StageViewport {
  const padX = Math.max(6, Math.min(14, cssWidth * 0.012));
  const padTop = Math.max(6, Math.min(12, cssHeight * 0.016));
  const floorBand = Math.max(54, Math.min(108, cssHeight * 0.21));
  const availW = Math.max(160, cssWidth - padX * 2);
  const availH = Math.max(160, cssHeight - padTop - floorBand);
  const roomW = ROOM.maxX - ROOM.minX;
  const roomH = ROOM.maxY - ROOM.minY;
  const pxPerMeter = Math.min(availW / roomW, availH / roomH);
  const wallWidth = roomW * pxPerMeter;
  const wallHeight = roomH * pxPerMeter;
  const wallLeft = (cssWidth - wallWidth) * 0.5;
  const wallTop = padTop + Math.max(0, (availH - wallHeight) * 0.35);
  const floorBottom = Math.min(cssHeight - 6, wallTop + wallHeight + floorBand);
  return {
    width: cssWidth,
    height: cssHeight,
    wallLeft,
    wallTop,
    wallWidth,
    wallHeight,
    floorBottom,
    pxPerMeter,
  };
}

export function worldToCanvas(vp: StageViewport, wx: number, wy: number): { x: number; y: number } {
  return {
    x: vp.wallLeft + (wx - ROOM.minX) * vp.pxPerMeter,
    y: vp.wallTop + (ROOM.maxY - wy) * vp.pxPerMeter,
  };
}

export function canvasToWorld(vp: StageViewport, cx: number, cy: number): { x: number; y: number } {
  return {
    x: ROOM.minX + (cx - vp.wallLeft) / vp.pxPerMeter,
    y: ROOM.maxY - (cy - vp.wallTop) / vp.pxPerMeter,
  };
}

export function aimHandleWorldPos(fixture: CompiledFixture): { x: number; y: number } {
  return {
    x: fixture.spec.x + fixture.source.forward[0] * AIM_HANDLE_DISTANCE_M,
    y: ROOM.lampY + fixture.source.forward[1] * AIM_HANDLE_DISTANCE_M,
  };
}

export function hitTestTarget(
  vp: StageViewport,
  solution: PhotometricFieldSolution,
  params: SceneParams,
  cx: number,
  cy: number,
): DragTarget | null {
  const hitRadius = 22;

  // 1. Baffle rotation knobs (highest precision priority)
  const ends = solution.baffleEnds;
  const endA = worldToCanvas(vp, ends.ax, ends.ay);
  const endB = worldToCanvas(vp, ends.bx, ends.by);
  if (Math.hypot(cx - endA.x, cy - endA.y) <= hitRadius) {
    return { kind: "baffle-rotate", end: "a" };
  }
  if (Math.hypot(cx - endB.x, cy - endB.y) <= hitRadius) {
    return { kind: "baffle-rotate", end: "b" };
  }

  // 2. Fixture aim handles
  for (let i = 0; i < solution.fixtures.length; i++) {
    const fixture = solution.fixtures[i];
    if (!fixture) continue;
    const handle = aimHandleWorldPos(fixture);
    const pt = worldToCanvas(vp, handle.x, handle.y);
    if (Math.hypot(cx - pt.x, cy - pt.y) <= hitRadius) {
      return { kind: "fixture-aim", index: i };
    }
  }

  // 3. Fixture housings on rail
  for (let i = 0; i < solution.fixtures.length; i++) {
    const fixture = solution.fixtures[i];
    if (!fixture) continue;
    const head = worldToCanvas(vp, fixture.spec.x, ROOM.lampY + 0.08);
    if (Math.hypot(cx - head.x, cy - head.y) <= 28) {
      return { kind: "fixture-pos", index: i };
    }
  }

  // 4. Baffle body segment
  const segDx = endB.x - endA.x;
  const segDy = endB.y - endA.y;
  const segLenSq = segDx * segDx + segDy * segDy;
  if (segLenSq > 1) {
    const t = Math.max(0, Math.min(1, ((cx - endA.x) * segDx + (cy - endA.y) * segDy) / segLenSq));
    const projX = endA.x + t * segDx;
    const projY = endA.y + t * segDy;
    const dist = Math.hypot(cx - projX, cy - projY);
    if (dist <= (params.baffle.mode === "open" ? 16 : 20)) {
      return { kind: "baffle-move" };
    }
  }

  return null;
}

export function hitTestPedestal(vp: StageViewport, cx: number, cy: number): PedestalSpec | null {
  for (const ped of PEDESTALS) {
    const left = worldToCanvas(vp, ped.x - ped.plinthWidth * 0.55, ped.plinthHeight + 0.86);
    const right = worldToCanvas(vp, ped.x + ped.plinthWidth * 0.55, 0);
    if (cx >= left.x && cx <= right.x && cy >= left.y && cy <= right.y) {
      return ped;
    }
  }
  return null;
}

function rayRoomDistance(ox: number, oy: number, dx: number, dy: number): number {
  let minT = 14;
  if (dx > 1e-6) minT = Math.min(minT, (ROOM.maxX - ox) / dx);
  else if (dx < -1e-6) minT = Math.min(minT, (ROOM.minX - ox) / dx);
  if (dy > 1e-6) minT = Math.min(minT, (ROOM.maxY - oy) / dy);
  else if (dy < -1e-6) minT = Math.min(minT, (ROOM.minY - oy) / dy);
  return Math.max(0.05, minT);
}

function raySegmentDistance(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  ends: BaffleEndpoints,
): number | null {
  const sx = ends.bx - ends.ax;
  const sy = ends.by - ends.ay;
  const denom = dx * sy - dy * sx;
  if (Math.abs(denom) < 1e-8) return null;
  const qpx = ends.ax - ox;
  const qpy = ends.ay - oy;
  const t = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * dy - qpy * dx) / denom;
  if (t > 0.05 && u >= 0 && u <= 1) return t;
  return null;
}

export class GalleryRenderer {
  private readonly lightmapCanvas: HTMLCanvasElement;
  private readonly lightmapCtx: CanvasRenderingContext2D;
  private lightmapImage: ImageData | null = null;

  constructor() {
    this.lightmapCanvas = document.createElement("canvas");
    const ctx = this.lightmapCanvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas context unavailable");
    this.lightmapCtx = ctx;
  }

  render(
    ctx: CanvasRenderingContext2D,
    vp: StageViewport,
    solution: PhotometricFieldSolution,
    params: SceneParams,
    hoverTarget: DragTarget | null,
    activeTarget: DragTarget | null,
    hoveredPedestalId: string | null,
  ): void {
    ctx.save();

    // 1. Deep obsidian outer studio frame
    ctx.fillStyle = "#080a0f";
    ctx.fillRect(0, 0, vp.width, vp.height);

    // 2. Back architectural gallery wall + CandyMotion bilinear photometric lightmap
    this.drawWallLightmap(ctx, vp, solution);

    // 3. Architectural wall bay seams, recessed molding, and subtle ceiling cornice
    this.drawArchitecturalRoom(ctx, vp);

    // 4. Volumetric light cones + mirror reflection beams + tinted glass filtered beams
    this.drawVolumetricBeams(ctx, vp, solution, params);

    // 5. 3D-perspective reflective obsidian floor driven by reflectBand & sumIrradiance
    this.drawReflectiveFloor(ctx, vp, solution);

    // 6. Three architectural gallery pedestals & sculptures with per-face CandyMotion lighting
    this.drawPedestals(ctx, vp, solution, params, hoveredPedestalId);

    // 7. Movable optical baffle / shutter
    this.drawOpticalBaffle(ctx, vp, solution, params, hoverTarget, activeTarget);

    // 8. Ceiling lighting track, golden photometric candela webs, cylindrical fixtures, aim handles
    this.drawCeilingTrackAndFixtures(ctx, vp, solution, params, hoverTarget, activeTarget);

    ctx.restore();
  }

  private drawWallLightmap(
    ctx: CanvasRenderingContext2D,
    vp: StageViewport,
    solution: PhotometricFieldSolution,
  ): void {
    if (
      this.lightmapCanvas.width !== solution.gridCols ||
      this.lightmapCanvas.height !== solution.gridRows
    ) {
      this.lightmapCanvas.width = solution.gridCols;
      this.lightmapCanvas.height = solution.gridRows;
      this.lightmapImage = this.lightmapCtx.createImageData(solution.gridCols, solution.gridRows);
    }
    if (!this.lightmapImage) {
      this.lightmapImage = this.lightmapCtx.createImageData(solution.gridCols, solution.gridRows);
    }
    this.lightmapImage.data.set(solution.wallPixels);
    this.lightmapCtx.putImageData(this.lightmapImage, 0, 0);

    ctx.save();
    ctx.beginPath();
    ctx.rect(vp.wallLeft, vp.wallTop, vp.wallWidth, vp.wallHeight);
    ctx.clip();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(
      this.lightmapCanvas,
      vp.wallLeft,
      vp.wallTop,
      vp.wallWidth,
      vp.wallHeight,
    );

    // Subtle dark architectural vignette toward ceiling corners
    const vig = ctx.createRadialGradient(
      vp.wallLeft + vp.wallWidth * 0.5,
      vp.wallTop + vp.wallHeight * 0.48,
      vp.wallWidth * 0.24,
      vp.wallLeft + vp.wallWidth * 0.5,
      vp.wallTop + vp.wallHeight * 0.5,
      vp.wallWidth * 0.72,
    );
    vig.addColorStop(0, "rgba(0, 0, 0, 0)");
    vig.addColorStop(1, "rgba(4, 6, 11, 0.44)");
    ctx.fillStyle = vig;
    ctx.fillRect(vp.wallLeft, vp.wallTop, vp.wallWidth, vp.wallHeight);
    ctx.restore();
  }

  private drawArchitecturalRoom(ctx: CanvasRenderingContext2D, vp: StageViewport): void {
    const floorY = vp.wallTop + vp.wallHeight;
    ctx.save();

    // Subtle vertical gallery wall panel seams across the architectural bays
    for (const bay of [-4.2, -1.9, 0.8, 3.5]) {
      const p = worldToCanvas(vp, bay, 0);
      ctx.strokeStyle = "rgba(0, 0, 0, 0.34)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(p.x, vp.wallTop);
      ctx.lineTo(p.x, floorY);
      ctx.stroke();

      ctx.strokeStyle = "rgba(255, 255, 255, 0.03)";
      ctx.beginPath();
      ctx.moveTo(p.x + 1, vp.wallTop);
      ctx.lineTo(p.x + 1, floorY);
      ctx.stroke();
    }

    // Horizontal architectural shadow reveal line (datum at y = 3.1m)
    const datum = worldToCanvas(vp, 0, 3.15);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.025)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(vp.wallLeft, datum.y);
    ctx.lineTo(vp.wallLeft + vp.wallWidth, datum.y);
    ctx.stroke();

    // Dark recessed shadow baseboard at wall-floor junction
    const skirtH = Math.max(4, vp.pxPerMeter * 0.09);
    ctx.fillStyle = "rgba(5, 7, 12, 0.78)";
    ctx.fillRect(vp.wallLeft, floorY - skirtH, vp.wallWidth, skirtH);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.07)";
    ctx.beginPath();
    ctx.moveTo(vp.wallLeft, floorY - skirtH);
    ctx.lineTo(vp.wallLeft + vp.wallWidth, floorY - skirtH);
    ctx.stroke();

    // Subtle dark architectural soffit at ceiling
    const ceilH = Math.max(6, vp.pxPerMeter * 0.16);
    const ceilGrad = ctx.createLinearGradient(0, vp.wallTop, 0, vp.wallTop + ceilH);
    ceilGrad.addColorStop(0, "rgba(4, 6, 10, 0.92)");
    ceilGrad.addColorStop(1, "rgba(4, 6, 10, 0)");
    ctx.fillStyle = ceilGrad;
    ctx.fillRect(vp.wallLeft, vp.wallTop, vp.wallWidth, ceilH);

    // Subtle crisp room side borders
    ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
    ctx.lineWidth = 1;
    ctx.strokeRect(vp.wallLeft + 0.5, vp.wallTop + 0.5, vp.wallWidth - 1, vp.wallHeight);
    ctx.restore();
  }

  private drawVolumetricBeams(
    ctx: CanvasRenderingContext2D,
    vp: StageViewport,
    solution: PhotometricFieldSolution,
    params: SceneParams,
  ): void {
    const ends = solution.baffleEnds;
    const warmTint = encodeLinearToCss(solution.lampTint, 0.16);
    const warmCore = encodeLinearToCss(solution.lampTint, 0.24);
    const warmZero = encodeLinearToCss(solution.lampTint, 0.0);

    ctx.save();
    ctx.beginPath();
    ctx.rect(vp.wallLeft, vp.wallTop, vp.wallWidth, vp.wallHeight);
    ctx.clip();
    ctx.globalCompositeOperation = "screen";

    const raySamples = 42;
    const maxTheta = (params.coneHalfDeg * Math.PI) / 180;

    for (const fixture of solution.fixtures) {
      const ox = fixture.spec.x;
      const oy = ROOM.lampY;
      const originCanvas = worldToCanvas(vp, ox, oy);
      const baseAngle = Math.atan2(fixture.source.forward[1], fixture.source.forward[0]);

      // Build primary volumetric polygon (stops at mirror in Mirror mode)
      const outerPts: { x: number; y: number }[] = [];
      const glassSegments: {
        readonly entryX: number;
        readonly entryY: number;
        readonly exitX: number;
        readonly exitY: number;
      }[] = [];

      for (let i = 0; i <= raySamples; i++) {
        const frac = i / raySamples;
        const theta = -maxTheta + frac * 2 * maxTheta;
        const ang = baseAngle + theta;
        const dx = Math.cos(ang);
        const dy = Math.sin(ang);
        const roomT = rayRoomDistance(ox, oy, dx, dy);
        const baffleT = params.baffle.mode !== "open"
          ? raySegmentDistance(ox, oy, dx, dy, ends)
          : null;

        if (baffleT !== null && baffleT < roomT) {
          if (params.baffle.mode === "mirror") {
            outerPts.push(worldToCanvas(vp, ox + dx * baffleT, oy + dy * baffleT));
          } else {
            // Tinted Glass: direct beam reaches the glass, emerald-cyan beam continues beyond
            outerPts.push(worldToCanvas(vp, ox + dx * baffleT, oy + dy * baffleT));
            glassSegments.push({
              entryX: ox + dx * baffleT,
              entryY: oy + dy * baffleT,
              exitX: ox + dx * roomT,
              exitY: oy + dy * roomT,
            });
          }
        } else {
          outerPts.push(worldToCanvas(vp, ox + dx * roomT, oy + dy * roomT));
        }
      }

      // Draw primary volumetric cone
      const beamGrad = ctx.createRadialGradient(
        originCanvas.x,
        originCanvas.y,
        4,
        originCanvas.x,
        originCanvas.y,
        vp.wallHeight * 0.96,
      );
      beamGrad.addColorStop(0, warmCore);
      beamGrad.addColorStop(0.28, warmTint);
      beamGrad.addColorStop(1, warmZero);

      ctx.beginPath();
      ctx.moveTo(originCanvas.x, originCanvas.y);
      for (const p of outerPts) ctx.lineTo(p.x, p.y);
      ctx.closePath();
      ctx.fillStyle = beamGrad;
      ctx.fill();

      // Subtle crisp optical edge rays on the outer cone boundary
      const firstPt = outerPts[0];
      const lastPt = outerPts[outerPts.length - 1];
      if (firstPt && lastPt) {
        ctx.strokeStyle = encodeLinearToCss(solution.lampTint, 0.14);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(originCanvas.x, originCanvas.y);
        ctx.lineTo(firstPt.x, firstPt.y);
        ctx.moveTo(originCanvas.x, originCanvas.y);
        ctx.lineTo(lastPt.x, lastPt.y);
        ctx.stroke();
      }

      // Draw Beer-Lambert emerald-cyan filtered volumetric band beneath Tinted Glass
      if (glassSegments.length >= 2) {
        const firstSeg = glassSegments[0];
        const lastSeg = glassSegments[glassSegments.length - 1];
        if (firstSeg && lastSeg) {
          const midStart = worldToCanvas(
            vp,
            (firstSeg.entryX + lastSeg.entryX) * 0.5,
            (firstSeg.entryY + lastSeg.entryY) * 0.5,
          );
          const glassGrad = ctx.createRadialGradient(
            midStart.x,
            midStart.y,
            4,
            midStart.x,
            midStart.y,
            vp.wallHeight * 0.72,
          );
          glassGrad.addColorStop(0, "rgba(62, 232, 198, 0.34)");
          glassGrad.addColorStop(0.45, "rgba(38, 196, 178, 0.18)");
          glassGrad.addColorStop(1, "rgba(24, 150, 145, 0)");

          ctx.beginPath();
          const entry0 = worldToCanvas(vp, firstSeg.entryX, firstSeg.entryY);
          ctx.moveTo(entry0.x, entry0.y);
          for (let i = 1; i < glassSegments.length; i++) {
            const seg = glassSegments[i];
            if (!seg) continue;
            const ep = worldToCanvas(vp, seg.entryX, seg.entryY);
            ctx.lineTo(ep.x, ep.y);
          }
          for (let i = glassSegments.length - 1; i >= 0; i--) {
            const seg = glassSegments[i];
            if (!seg) continue;
            const xp = worldToCanvas(vp, seg.exitX, seg.exitY);
            ctx.lineTo(xp.x, xp.y);
          }
          ctx.closePath();
          ctx.fillStyle = glassGrad;
          ctx.fill();
        }
      }
    }

    // Draw Fresnel-reflected secondary beams computed by CandyMotion reflectBand
    for (const bundle of solution.reflectedBundles) {
      const leftOrigin = worldToCanvas(vp, bundle.hitLeftX, bundle.hitLeftY);
      const rightOrigin = worldToCanvas(vp, bundle.hitRightX, bundle.hitRightY);
      const centerOrigin = worldToCanvas(vp, bundle.originX, bundle.originY);
      const reflAngle = Math.atan2(bundle.dirY, bundle.dirX);
      const leftDirX = Math.cos(reflAngle - bundle.spreadRad * 0.45);
      const leftDirY = Math.sin(reflAngle - bundle.spreadRad * 0.45);
      const rightDirX = Math.cos(reflAngle + bundle.spreadRad * 0.45);
      const rightDirY = Math.sin(reflAngle + bundle.spreadRad * 0.45);

      const leftDist = rayRoomDistance(bundle.hitLeftX, bundle.hitLeftY, leftDirX, leftDirY);
      const rightDist = rayRoomDistance(bundle.hitRightX, bundle.hitRightY, rightDirX, rightDirY);
      const leftFar = worldToCanvas(
        vp,
        bundle.hitLeftX + leftDirX * leftDist,
        bundle.hitLeftY + leftDirY * leftDist,
      );
      const rightFar = worldToCanvas(
        vp,
        bundle.hitRightX + rightDirX * rightDist,
        bundle.hitRightY + rightDirY * rightDist,
      );

      const alphaPeak = params.baffle.mode === "mirror"
        ? Math.min(0.42, 0.14 + bundle.reflectance * 0.42)
        : Math.min(0.18, 0.06 + bundle.reflectance * 0.55);

      const reflGrad = ctx.createRadialGradient(
        centerOrigin.x,
        centerOrigin.y,
        4,
        centerOrigin.x,
        centerOrigin.y,
        vp.wallWidth * 0.58,
      );
      reflGrad.addColorStop(0, encodeLinearToCss(solution.lampTint, alphaPeak));
      reflGrad.addColorStop(0.5, encodeLinearToCss(solution.lampTint, alphaPeak * 0.42));
      reflGrad.addColorStop(1, encodeLinearToCss(solution.lampTint, 0));

      ctx.beginPath();
      ctx.moveTo(leftOrigin.x, leftOrigin.y);
      ctx.lineTo(rightOrigin.x, rightOrigin.y);
      ctx.lineTo(rightFar.x, rightFar.y);
      ctx.lineTo(leftFar.x, leftFar.y);
      ctx.closePath();
      ctx.fillStyle = reflGrad;
      ctx.fill();

      // Subtle central reflected ray indicator for Mirror mode
      if (params.baffle.mode === "mirror") {
        const midDist = rayRoomDistance(bundle.originX, bundle.originY, bundle.dirX, bundle.dirY);
        const midFar = worldToCanvas(
          vp,
          bundle.originX + bundle.dirX * Math.min(midDist, 3.6),
          bundle.originY + bundle.dirY * Math.min(midDist, 3.6),
        );
        ctx.strokeStyle = encodeLinearToCss(solution.lampTint, 0.24);
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 5]);
        ctx.beginPath();
        ctx.moveTo(centerOrigin.x, centerOrigin.y);
        ctx.lineTo(midFar.x, midFar.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    ctx.restore();
  }

  private drawReflectiveFloor(
    ctx: CanvasRenderingContext2D,
    vp: StageViewport,
    solution: PhotometricFieldSolution,
  ): void {
    const floorTop = vp.wallTop + vp.wallHeight;
    const floorH = vp.floorBottom - floorTop;
    const expandX = Math.min(vp.wallLeft - 4, vp.wallWidth * 0.085);

    ctx.save();
    // Perspective obsidian gallery floor polygon
    ctx.beginPath();
    ctx.moveTo(vp.wallLeft, floorTop);
    ctx.lineTo(vp.wallLeft + vp.wallWidth, floorTop);
    ctx.lineTo(vp.wallLeft + vp.wallWidth + expandX, vp.floorBottom);
    ctx.lineTo(vp.wallLeft - expandX, vp.floorBottom);
    ctx.closePath();
    ctx.clip();

    // Base dark slate floor gradient
    const baseGrad = ctx.createLinearGradient(0, floorTop, 0, vp.floorBottom);
    baseGrad.addColorStop(0, "#0b0e16");
    baseGrad.addColorStop(0.55, "#0d111a");
    baseGrad.addColorStop(1, "#07090e");
    ctx.fillStyle = baseGrad;
    ctx.fillRect(vp.wallLeft - expandX, floorTop, vp.wallWidth + expandX * 2, floorH);

    // Smooth continuous floor irradiance wash & Fresnel specular sheen
    // using horizontal gradients built from CandyMotion's floorSamples (zero strip banding).
    const samples = solution.floorSamples;
    const count = samples.length;
    if (count >= 2) {
      const spanLeft = vp.wallLeft - expandX * 0.35;
      const spanRight = vp.wallLeft + vp.wallWidth + expandX * 0.35;

      const diffuseGrad = ctx.createLinearGradient(spanLeft, 0, spanRight, 0);
      const specGrad = ctx.createLinearGradient(spanLeft, 0, spanRight, 0);
      for (let i = 0; i < count; i++) {
        const sample = samples[i];
        if (!sample) continue;
        const stop = i / (count - 1);
        diffuseGrad.addColorStop(stop, encodeLinearToCss(sample.rgb, 0.96));
        specGrad.addColorStop(stop, encodeLinearToCss(sample.specularRgb, 0.44));
      }

      // Layer diffuse wash with vertical perspective depth attenuation
      ctx.fillStyle = diffuseGrad;
      ctx.fillRect(vp.wallLeft - expandX, floorTop, vp.wallWidth + expandX * 2, floorH);

      // Layer Fresnel specular reflection sheen in additive screen blend
      ctx.save();
      ctx.globalCompositeOperation = "screen";
      ctx.fillStyle = specGrad;
      ctx.fillRect(vp.wallLeft - expandX, floorTop, vp.wallWidth + expandX * 2, floorH * 0.8);
      ctx.restore();

      // Smooth front-edge obsidian vignette so floor light fades organically toward viewer
      const depthFade = ctx.createLinearGradient(0, floorTop, 0, vp.floorBottom);
      depthFade.addColorStop(0, "rgba(6, 8, 13, 0.04)");
      depthFade.addColorStop(0.58, "rgba(6, 8, 13, 0.46)");
      depthFade.addColorStop(1, "rgba(5, 7, 11, 0.94)");
      ctx.fillStyle = depthFade;
      ctx.fillRect(vp.wallLeft - expandX, floorTop, vp.wallWidth + expandX * 2, floorH);
    }

    // Subtle converging architectural stone tile lines
    ctx.strokeStyle = "rgba(255, 255, 255, 0.045)";
    ctx.lineWidth = 1;
    const tileCols = 8;
    for (let i = 1; i < tileCols; i++) {
      const u = i / tileCols;
      const topX = vp.wallLeft + u * vp.wallWidth;
      const botX = vp.wallLeft - expandX + u * (vp.wallWidth + expandX * 2);
      ctx.beginPath();
      ctx.moveTo(topX, floorTop);
      ctx.lineTo(botX, vp.floorBottom);
      ctx.stroke();
    }
    for (const frac of [0.28, 0.62]) {
      const y = floorTop + floorH * frac;
      ctx.beginPath();
      ctx.moveTo(vp.wallLeft - expandX, y);
      ctx.lineTo(vp.wallLeft + vp.wallWidth + expandX, y);
      ctx.stroke();
    }

    // Soft mirrored reflections of the 3 pedestals on the polished floor
    for (const ped of PEDESTALS) {
      const lighting = solution.pedestals.get(ped.id);
      if (!lighting) continue;
      const cx = worldToCanvas(vp, ped.x, 0).x;
      const pw = ped.plinthWidth * vp.pxPerMeter;
      const reflGrad = ctx.createLinearGradient(0, floorTop, 0, floorTop + floorH * 0.68);
      reflGrad.addColorStop(0, encodeLinearToCss(lighting.frontRgb, 0.24));
      reflGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = reflGrad;
      ctx.fillRect(cx - pw * 0.48, floorTop + 2, pw * 0.96, floorH * 0.65);

      // Crisp contact shadow immediately under plinth base
      const shadowGrad = ctx.createRadialGradient(cx, floorTop + 3, 2, cx, floorTop + 3, pw * 0.66);
      shadowGrad.addColorStop(0, "rgba(0, 0, 0, 0.78)");
      shadowGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = shadowGrad;
      ctx.fillRect(cx - pw * 0.7, floorTop - 2, pw * 1.4, 14);
    }

    ctx.restore();

    // Subtle crisp floor horizon edge
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(vp.wallLeft, floorTop + 0.5);
    ctx.lineTo(vp.wallLeft + vp.wallWidth, floorTop + 0.5);
    ctx.stroke();
    ctx.restore();
  }

  private drawPedestals(
    ctx: CanvasRenderingContext2D,
    vp: StageViewport,
    solution: PhotometricFieldSolution,
    params: SceneParams,
    hoveredPedestalId: string | null,
  ): void {
    const floorY = vp.wallTop + vp.wallHeight;

    for (const ped of PEDESTALS) {
      const lit = solution.pedestals.get(ped.id);
      if (!lit) continue;
      const base = worldToCanvas(vp, ped.x, 0);
      const pw = ped.plinthWidth * vp.pxPerMeter;
      const ph = ped.plinthHeight * vp.pxPerMeter;
      const topY = floorY - ph;
      const bevel = Math.max(4, pw * 0.09);

      ctx.save();
      // Plinth front face gradient shaded from leftRgb -> frontRgb -> rightRgb
      const faceGrad = ctx.createLinearGradient(base.x - pw * 0.5, topY, base.x + pw * 0.5, floorY);
      faceGrad.addColorStop(0, encodeLinearToCss(lit.leftRgb, 1));
      faceGrad.addColorStop(0.5, encodeLinearToCss(lit.frontRgb, 1));
      faceGrad.addColorStop(1, encodeLinearToCss(lit.rightRgb, 1));

      ctx.fillStyle = "#11151f";
      ctx.fillRect(base.x - pw * 0.5, topY, pw, ph);
      ctx.fillStyle = faceGrad;
      ctx.fillRect(base.x - pw * 0.5, topY, pw, ph);

      // Plinth dark architectural recess reveal at top edge
      const topGrad = ctx.createLinearGradient(base.x - pw * 0.5, topY, base.x + pw * 0.5, topY);
      topGrad.addColorStop(0, encodeLinearToCss(lit.leftRgb, 0.92));
      topGrad.addColorStop(0.5, encodeLinearToCss(lit.topRgb, 1));
      topGrad.addColorStop(1, encodeLinearToCss(lit.rightRgb, 0.92));
      ctx.fillStyle = topGrad;
      ctx.beginPath();
      ctx.moveTo(base.x - pw * 0.5, topY);
      ctx.lineTo(base.x + pw * 0.5, topY);
      ctx.lineTo(base.x + pw * 0.45, topY - bevel);
      ctx.lineTo(base.x - pw * 0.45, topY - bevel);
      ctx.closePath();
      ctx.fill();

      // Subtle architectural plinth outline & top rim highlight
      ctx.strokeStyle = "rgba(255, 255, 255, 0.09)";
      ctx.lineWidth = 1;
      ctx.strokeRect(base.x - pw * 0.5 + 0.5, topY + 0.5, pw - 1, ph - 1);
      ctx.strokeStyle = encodeLinearToCss(lit.topRgb, 0.55);
      ctx.beginPath();
      ctx.moveTo(base.x - pw * 0.5, topY + 0.5);
      ctx.lineTo(base.x + pw * 0.5, topY + 0.5);
      ctx.stroke();

      // Sculpture atop each plinth
      const plinthSurfaceY = topY - bevel * 0.65;
      if (ped.sculptureKind === "sphere") {
        const radius = 0.42 * vp.pxPerMeter;
        const scY = plinthSurfaceY - radius + 2;

        // Contact shadow beneath sphere
        const contact = ctx.createRadialGradient(base.x, plinthSurfaceY, 1, base.x, plinthSurfaceY, radius * 0.85);
        contact.addColorStop(0, "rgba(0, 0, 0, 0.72)");
        contact.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = contact;
        ctx.fillRect(base.x - radius, plinthSurfaceY - 4, radius * 2, 10);

        // Brushed titanium sphere shaded from CandyMotion's real peak light direction & reflectBand
        const hiX = base.x + Math.cos(lit.specularPeakAngle) * radius * 0.36;
        const hiY = scY - Math.sin(lit.specularPeakAngle) * radius * 0.36;
        const sphereGrad = ctx.createRadialGradient(hiX, hiY, radius * 0.06, base.x, scY, radius * 1.05);
        sphereGrad.addColorStop(0, encodeLinearToCss(lit.topRgb, 1));
        sphereGrad.addColorStop(0.45, encodeLinearToCss(lit.frontRgb, 1));
        sphereGrad.addColorStop(0.85, "#111622");
        sphereGrad.addColorStop(1, "#080b12");

        ctx.beginPath();
        ctx.arc(base.x, scY, radius, 0, Math.PI * 2);
        ctx.fillStyle = sphereGrad;
        ctx.fill();

        // Fresnel specular rim highlight from reflectBand
        ctx.save();
        ctx.globalCompositeOperation = "screen";
        const specSpot = ctx.createRadialGradient(hiX, hiY, 1, hiX, hiY, radius * 0.56);
        specSpot.addColorStop(0, encodeLinearToCss(lit.specularRgb, 0.92));
        specSpot.addColorStop(0.45, encodeLinearToCss(lit.specularRgb, 0.32));
        specSpot.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.beginPath();
        ctx.arc(base.x, scY, radius, 0, Math.PI * 2);
        ctx.fillStyle = specSpot;
        ctx.fill();
        ctx.restore();

        ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(base.x, scY, radius, 0, Math.PI * 2);
        ctx.stroke();
      } else if (ped.sculptureKind === "arch") {
        // Sculpted Limestone Arch monolith
        const aw = pw * 0.72;
        const ah = 0.78 * vp.pxPerMeter;
        const ax = base.x - aw * 0.5;
        const ay = plinthSurfaceY - ah;
        const archGrad = ctx.createLinearGradient(ax, ay, ax + aw, ay + ah);
        archGrad.addColorStop(0, encodeLinearToCss(lit.leftRgb, 1));
        archGrad.addColorStop(0.42, encodeLinearToCss(lit.topRgb, 1));
        archGrad.addColorStop(1, encodeLinearToCss(lit.rightRgb, 1));

        ctx.beginPath();
        ctx.moveTo(ax, plinthSurfaceY);
        ctx.lineTo(ax, ay + aw * 0.5);
        ctx.arc(base.x, ay + aw * 0.5, aw * 0.5, Math.PI, 0, false);
        ctx.lineTo(ax + aw, plinthSurfaceY);
        ctx.closePath();
        ctx.fillStyle = "#141821";
        ctx.fill();
        ctx.fillStyle = archGrad;
        ctx.fill();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
        ctx.stroke();

        // Recessed inner dark arch portal
        const iw = aw * 0.48;
        const ih = ah * 0.62;
        ctx.beginPath();
        ctx.moveTo(base.x - iw * 0.5, plinthSurfaceY);
        ctx.lineTo(base.x - iw * 0.5, plinthSurfaceY - ih + iw * 0.5);
        ctx.arc(base.x, plinthSurfaceY - ih + iw * 0.5, iw * 0.5, Math.PI, 0, false);
        ctx.lineTo(base.x + iw * 0.5, plinthSurfaceY);
        ctx.closePath();
        ctx.fillStyle = "rgba(6, 8, 13, 0.88)";
        ctx.fill();
        ctx.strokeStyle = encodeLinearToCss(lit.topRgb, 0.35);
        ctx.stroke();
      } else {
        // Fluted Travertine Architectural Column
        const cw = pw * 0.56;
        const ch = 0.82 * vp.pxPerMeter;
        const cxLeft = base.x - cw * 0.5;
        const cyTop = plinthSurfaceY - ch;
        const flutes = 5;
        const fluteW = cw / flutes;

        for (let f = 0; f < flutes; f++) {
          const u = (f + 0.5) / flutes;
          const fx = cxLeft + f * fluteW;
          const fGrad = ctx.createLinearGradient(fx, cyTop, fx + fluteW, cyTop);
          const leftColor = u < 0.5 ? encodeLinearToCss(lit.leftRgb, 0.95) : encodeLinearToCss(lit.frontRgb, 0.9);
          const rightColor = u < 0.5 ? encodeLinearToCss(lit.frontRgb, 0.88) : encodeLinearToCss(lit.rightRgb, 0.95);
          fGrad.addColorStop(0, leftColor);
          fGrad.addColorStop(0.5, "rgba(10, 13, 20, 0.55)");
          fGrad.addColorStop(1, rightColor);
          ctx.fillStyle = "#141821";
          ctx.fillRect(fx, cyTop, fluteW + 0.5, ch);
          ctx.fillStyle = fGrad;
          ctx.fillRect(fx, cyTop, fluteW + 0.5, ch);
        }

        // Column capital cap
        ctx.fillStyle = encodeLinearToCss(lit.topRgb, 1);
        ctx.fillRect(cxLeft - 3, cyTop - 4, cw + 6, 5);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
        ctx.strokeRect(cxLeft + 0.5, cyTop + 0.5, cw - 1, ch - 1);
      }

      // Selection / hover hairline indicator below plinth base
      const isSelected = params.selectedPedestalId === ped.id;
      const isHovered = hoveredPedestalId === ped.id;
      if (isSelected || isHovered) {
        ctx.strokeStyle = isSelected ? "rgba(245, 196, 94, 0.92)" : "rgba(245, 196, 94, 0.45)";
        ctx.lineWidth = isSelected ? 2 : 1.25;
        ctx.beginPath();
        ctx.moveTo(base.x - pw * 0.42, floorY + 7);
        ctx.lineTo(base.x + pw * 0.42, floorY + 7);
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  private drawOpticalBaffle(
    ctx: CanvasRenderingContext2D,
    vp: StageViewport,
    solution: PhotometricFieldSolution,
    params: SceneParams,
    hoverTarget: DragTarget | null,
    activeTarget: DragTarget | null,
  ): void {
    const ends = solution.baffleEnds;
    const pA = worldToCanvas(vp, ends.ax, ends.ay);
    const pB = worldToCanvas(vp, ends.bx, ends.by);
    const dx = pB.x - pA.x;
    const dy = pB.y - pA.y;
    const len = Math.hypot(dx, dy) || 1;
    const angle = Math.atan2(dy, dx);
    const midX = (pA.x + pB.x) * 0.5;
    const midY = (pA.y + pB.y) * 0.5;

    const isMoving = activeTarget?.kind === "baffle-move" || hoverTarget?.kind === "baffle-move";
    const isRotA =
      (activeTarget?.kind === "baffle-rotate" && activeTarget.end === "a") ||
      (hoverTarget?.kind === "baffle-rotate" && hoverTarget.end === "a");
    const isRotB =
      (activeTarget?.kind === "baffle-rotate" && activeTarget.end === "b") ||
      (hoverTarget?.kind === "baffle-rotate" && hoverTarget.end === "b");

    ctx.save();
    ctx.translate(midX, midY);
    ctx.rotate(angle);

    const halfL = len * 0.5;
    const thick = params.baffle.mode === "glass" ? 13 : 10;

    if (params.baffle.mode === "open") {
      // Retracted open-shutter architectural mounting outline
      ctx.strokeStyle = isMoving ? "rgba(245, 196, 94, 0.72)" : "rgba(180, 195, 220, 0.34)";
      ctx.lineWidth = 1.4;
      ctx.setLineDash([6, 6]);
      ctx.strokeRect(-halfL, -thick * 0.45, len, thick * 0.9);
      ctx.setLineDash([]);
    } else if (params.baffle.mode === "mirror") {
      // Mirror body: precision dark anodized backing + razor-bright silvered reflective face
      ctx.fillStyle = "#161b26";
      ctx.strokeStyle = isMoving ? "rgba(245, 196, 94, 0.85)" : "rgba(210, 222, 240, 0.42)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(-halfL, -thick * 0.5, len, thick, 3);
      ctx.fill();
      ctx.stroke();

      // Luminous reflective front surface (upper edge in local coords -> -thick/2)
      const faceGrad = ctx.createLinearGradient(-halfL, 0, halfL, 0);
      faceGrad.addColorStop(0, "rgba(220, 232, 250, 0.45)");
      faceGrad.addColorStop(0.5, "rgba(255, 248, 228, 0.98)");
      faceGrad.addColorStop(1, "rgba(220, 232, 250, 0.45)");
      ctx.strokeStyle = faceGrad;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(-halfL + 3, -thick * 0.5 + 1);
      ctx.lineTo(halfL - 3, -thick * 0.5 + 1);
      ctx.stroke();

      // Subtle center grip ribs
      ctx.strokeStyle = "rgba(255, 255, 255, 0.25)";
      ctx.lineWidth = 1;
      for (const gx of [-8, 0, 8]) {
        ctx.beginPath();
        ctx.moveTo(gx, -2);
        ctx.lineTo(gx, 3);
        ctx.stroke();
      }
    } else {
      // Tinted Dichromatic Optical Glass Slab
      const glassGrad = ctx.createLinearGradient(-halfL, -thick * 0.5, halfL, thick * 0.5);
      glassGrad.addColorStop(0, "rgba(38, 196, 178, 0.32)");
      glassGrad.addColorStop(0.45, "rgba(100, 238, 212, 0.54)");
      glassGrad.addColorStop(1, "rgba(24, 158, 150, 0.34)");
      ctx.fillStyle = glassGrad;
      ctx.strokeStyle = isMoving ? "#9bf5e5" : "rgba(116, 244, 214, 0.85)";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(-halfL, -thick * 0.5, len, thick, 3);
      ctx.fill();
      ctx.stroke();

      // Internal diagonal glass specular highlights
      ctx.strokeStyle = "rgba(220, 255, 248, 0.42)";
      ctx.lineWidth = 1;
      for (const gx of [-halfL * 0.45, 0, halfL * 0.42]) {
        ctx.beginPath();
        ctx.moveTo(gx - 6, -thick * 0.42);
        ctx.lineTo(gx + 6, thick * 0.42);
        ctx.stroke();
      }
    }

    // Compact architectural tag pill centered cleanly above the baffle
    const modeTag =
      params.baffle.mode === "mirror"
        ? "MIRROR"
        : params.baffle.mode === "glass"
          ? "TINTED GLASS"
          : "SHUTTER OPEN";
    ctx.font = '600 9px "SFMono-Regular", ui-monospace, Menlo, Consolas, monospace';
    const textW = ctx.measureText(modeTag).width;
    const pillW = textW + 12;
    const pillH = 15;
    const pillY = -(thick * 0.5 + pillH + 6);
    ctx.fillStyle = "rgba(8, 11, 18, 0.72)";
    ctx.strokeStyle =
      params.baffle.mode === "glass"
        ? "rgba(108, 232, 212, 0.35)"
        : "rgba(255, 255, 255, 0.12)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(-pillW * 0.5, pillY, pillW, pillH, 4);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle =
      params.baffle.mode === "glass"
        ? "rgba(136, 246, 224, 0.94)"
        : "rgba(226, 232, 244, 0.84)";
    ctx.fillText(modeTag, 0, pillY + pillH * 0.5 + 0.5);

    ctx.restore();

    // Tactile brass rotation handles at ends A and B
    const drawKnob = (pt: { x: number; y: number }, active: boolean) => {
      ctx.save();
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, active ? 7.5 : 5.8, 0, Math.PI * 2);
      ctx.fillStyle = active ? "#f5c45e" : "#181f2e";
      ctx.fill();
      ctx.strokeStyle = active ? "#fff2cc" : "rgba(245, 196, 94, 0.82)";
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.restore();
    };
    drawKnob(pA, isRotA);
    drawKnob(pB, isRotB);
  }

  private drawCeilingTrackAndFixtures(
    ctx: CanvasRenderingContext2D,
    vp: StageViewport,
    solution: PhotometricFieldSolution,
    params: SceneParams,
    hoverTarget: DragTarget | null,
    activeTarget: DragTarget | null,
  ): void {
    const railLeft = worldToCanvas(vp, -4.95, ROOM.railY);
    const railRight = worldToCanvas(vp, 4.95, ROOM.railY);
    const ceilTop = vp.wallTop;

    ctx.save();
    // Stanchions connecting ceiling to track rail
    ctx.strokeStyle = "#262d3d";
    ctx.lineWidth = 3;
    for (const sx of [-4.0, -0.45, 3.1]) {
      const p = worldToCanvas(vp, sx, ROOM.railY);
      ctx.beginPath();
      ctx.moveTo(p.x, ceilTop);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
    }

    // Anodized matte-black ceiling lighting track rail
    ctx.fillStyle = "#161b27";
    ctx.fillRect(railLeft.x, railLeft.y - 4.5, railRight.x - railLeft.x, 9);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(railLeft.x, railLeft.y - 4.5);
    ctx.lineTo(railRight.x, railRight.y - 4.5);
    ctx.stroke();
    ctx.strokeStyle = "rgba(0, 0, 0, 0.65)";
    ctx.beginPath();
    ctx.moveTo(railLeft.x, railLeft.y + 4.5);
    ctx.lineTo(railRight.x, railRight.y + 4.5);
    ctx.stroke();
    ctx.restore();

    // Draw each fixture's golden photometric candela web, housing, and aim handle
    for (let i = 0; i < solution.fixtures.length; i++) {
      const fixture = solution.fixtures[i];
      if (!fixture) continue;

      const isPosActive =
        (activeTarget?.kind === "fixture-pos" && activeTarget.index === i) ||
        (hoverTarget?.kind === "fixture-pos" && hoverTarget.index === i);
      const isAimActive =
        (activeTarget?.kind === "fixture-aim" && activeTarget.index === i) ||
        (hoverTarget?.kind === "fixture-aim" && hoverTarget.index === i);

      // 1. Toggleable Golden Photometric Candela Web (direct Three.js IES counterpart)
      if (params.showWeb && fixture.webPolygon.length > 2) {
        this.drawPhotometricWeb(ctx, vp, fixture);
      }

      // 2. Aim sightline + interactive aim target ring
      const head = worldToCanvas(vp, fixture.spec.x, ROOM.lampY);
      const handleWorld = aimHandleWorldPos(fixture);
      const handle = worldToCanvas(vp, handleWorld.x, handleWorld.y);

      ctx.save();
      ctx.strokeStyle = isAimActive ? "rgba(245, 196, 94, 0.78)" : "rgba(245, 196, 94, 0.28)";
      ctx.lineWidth = isAimActive ? 1.4 : 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(head.x, head.y);
      ctx.lineTo(handle.x, handle.y);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.arc(handle.x, handle.y, isAimActive ? 8.5 : 6.5, 0, Math.PI * 2);
      ctx.fillStyle = isAimActive ? "rgba(245, 196, 94, 0.24)" : "rgba(11, 15, 24, 0.68)";
      ctx.fill();
      ctx.strokeStyle = isAimActive ? "#ffe39c" : "rgba(245, 196, 94, 0.74)";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(handle.x, handle.y, 2, 0, Math.PI * 2);
      ctx.fillStyle = "#f5c45e";
      ctx.fill();
      ctx.restore();

      // 3. Articulated Cylindrical Architectural Fixture Body
      const railPt = worldToCanvas(vp, fixture.spec.x, ROOM.railY);
      const bodyAngle = Math.atan2(-fixture.source.forward[1], fixture.source.forward[0]) - Math.PI / 2;

      ctx.save();
      // Rail carriage block
      ctx.fillStyle = isPosActive ? "#2a3348" : "#1c2231";
      ctx.strokeStyle = isPosActive ? "rgba(245, 196, 94, 0.9)" : "rgba(255, 255, 255, 0.16)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(railPt.x - 13, railPt.y - 6, 26, 12, 3);
      ctx.fill();
      ctx.stroke();

      // Yoke stem
      ctx.strokeStyle = "#313b50";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(railPt.x, railPt.y + 6);
      ctx.lineTo(head.x, head.y);
      ctx.stroke();

      // Swivelled lamp barrel
      ctx.translate(head.x, head.y);
      ctx.rotate(bodyAngle);

      const isStrip = solution.profile.lampKind === "strip";
      const barrelW = isStrip ? 36 : 20;
      const barrelH = isStrip ? 18 : 26;

      const barrelGrad = ctx.createLinearGradient(-barrelW * 0.5, 0, barrelW * 0.5, 0);
      barrelGrad.addColorStop(0, "#121722");
      barrelGrad.addColorStop(0.35, "#2b3345");
      barrelGrad.addColorStop(0.75, "#191f2d");
      barrelGrad.addColorStop(1, "#0d1119");

      ctx.fillStyle = barrelGrad;
      ctx.strokeStyle = isPosActive ? "#f5c45e" : "rgba(255, 255, 255, 0.18)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(-barrelW * 0.5, -barrelH * 0.55, barrelW, barrelH, 4);
      ctx.fill();
      ctx.stroke();

      // Glowing optical lens aperture(s)
      const lensColor = encodeLinearToCss(solution.lampTint, 1);
      ctx.shadowColor = lensColor;
      ctx.shadowBlur = 12;
      ctx.fillStyle = lensColor;
      if (isStrip) {
        for (const lx of [-10, 0, 10]) {
          ctx.beginPath();
          ctx.roundRect(lx - 3.5, barrelH * 0.45 - 3, 7, 3.6, 1.5);
          ctx.fill();
        }
      } else {
        ctx.beginPath();
        ctx.ellipse(0, barrelH * 0.45 - 1, barrelW * 0.36, 3.2, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.shadowBlur = 0;
      ctx.restore();
    }
  }

  private drawPhotometricWeb(
    ctx: CanvasRenderingContext2D,
    vp: StageViewport,
    fixture: CompiledFixture,
  ): void {
    const origin = worldToCanvas(vp, fixture.spec.x, ROOM.lampY);
    const baseAngle = Math.atan2(-fixture.source.forward[1], fixture.source.forward[0]);
    const maxR = 0.96 * vp.pxPerMeter;

    ctx.save();
    // Concentric polar candela reference arcs (33%, 66%, 100%)
    ctx.strokeStyle = "rgba(245, 196, 94, 0.16)";
    ctx.lineWidth = 0.85;
    for (const frac of [0.35, 0.68, 1.0]) {
      ctx.beginPath();
      ctx.arc(origin.x, origin.y, maxR * frac, baseAngle - 1.15, baseAngle + 1.15);
      ctx.stroke();
    }

    // Radial candela meridian spokes sampled from webPolygon
    ctx.strokeStyle = "rgba(245, 196, 94, 0.2)";
    ctx.lineWidth = 0.75;
    for (let i = 0; i < fixture.webPolygon.length; i += 8) {
      const pt = fixture.webPolygon[i];
      if (!pt || pt.gain <= 0.02) continue;
      const c = worldToCanvas(vp, pt.x, pt.y);
      ctx.beginPath();
      ctx.moveTo(origin.x, origin.y);
      ctx.lineTo(c.x, c.y);
      ctx.stroke();
    }

    // Luminous golden candela envelope polygon
    ctx.beginPath();
    ctx.moveTo(origin.x, origin.y);
    for (const pt of fixture.webPolygon) {
      const c = worldToCanvas(vp, pt.x, pt.y);
      ctx.lineTo(c.x, c.y);
    }
    ctx.closePath();
    ctx.fillStyle = "rgba(245, 196, 94, 0.09)";
    ctx.fill();
    ctx.strokeStyle = "rgba(245, 196, 94, 0.78)";
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();
  }
}
