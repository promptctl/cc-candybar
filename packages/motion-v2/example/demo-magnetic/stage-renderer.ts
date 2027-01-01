import {
  COIL_CORE_RADIUS,
  PROBE_CORE_RADIUS,
  WORLD_BOUNDS,
  sampleFluxAt,
  type CoilReading,
  type CoilState,
  type FluxSample,
  type MagneticFieldSnapshot,
  type ProbeReading,
  type ProbeState,
} from "./field-engine.js";

export interface LayerVisibility {
  streamlines: boolean;
  compassGrid: boolean;
  fluxHeatmap: boolean;
  inducedProbes: boolean;
}

export interface HoverTarget {
  readonly kind: "coil" | "rotate" | "probe" | "remove";
  readonly index: number;
}

export interface CursorReadout {
  readonly worldX: number;
  readonly worldY: number;
  readonly flux: FluxSample;
  readonly hoverProbe?: ProbeReading;
  readonly hoverCoil?: CoilReading;
}

interface StreamVertex {
  readonly x: number;
  readonly y: number;
  readonly mag: number;
  readonly dist: number;
}

interface Streamline {
  readonly vertices: readonly StreamVertex[];
  readonly totalLength: number;
  readonly seedPhase: number;
}

interface CompassCell {
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly mag: number;
}

interface RGB {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

// [LAW:one-source-of-truth] Logarithmic electromagnetic flux palette:
// obsidian null -> deep indigo -> cyan -> warm amber -> incandescent gold-white
const FLUX_STOPS: ReadonlyArray<{ readonly t: number; readonly rgb: RGB }> = [
  { t: 0.0, rgb: { r: 8, g: 13, b: 28 } },
  { t: 0.18, rgb: { r: 22, g: 36, b: 92 } },
  { t: 0.42, rgb: { r: 16, g: 118, b: 178 } },
  { t: 0.65, rgb: { r: 42, g: 218, b: 238 } },
  { t: 0.84, rgb: { r: 248, g: 168, b: 48 } },
  { t: 1.0, rgb: { r: 255, g: 245, b: 214 } },
];

const HEATMAP_COLS = 160;
const HEATMAP_ROWS = 100;
const LOG_MIN = -3.1; // ~0.8 mT
const LOG_MAX = 0.45; // ~2.8 T

export function normalizeLogFlux(magnitude: number): number {
  if (magnitude <= 1e-6) return 0;
  const logMag = Math.log10(magnitude);
  return Math.max(0, Math.min(1, (logMag - LOG_MIN) / (LOG_MAX - LOG_MIN)));
}

function samplePalette(t: number): RGB {
  const clamped = Math.max(0, Math.min(1, t));
  for (let i = 0; i < FLUX_STOPS.length - 1; i++) {
    const a = FLUX_STOPS[i]!;
    const b = FLUX_STOPS[i + 1]!;
    if (clamped <= b.t) {
      const f = b.t > a.t ? (clamped - a.t) / (b.t - a.t) : 0;
      return {
        r: Math.round(a.rgb.r + (b.rgb.r - a.rgb.r) * f),
        g: Math.round(a.rgb.g + (b.rgb.g - a.rgb.g) * f),
        b: Math.round(a.rgb.b + (b.rgb.b - a.rgb.b) * f),
      };
    }
  }
  return FLUX_STOPS[FLUX_STOPS.length - 1]!.rgb;
}

function rgba(rgb: RGB, alpha: number): string {
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`;
}

export interface ViewportTransform {
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  readonly scale: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly visibleHalfW: number;
  readonly visibleHalfH: number;
}

export function computeViewport(
  cssWidth: number,
  cssHeight: number,
  dpr: number,
): ViewportTransform {
  const width = Math.max(1, cssWidth);
  const height = Math.max(1, cssHeight);
  const scaleX = width / (WORLD_BOUNDS.halfWidth * 2);
  const scaleY = height / (WORLD_BOUNDS.halfHeight * 2);
  const scale = Math.min(scaleX, scaleY);
  return {
    width,
    height,
    dpr,
    scale,
    centerX: width * 0.5,
    centerY: height * 0.5,
    visibleHalfW: width / (2 * scale),
    visibleHalfH: height / (2 * scale),
  };
}

export function worldToScreen(
  vp: ViewportTransform,
  wx: number,
  wy: number,
): { x: number; y: number } {
  return {
    x: vp.centerX + wx * vp.scale,
    y: vp.centerY - wy * vp.scale,
  };
}

export function screenToWorld(
  vp: ViewportTransform,
  sx: number,
  sy: number,
): { x: number; y: number } {
  return {
    x: (sx - vp.centerX) / vp.scale,
    y: (vp.centerY - sy) / vp.scale,
  };
}

export function rotationHandleWorld(coil: CoilState): { x: number; y: number } {
  const dist = COIL_CORE_RADIUS * 1.92;
  return {
    x: coil.x + Math.cos(coil.angle) * dist,
    y: coil.y + Math.sin(coil.angle) * dist,
  };
}

export function removeBadgeWorld(coil: CoilState): { x: number; y: number } {
  const offset = COIL_CORE_RADIUS * 1.48;
  return {
    x: coil.x - offset * 0.72,
    y: coil.y + offset * 0.72,
  };
}

export function formatTesla(t: number): string {
  if (t >= 0.995) return `${t.toFixed(2)} T`;
  if (t >= 0.001) return `${(t * 1000).toFixed(1)} mT`;
  return `${(t * 1_000_000).toFixed(0)} µT`;
}

export function formatNewtons(n: number): string {
  if (n >= 1) return `${n.toFixed(2)} N`;
  if (n >= 0.001) return `${(n * 1000).toFixed(1)} mN`;
  return `${(n * 1_000_000).toFixed(0)} µN`;
}

/**
 * Caches topology-derived field layers (heatmap bitmap, RK2 flux streamlines,
 * compass needle grid) whenever the underlying @promptctl/candymotion field
 * changes, then renders animated luminous pulses at 60 fps.
 */
export class MagneticStageRenderer {
  private readonly heatmapCanvas: HTMLCanvasElement;
  private readonly heatmapCtx: CanvasRenderingContext2D;
  private readonly heatmapImage: ImageData;

  private streamlines: Streamline[] = [];
  private compassCells: CompassCell[] = [];
  private cachedHalfW: number = WORLD_BOUNDS.halfWidth;
  private cachedHalfH: number = WORLD_BOUNDS.halfHeight;

  constructor() {
    this.heatmapCanvas = document.createElement("canvas");
    this.heatmapCanvas.width = HEATMAP_COLS;
    this.heatmapCanvas.height = HEATMAP_ROWS;
    const ctx = this.heatmapCanvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas context unavailable");
    this.heatmapCtx = ctx;
    this.heatmapImage = ctx.createImageData(HEATMAP_COLS, HEATMAP_ROWS);
  }

  /**
   * Re-samples the @promptctl/candymotion superposed field across the visible
   * laboratory domain to rebuild the heatmap, streamlines, and compass grid.
   */
  public rebuildFieldCache(
    snapshot: MagneticFieldSnapshot,
    coils: readonly CoilState[],
    probes: readonly ProbeState[],
    vp: ViewportTransform,
    includeProbes: boolean,
  ): void {
    const halfW = Math.max(WORLD_BOUNDS.halfWidth, vp.visibleHalfW + 0.15);
    const halfH = Math.max(WORLD_BOUNDS.halfHeight, vp.visibleHalfH + 0.15);
    this.cachedHalfW = halfW;
    this.cachedHalfH = halfH;

    this.buildHeatmap(snapshot, halfW, halfH);
    this.buildStreamlines(snapshot, coils, probes, halfW, halfH, includeProbes);
    this.buildCompassGrid(snapshot, halfW, halfH);
  }

  private buildHeatmap(
    snapshot: MagneticFieldSnapshot,
    halfW: number,
    halfH: number,
  ): void {
    const data = this.heatmapImage.data;
    const { totalField, tick } = snapshot;

    for (let row = 0; row < HEATMAP_ROWS; row++) {
      const wy = halfH - ((row + 0.5) / HEATMAP_ROWS) * (halfH * 2);
      for (let col = 0; col < HEATMAP_COLS; col++) {
        const wx = -halfW + ((col + 0.5) / HEATMAP_COLS) * (halfW * 2);
        const sample = sampleFluxAt(totalField, wx, wy, tick);
        const norm = normalizeLogFlux(sample.magnitude);
        const rgb = samplePalette(norm);

        // Subtle logarithmic equipotential/isomagnitude contour lines for depth
        const contourPhase = (norm * 10) % 1;
        const contourBoost =
          norm > 0.08 && (contourPhase < 0.055 || contourPhase > 0.945)
            ? 14
            : 0;

        const idx = (row * HEATMAP_COLS + col) * 4;
        data[idx] = Math.min(255, rgb.r + contourBoost);
        data[idx + 1] = Math.min(255, rgb.g + contourBoost);
        data[idx + 2] = Math.min(255, rgb.b + contourBoost);
        // Smooth opacity ramp: near-zero flux fades into obsidian backdrop
        const alpha = Math.pow(norm, 0.85) * 0.62;
        data[idx + 3] = Math.round(alpha * 255);
      }
    }
    this.heatmapCtx.putImageData(this.heatmapImage, 0, 0);
  }

  private buildStreamlines(
    snapshot: MagneticFieldSnapshot,
    coils: readonly CoilState[],
    probes: readonly ProbeState[],
    halfW: number,
    halfH: number,
    includeProbes: boolean,
  ): void {
    const { totalField, tick } = snapshot;
    const lines: Streamline[] = [];

    // Spatial occupancy grid prevents visual tangling while preserving full coverage
    const occCols = 52;
    const occRows = 34;
    const occupied = new Uint8Array(occCols * occRows);

    const occIndex = (wx: number, wy: number): number => {
      const c = Math.floor(((wx + halfW) / (2 * halfW)) * occCols);
      const r = Math.floor(((halfH - wy) / (2 * halfH)) * occRows);
      if (c < 0 || c >= occCols || r < 0 || r >= occRows) return -1;
      return r * occCols + c;
    };

    const nearAnyCore = (wx: number, wy: number): boolean => {
      for (const coil of coils) {
        const dx = wx - coil.x;
        const dy = wy - coil.y;
        if (dx * dx + dy * dy < COIL_CORE_RADIUS * COIL_CORE_RADIUS * 0.42) {
          return true;
        }
      }
      return false;
    };

    const stepSize = 0.062;
    const maxStepsDir = 135;

    const integrateDir = (
      sx: number,
      sy: number,
      dir: 1 | -1,
    ): Array<{ x: number; y: number; mag: number }> => {
      const pts: Array<{ x: number; y: number; mag: number }> = [];
      let x = sx;
      let y = sy;
      let hitCoreCount = 0;

      for (let i = 0; i < maxStepsDir; i++) {
        const s1 = sampleFluxAt(totalField, x, y, tick);
        if (s1.magnitude < 5e-5) break;

        const ux1 = (s1.x / s1.magnitude) * dir;
        const uy1 = (s1.y / s1.magnitude) * dir;

        // RK2 midpoint integration along exact sampled field direction
        const mx = x + ux1 * stepSize * 0.5;
        const my = y + uy1 * stepSize * 0.5;
        const s2 = sampleFluxAt(totalField, mx, my, tick);
        if (s2.magnitude < 5e-5) break;

        const ux2 = (s2.x / s2.magnitude) * dir;
        const uy2 = (s2.y / s2.magnitude) * dir;

        const nx = x + ux2 * stepSize;
        const ny = y + uy2 * stepSize;

        if (Math.abs(nx) > halfW + 0.35 || Math.abs(ny) > halfH + 0.35) {
          pts.push({ x: nx, y: ny, mag: s2.magnitude });
          break;
        }

        // Loop closure check back to starting seed
        if (i > 12) {
          const d0x = nx - sx;
          const d0y = ny - sy;
          if (d0x * d0x + d0y * d0y < stepSize * stepSize * 1.15) {
            pts.push({ x: sx, y: sy, mag: s2.magnitude });
            break;
          }
        }

        if (nearAnyCore(nx, ny)) {
          hitCoreCount++;
          if (hitCoreCount > 3) {
            pts.push({ x: nx, y: ny, mag: s2.magnitude });
            break;
          }
        }

        pts.push({ x: nx, y: ny, mag: s2.magnitude });
        x = nx;
        y = ny;
      }
      return pts;
    };

    const traceSeed = (
      sx: number,
      sy: number,
      seedIndex: number,
      respectOccupancy: boolean,
    ) => {
      if (respectOccupancy) {
        const idx = occIndex(sx, sy);
        if (idx >= 0 && occupied[idx] === 1) return;
      }
      const startSample = sampleFluxAt(totalField, sx, sy, tick);
      if (startSample.magnitude < 8e-5) return;

      const backward = integrateDir(sx, sy, -1);
      const forward = integrateDir(sx, sy, 1);

      const raw: Array<{ x: number; y: number; mag: number }> = [];
      for (let i = backward.length - 1; i >= 0; i--) {
        raw.push(backward[i]!);
      }
      raw.push({ x: sx, y: sy, mag: startSample.magnitude });
      for (const pt of forward) {
        raw.push(pt);
      }

      if (raw.length < 7) return;

      const vertices: StreamVertex[] = [];
      let dist = 0;
      for (let i = 0; i < raw.length; i++) {
        const p = raw[i]!;
        if (i > 0) {
          const prev = raw[i - 1]!;
          dist += Math.hypot(p.x - prev.x, p.y - prev.y);
        }
        vertices.push({ x: p.x, y: p.y, mag: p.mag, dist });
        const oIdx = occIndex(p.x, p.y);
        if (oIdx >= 0) occupied[oIdx] = 1;
      }

      lines.push({
        vertices,
        totalLength: dist,
        seedPhase: (seedIndex * 0.6180339887) % 1,
      });
    };

    let seedCounter = 0;

    // 1. Primary pole-ring seeds around every coil for lush, symmetric flux loops
    const ringCount = coils.length > 3 ? 10 : 14;
    const seedRadius = COIL_CORE_RADIUS * 1.48;
    for (const coil of coils) {
      for (let k = 0; k < ringCount; k++) {
        const theta = coil.angle + ((k + 0.5) / ringCount) * Math.PI * 2;
        const sx = coil.x + Math.cos(theta) * seedRadius;
        const sy = coil.y + Math.sin(theta) * seedRadius;
        traceSeed(sx, sy, seedCounter++, false);
      }
    }

    // 2. Subtle distortion seeds around magnetized probes
    if (includeProbes) {
      for (const probe of probes) {
        for (let k = 0; k < 6; k++) {
          const theta = (k / 6) * Math.PI * 2;
          const sx = probe.x + Math.cos(theta) * (PROBE_CORE_RADIUS * 1.85);
          const sy = probe.y + Math.sin(theta) * (PROBE_CORE_RADIUS * 1.85);
          traceSeed(sx, sy, seedCounter++, true);
        }
      }
    }

    // 3. Stratified background seeds fill outer regions cleanly without clumping
    const bgCols = 11;
    const bgRows = 7;
    for (let r = 0; r < bgRows; r++) {
      const wy = -halfH + ((r + 0.5) / bgRows) * (2 * halfH);
      for (let c = 0; c < bgCols; c++) {
        const wx = -halfW + ((c + 0.5) / bgCols) * (2 * halfW);
        traceSeed(wx, wy, seedCounter++, true);
      }
    }

    this.streamlines = lines;
  }

  private buildCompassGrid(
    snapshot: MagneticFieldSnapshot,
    halfW: number,
    halfH: number,
  ): void {
    const { totalField, tick } = snapshot;
    const cells: CompassCell[] = [];
    const spacing = 0.36;
    const cols = Math.floor((halfW * 2) / spacing);
    const rows = Math.floor((halfH * 2) / spacing);

    for (let r = -Math.floor(rows / 2); r <= Math.floor(rows / 2); r++) {
      for (let c = -Math.floor(cols / 2); c <= Math.floor(cols / 2); c++) {
        const wx = c * spacing;
        const wy = r * spacing;
        const sample = sampleFluxAt(totalField, wx, wy, tick);
        cells.push({
          x: wx,
          y: wy,
          angle: sample.angle,
          mag: sample.magnitude,
        });
      }
    }
    this.compassCells = cells;
  }

  public render(
    ctx: CanvasRenderingContext2D,
    vp: ViewportTransform,
    snapshot: MagneticFieldSnapshot,
    layers: LayerVisibility,
    timeSec: number,
    hover: HoverTarget | null,
    selectedCoilIndex: number | null,
    addCoilMode: boolean,
    canRemoveCoil: boolean,
    cursorReadout: CursorReadout | null,
  ): void {
    ctx.save();
    ctx.setTransform(vp.dpr, 0, 0, vp.dpr, 0, 0);

    // 1. Obsidian laboratory backdrop
    this.drawBackdrop(ctx, vp);

    // 2. Flux magnitude heatmap
    if (layers.fluxHeatmap) {
      this.drawHeatmap(ctx, vp);
    }

    // 3. Precision laboratory coordinate graticule
    this.drawGrid(ctx, vp);

    // 4. Compass needle vector grid
    if (layers.compassGrid) {
      this.drawCompassGrid(ctx, vp, layers.streamlines);
    }

    // 5. Luminous animated flux streamlines
    if (layers.streamlines) {
      this.drawStreamlines(ctx, vp, timeSec);
    }

    // 6. Ferromagnetic probes & induced dipole distortion
    if (layers.inducedProbes) {
      for (let i = 0; i < snapshot.probeReadings.length; i++) {
        const reading = snapshot.probeReadings[i]!;
        const isHovered = hover?.kind === "probe" && hover.index === i;
        this.drawProbe(ctx, vp, reading, isHovered, timeSec);
      }
    }

    // 7. Interactive dipole coils & rotation handles
    for (let i = 0; i < snapshot.coilReadings.length; i++) {
      const reading = snapshot.coilReadings[i]!;
      const isHoveredCoil = hover?.kind === "coil" && hover.index === i;
      const isHoveredRotate = hover?.kind === "rotate" && hover.index === i;
      const isHoveredRemove = hover?.kind === "remove" && hover.index === i;
      const isSelected = selectedCoilIndex === i;
      this.drawCoil(
        ctx,
        vp,
        reading,
        isHoveredCoil,
        isHoveredRotate,
        isHoveredRemove,
        isSelected,
        canRemoveCoil,
      );
    }

    // 8. Scale bar & live cursor flux pill
    this.drawScaleAndReadout(ctx, vp, cursorReadout, addCoilMode);

    ctx.restore();
  }

  private drawBackdrop(
    ctx: CanvasRenderingContext2D,
    vp: ViewportTransform,
  ): void {
    const grad = ctx.createRadialGradient(
      vp.centerX,
      vp.centerY * 0.92,
      vp.width * 0.06,
      vp.centerX,
      vp.centerY,
      Math.max(vp.width, vp.height) * 0.78,
    );
    grad.addColorStop(0, "#0d1320");
    grad.addColorStop(0.55, "#090c14");
    grad.addColorStop(1, "#06080d");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, vp.width, vp.height);
  }

  private drawHeatmap(
    ctx: CanvasRenderingContext2D,
    vp: ViewportTransform,
  ): void {
    const topLeft = worldToScreen(vp, -this.cachedHalfW, this.cachedHalfH);
    const botRight = worldToScreen(vp, this.cachedHalfW, -this.cachedHalfH);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.globalCompositeOperation = "screen";
    ctx.drawImage(
      this.heatmapCanvas,
      topLeft.x,
      topLeft.y,
      botRight.x - topLeft.x,
      botRight.y - topLeft.y,
    );
    ctx.restore();
  }

  private drawGrid(ctx: CanvasRenderingContext2D, vp: ViewportTransform): void {
    const step = 0.5;
    const minX = Math.floor(-vp.visibleHalfW / step) * step;
    const maxX = Math.ceil(vp.visibleHalfW / step) * step;
    const minY = Math.floor(-vp.visibleHalfH / step) * step;
    const maxY = Math.ceil(vp.visibleHalfH / step) * step;

    ctx.save();
    ctx.lineWidth = 1;

    for (let wx = minX; wx <= maxX + 1e-6; wx += step) {
      const sx = Math.round(worldToScreen(vp, wx, 0).x) + 0.5;
      const isAxis = Math.abs(wx) < 1e-4;
      ctx.strokeStyle = isAxis
        ? "rgba(148, 178, 224, 0.11)"
        : "rgba(148, 178, 224, 0.045)";
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, vp.height);
      ctx.stroke();
    }

    for (let wy = minY; wy <= maxY + 1e-6; wy += step) {
      const sy = Math.round(worldToScreen(vp, 0, wy).y) + 0.5;
      const isAxis = Math.abs(wy) < 1e-4;
      ctx.strokeStyle = isAxis
        ? "rgba(148, 178, 224, 0.11)"
        : "rgba(148, 178, 224, 0.045)";
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(vp.width, sy);
      ctx.stroke();
    }

    // Precision optical bench crosshairs on integer metres
    ctx.strokeStyle = "rgba(148, 185, 238, 0.18)";
    for (let wx = Math.ceil(-vp.visibleHalfW); wx <= Math.floor(vp.visibleHalfW); wx++) {
      for (let wy = Math.ceil(-vp.visibleHalfH); wy <= Math.floor(vp.visibleHalfH); wy++) {
        const p = worldToScreen(vp, wx, wy);
        ctx.beginPath();
        ctx.moveTo(p.x - 3.5, p.y);
        ctx.lineTo(p.x + 3.5, p.y);
        ctx.moveTo(p.x, p.y - 3.5);
        ctx.lineTo(p.x, p.y + 3.5);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private drawCompassGrid(
    ctx: CanvasRenderingContext2D,
    vp: ViewportTransform,
    streamlinesActive: boolean,
  ): void {
    ctx.save();
    const baseOpacity = streamlinesActive ? 0.52 : 0.92;
    const maxLen = Math.min(13, vp.scale * 0.13);

    for (const cell of this.compassCells) {
      if (cell.mag < 8e-5) continue;
      const norm = normalizeLogFlux(cell.mag);
      const screen = worldToScreen(vp, cell.x, cell.y);
      if (
        screen.x < -16 ||
        screen.x > vp.width + 16 ||
        screen.y < -16 ||
        screen.y > vp.height + 16
      ) {
        continue;
      }

      const len = maxLen * (0.48 + 0.52 * norm);
      const cos = Math.cos(cell.angle);
      const sin = -Math.sin(cell.angle); // canvas Y is downward
      const alpha = baseOpacity * (0.22 + 0.78 * norm);
      const tipX = screen.x + cos * len;
      const tipY = screen.y + sin * len;
      const tailX = screen.x - cos * len * 0.72;
      const tailY = screen.y - sin * len * 0.72;
      const perpX = -sin * (1.8 + norm * 1.1);
      const perpY = cos * (1.8 + norm * 1.1);

      // South tail (cool cyan-slate)
      ctx.fillStyle = `rgba(92, 168, 224, ${alpha * 0.65})`;
      ctx.beginPath();
      ctx.moveTo(tailX, tailY);
      ctx.lineTo(screen.x + perpX, screen.y + perpY);
      ctx.lineTo(screen.x - perpX, screen.y - perpY);
      ctx.closePath();
      ctx.fill();

      // North tip (luminous coral-amber)
      const tipColor =
        norm > 0.72
          ? `rgba(255, 214, 122, ${alpha})`
          : `rgba(251, 130, 108, ${alpha * 0.92})`;
      ctx.fillStyle = tipColor;
      ctx.beginPath();
      ctx.moveTo(tipX, tipY);
      ctx.lineTo(screen.x + perpX, screen.y + perpY);
      ctx.lineTo(screen.x - perpX, screen.y - perpY);
      ctx.closePath();
      ctx.fill();

      // Tiny center pivot pin
      ctx.fillStyle = `rgba(226, 236, 250, ${alpha * 0.65})`;
      ctx.beginPath();
      ctx.arc(screen.x, screen.y, 1.05, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawStreamlines(
    ctx: CanvasRenderingContext2D,
    vp: ViewportTransform,
    timeSec: number,
  ): void {
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Pass 1: Continuous color-mapped magnetic filaments
    for (const line of this.streamlines) {
      const verts = line.vertices;
      const chunk = 3;
      for (let i = 0; i < verts.length - 1; i += chunk) {
        const end = Math.min(verts.length - 1, i + chunk);
        const mid = verts[Math.floor((i + end) / 2)]!;
        const norm = normalizeLogFlux(mid.mag);
        const rgb = samplePalette(Math.min(1, norm * 1.08 + 0.08));
        const alpha = 0.2 + norm * 0.66;

        ctx.strokeStyle = rgba(rgb, alpha);
        ctx.lineWidth = 1.05 + norm * 1.35;
        ctx.beginPath();
        const startPt = worldToScreen(vp, verts[i]!.x, verts[i]!.y);
        ctx.moveTo(startPt.x, startPt.y);
        for (let j = i + 1; j <= end; j++) {
          const p = worldToScreen(vp, verts[j]!.x, verts[j]!.y);
          ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      }
    }

    // Pass 2: Animated directional flux pulses travelling along N -> S vector direction
    ctx.globalCompositeOperation = "lighter";
    const pulseSpacing = 1.45; // metres between travelling pulses
    const pulseSpeed = 0.62; // metres per second

    for (const line of this.streamlines) {
      if (line.totalLength < 0.35) continue;
      const verts = line.vertices;
      const offset =
        ((timeSec * pulseSpeed + line.seedPhase * pulseSpacing) %
          pulseSpacing);

      for (let d = offset; d < line.totalLength; d += pulseSpacing) {
        const headIdx = this.findVertexAtDist(verts, d);
        const tailDist = Math.max(0, d - 0.28);
        const tailIdx = this.findVertexAtDist(verts, tailDist);
        if (headIdx <= tailIdx) continue;

        const head = verts[headIdx]!;
        const tail = verts[tailIdx]!;
        const norm = normalizeLogFlux(head.mag);
        if (norm < 0.08) continue;

        const headScr = worldToScreen(vp, head.x, head.y);
        const tailScr = worldToScreen(vp, tail.x, tail.y);
        const grad = ctx.createLinearGradient(
          tailScr.x,
          tailScr.y,
          headScr.x,
          headScr.y,
        );
        const headRgb = samplePalette(Math.min(1, norm + 0.24));
        grad.addColorStop(0, rgba(headRgb, 0));
        grad.addColorStop(0.6, rgba(headRgb, 0.34 + norm * 0.36));
        grad.addColorStop(1, `rgba(255, 250, 232, ${0.5 + norm * 0.45})`);

        ctx.strokeStyle = grad;
        ctx.lineWidth = 1.8 + norm * 1.6;
        ctx.beginPath();
        ctx.moveTo(tailScr.x, tailScr.y);
        for (let k = tailIdx + 1; k <= headIdx; k++) {
          const p = worldToScreen(vp, verts[k]!.x, verts[k]!.y);
          ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();

        // Bright leading spark dot
        ctx.fillStyle = `rgba(255, 252, 238, ${0.42 + norm * 0.52})`;
        ctx.beginPath();
        ctx.arc(headScr.x, headScr.y, 1.5 + norm * 1.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  private findVertexAtDist(
    verts: readonly StreamVertex[],
    targetDist: number,
  ): number {
    let lo = 0;
    let hi = verts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (verts[mid]!.dist < targetDist) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private drawProbe(
    ctx: CanvasRenderingContext2D,
    vp: ViewportTransform,
    reading: ProbeReading,
    isHovered: boolean,
    timeSec: number,
  ): void {
    const { probe, externalFlux, inducedAngle, force, forceMagnitude } =
      reading;
    const pos = worldToScreen(vp, probe.x, probe.y);
    const radius = Math.max(15, PROBE_CORE_RADIUS * vp.scale);
    const magNorm = normalizeLogFlux(externalFlux.magnitude);

    ctx.save();

    // Subtle secondary induction halo pulsing when magnetized
    if (magNorm > 0.08) {
      const pulse = 1 + 0.06 * Math.sin(timeSec * 3.4);
      const haloR = radius * (1.85 + magNorm * 1.1) * pulse;
      const halo = ctx.createRadialGradient(
        pos.x,
        pos.y,
        radius * 0.5,
        pos.x,
        pos.y,
        haloR,
      );
      halo.addColorStop(0, `rgba(76, 236, 212, ${0.24 * magNorm})`);
      halo.addColorStop(0.55, `rgba(56, 189, 248, ${0.1 * magNorm})`);
      halo.addColorStop(1, "rgba(56, 189, 248, 0)");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, haloR, 0, Math.PI * 2);
      ctx.fill();
    }

    // Force vector arrow computed via @promptctl/candymotion `inducedMoment`
    if (forceMagnitude > 1e-4) {
      const arrowLen = Math.min(
        56,
        14 + Math.log10(1 + forceMagnitude * 45) * 24,
      );
      const fAngle = Math.atan2(force.y, force.x);
      const fx = pos.x + Math.cos(fAngle) * (radius + arrowLen);
      const fy = pos.y - Math.sin(fAngle) * (radius + arrowLen);
      const startX = pos.x + Math.cos(fAngle) * (radius + 3);
      const startY = pos.y - Math.sin(fAngle) * (radius + 3);

      ctx.strokeStyle = "rgba(116, 244, 214, 0.85)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.lineTo(fx, fy);
      ctx.stroke();

      // Arrowhead
      ctx.fillStyle = "#74f4d6";
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.lineTo(
        fx - Math.cos(fAngle - 0.45) * 8,
        fy + Math.sin(fAngle - 0.45) * 8,
      );
      ctx.lineTo(
        fx - Math.cos(fAngle + 0.45) * 8,
        fy + Math.sin(fAngle + 0.45) * 8,
      );
      ctx.closePath();
      ctx.fill();
    }

    // Metallic ferromagnetic puck housing
    const bodyGrad = ctx.createRadialGradient(
      pos.x - radius * 0.3,
      pos.y - radius * 0.35,
      radius * 0.1,
      pos.x,
      pos.y,
      radius,
    );
    bodyGrad.addColorStop(0, "#3b475e");
    bodyGrad.addColorStop(0.6, "#1a2232");
    bodyGrad.addColorStop(1, "#0d121c");
    ctx.fillStyle = bodyGrad;
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, radius, 0, Math.PI * 2);
    ctx.fill();

    // Precision rim
    ctx.lineWidth = isHovered ? 2.4 : 1.6;
    ctx.strokeStyle = isHovered
      ? "#74f4d6"
      : magNorm > 0.1
        ? `rgba(116, 244, 214, ${0.42 + magNorm * 0.5})`
        : "rgba(148, 163, 184, 0.38)";
    ctx.stroke();

    // Internal aligned induced magnetic dipole needle
    ctx.save();
    ctx.translate(pos.x, pos.y);
    ctx.rotate(-inducedAngle);

    if (externalFlux.magnitude > 2e-4) {
      const needleLen = radius * (0.45 + 0.38 * magNorm);
      // Induced North (warm amber-coral)
      ctx.fillStyle = "#ff856d";
      ctx.beginPath();
      ctx.moveTo(needleLen, 0);
      ctx.lineTo(0, -3.8);
      ctx.lineTo(0, 3.8);
      ctx.closePath();
      ctx.fill();

      // Induced South (electric cyan)
      ctx.fillStyle = "#38bdf8";
      ctx.beginPath();
      ctx.moveTo(-needleLen, 0);
      ctx.lineTo(0, -3.8);
      ctx.lineTo(0, 3.8);
      ctx.closePath();
      ctx.fill();
    } else {
      // At a magnetic null point: demagnetized neutral ring
      ctx.strokeStyle = "rgba(167, 179, 202, 0.55)";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(0, 0, radius * 0.34, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Center jewel pin
    ctx.fillStyle = "#e2e8f0";
    ctx.beginPath();
    ctx.arc(0, 0, 2.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Compact label placed clear of the force arrow direction
    const arrowPointsDown = forceMagnitude > 1e-4 && force.y < -0.35 * forceMagnitude;
    ctx.font = '600 10px "SFMono-Regular", Menlo, Consolas, monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = arrowPointsDown ? "bottom" : "top";
    ctx.fillStyle = isHovered
      ? "#9df9e5"
      : "rgba(186, 206, 228, 0.82)";
    ctx.fillText(
      externalFlux.magnitude < 5e-4 ? `${probe.label} · NULL` : probe.label,
      pos.x,
      arrowPointsDown ? pos.y - radius - 6 : pos.y + radius + 5,
    );

    ctx.restore();
  }

  private drawCoil(
    ctx: CanvasRenderingContext2D,
    vp: ViewportTransform,
    reading: CoilReading,
    isHoveredCoil: boolean,
    isHoveredRotate: boolean,
    isHoveredRemove: boolean,
    isSelected: boolean,
    canRemove: boolean,
  ): void {
    const { coil, mutualForce, mutualForceMagnitude } = reading;
    const pos = worldToScreen(vp, coil.x, coil.y);
    const r = Math.max(22, COIL_CORE_RADIUS * vp.scale);
    const inverted = coil.moment < 0;
    const northAngle = inverted ? coil.angle + Math.PI : coil.angle;

    ctx.save();

    // Ambient pole glow beneath the coil
    const glowR = r * 2.55;
    const aura = ctx.createRadialGradient(pos.x, pos.y, r * 0.3, pos.x, pos.y, glowR);
    aura.addColorStop(0, "rgba(255, 178, 84, 0.24)");
    aura.addColorStop(0.5, "rgba(42, 180, 232, 0.11)");
    aura.addColorStop(1, "rgba(16, 40, 88, 0)");
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, glowR, 0, Math.PI * 2);
    ctx.fill();

    // Mutual coil force indicator (computed via `fixedMoment`) when hovered/selected
    if ((isHoveredCoil || isSelected) && mutualForceMagnitude > 1e-3) {
      const fAngle = Math.atan2(mutualForce.y, mutualForce.x);
      const len = Math.min(54, 14 + Math.log10(1 + mutualForceMagnitude * 12) * 26);
      const sx = pos.x + Math.cos(fAngle) * (r * 1.4);
      const sy = pos.y - Math.sin(fAngle) * (r * 1.4);
      const ex = pos.x + Math.cos(fAngle) * (r * 1.4 + len);
      const ey = pos.y - Math.sin(fAngle) * (r * 1.4 + len);

      ctx.strokeStyle = "rgba(255, 218, 96, 0.72)";
      ctx.lineWidth = 1.8;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = "#ffda60";
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(
        ex - Math.cos(fAngle - 0.45) * 7,
        ey + Math.sin(fAngle - 0.45) * 7,
      );
      ctx.lineTo(
        ex - Math.cos(fAngle + 0.45) * 7,
        ey + Math.sin(fAngle + 0.45) * 7,
      );
      ctx.closePath();
      ctx.fill();
    }

    // Precision outer vernier rotation ring
    const ringR = r * 1.54;
    ctx.strokeStyle =
      isHoveredRotate || isHoveredCoil || isSelected
        ? "rgba(255, 218, 128, 0.42)"
        : "rgba(148, 178, 224, 0.16)";
    ctx.lineWidth = isHoveredRotate ? 1.8 : 1.1;
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, ringR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Tactile rotation handle extending along the coil's axis
    const handleWorld = rotationHandleWorld(coil);
    const handleScr = worldToScreen(vp, handleWorld.x, handleWorld.y);
    ctx.strokeStyle = isHoveredRotate
      ? "rgba(255, 226, 138, 0.9)"
      : "rgba(255, 194, 118, 0.45)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(
      pos.x + Math.cos(coil.angle) * r,
      pos.y - Math.sin(coil.angle) * r,
    );
    ctx.lineTo(handleScr.x, handleScr.y);
    ctx.stroke();

    const handleR = isHoveredRotate ? 7.5 : 5.8;
    ctx.fillStyle = isHoveredRotate ? "#ffda60" : "#161f31";
    ctx.strokeStyle = isHoveredRotate ? "#fff6d6" : "#f59e0b";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(handleScr.x, handleScr.y, handleR, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Coil body in local rotated frame (North always drawn on +x of northAngle)
    ctx.save();
    ctx.translate(pos.x, pos.y);
    ctx.rotate(-northAngle);

    // Outer dark machined solenoid casing
    const w = r * 1.12;
    const h = r * 0.86;
    const cr = 7;

    ctx.shadowColor = "rgba(0, 0, 0, 0.65)";
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 4;

    ctx.fillStyle = "#121826";
    ctx.beginPath();
    ctx.roundRect(-w, -h, w * 2, h * 2, cr);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    // North pole cap (+x): warm luminous coral-crimson
    const northGrad = ctx.createLinearGradient(0, -h, w, h);
    northGrad.addColorStop(0, "#ff7d5e");
    northGrad.addColorStop(0.55, "#e84a3c");
    northGrad.addColorStop(1, "#9a2323");
    ctx.fillStyle = northGrad;
    ctx.beginPath();
    ctx.roundRect(w * 0.24, -h + 2, w * 0.74, h * 2 - 4, [2, cr - 1, cr - 1, 2]);
    ctx.fill();

    // South pole cap (-x): crisp electric cobalt-cyan
    const southGrad = ctx.createLinearGradient(-w, -h, 0, h);
    southGrad.addColorStop(0, "#38bdf8");
    southGrad.addColorStop(0.55, "#0284c7");
    southGrad.addColorStop(1, "#0c4a6e");
    ctx.fillStyle = southGrad;
    ctx.beginPath();
    ctx.roundRect(-w + 2, -h + 2, w * 0.74, h * 2 - 4, [cr - 1, 2, 2, cr - 1]);
    ctx.fill();

    // Central copper solenoid windings
    const coilBandW = w * 0.56;
    const copperGrad = ctx.createLinearGradient(0, -h, 0, h);
    copperGrad.addColorStop(0, "#6e3819");
    copperGrad.addColorStop(0.28, "#e3985a");
    copperGrad.addColorStop(0.48, "#ffd099");
    copperGrad.addColorStop(0.72, "#b8602c");
    copperGrad.addColorStop(1, "#4a220e");
    ctx.fillStyle = copperGrad;
    ctx.fillRect(-coilBandW * 0.5, -h + 1, coilBandW, h * 2 - 2);

    // Individual copper wire groove striations
    ctx.strokeStyle = "rgba(38, 16, 6, 0.52)";
    ctx.lineWidth = 1.1;
    const turns = 5;
    for (let t = 1; t < turns; t++) {
      const tx = -coilBandW * 0.5 + (coilBandW * t) / turns;
      ctx.beginPath();
      ctx.moveTo(tx, -h + 2);
      ctx.lineTo(tx, h - 2);
      ctx.stroke();
    }

    // Metallic housing border
    ctx.strokeStyle =
      isHoveredCoil || isSelected
        ? "#ffda60"
        : "rgba(226, 236, 250, 0.42)";
    ctx.lineWidth = isHoveredCoil || isSelected ? 2.1 : 1.3;
    ctx.beginPath();
    ctx.roundRect(-w, -h, w * 2, h * 2, cr);
    ctx.stroke();

    // Engraved N / S pole letters
    ctx.font = `800 ${Math.max(10, Math.round(r * 0.42))}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "rgba(255, 248, 242, 0.96)";
    ctx.fillText("N", w * 0.62, 0.5);
    ctx.fillStyle = "rgba(232, 248, 255, 0.96)";
    ctx.fillText("S", -w * 0.62, 0.5);

    ctx.restore();

    // Optional remove badge on selected/hovered coil when > 1 coil exists
    if (canRemove && (isSelected || isHoveredCoil || isHoveredRemove)) {
      const remW = removeBadgeWorld(coil);
      const remScr = worldToScreen(vp, remW.x, remW.y);
      ctx.fillStyle = isHoveredRemove ? "#ef4444" : "rgba(24, 31, 46, 0.92)";
      ctx.strokeStyle = isHoveredRemove
        ? "#fecaca"
        : "rgba(248, 113, 113, 0.65)";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(remScr.x, remScr.y, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.strokeStyle = "#f8fafc";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(remScr.x - 3.2, remScr.y - 3.2);
      ctx.lineTo(remScr.x + 3.2, remScr.y + 3.2);
      ctx.moveTo(remScr.x + 3.2, remScr.y - 3.2);
      ctx.lineTo(remScr.x - 3.2, remScr.y + 3.2);
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawScaleAndReadout(
    ctx: CanvasRenderingContext2D,
    vp: ViewportTransform,
    readout: CursorReadout | null,
    addCoilMode: boolean,
  ): void {
    ctx.save();
    const pad = 12;

    // Bottom-left compact live field probe pill
    const compact = vp.width < 500;
    let text = addCoilMode
      ? compact
        ? "Tap stage to place coil"
        : "Click empty stage to place a new dipole coil"
      : compact
        ? "Drag coils or probes to inspect |B|"
        : "Hover or drag to sample |B| across the stage";

    if (readout) {
      const deg = Math.round((readout.flux.angle * 180) / Math.PI);
      if (readout.hoverProbe) {
        const pr = readout.hoverProbe;
        text = `${pr.probe.label} · |B| ${formatTesla(pr.externalFlux.magnitude)} · F ${formatNewtons(pr.forceMagnitude)}`;
      } else if (readout.hoverCoil) {
        const cr = readout.hoverCoil;
        const polarity = cr.coil.moment >= 0 ? "+" : "−";
        text = `${cr.coil.label} · ${polarity}${Math.abs(cr.coil.moment).toFixed(2)} A·m² · F ${formatNewtons(cr.mutualForceMagnitude)}`;
      } else {
        text = `|B| ${formatTesla(readout.flux.magnitude)} · ${deg}°`;
      }
    }

    ctx.font = '500 11px "SFMono-Regular", Menlo, Consolas, monospace';
    const textW = ctx.measureText(text).width;
    const pillW = Math.min(vp.width - pad * 2, textW + 22);
    const pillH = 26;
    const pillX = pad;
    const pillY = vp.height - pad - pillH;

    // Bottom-right subtle 1 m scale bar (drawn only when clear of the readout pill)
    const barPx = vp.scale;
    const barX = vp.width - pad - barPx;
    const barY = vp.height - pad - 4;
    if (barPx > 45 && barPx < vp.width * 0.42 && barX > pillX + pillW + 16) {
      ctx.strokeStyle = "rgba(167, 185, 212, 0.45)";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(barX, barY - 4);
      ctx.lineTo(barX, barY);
      ctx.lineTo(barX + barPx, barY);
      ctx.lineTo(barX + barPx, barY - 4);
      ctx.stroke();

      ctx.font = '500 10px "SFMono-Regular", Menlo, Consolas, monospace';
      ctx.fillStyle = "rgba(167, 185, 212, 0.62)";
      ctx.textAlign = "right";
      ctx.textBaseline = "bottom";
      ctx.fillText("1.0 m", barX + barPx, barY - 5);
    }

    ctx.fillStyle = "rgba(9, 13, 22, 0.84)";
    ctx.strokeStyle = addCoilMode
      ? "rgba(255, 218, 96, 0.52)"
      : "rgba(148, 178, 224, 0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, 999);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = addCoilMode ? "#ffda60" : "#dbe7f8";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(text, pillX + 11, pillY + pillH * 0.5 + 0.5);

    ctx.restore();
  }
}
