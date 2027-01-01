import {
  Region,
  createTimedWorld,
  plateFrame,
  type Outcome,
  type Receiving,
  type Reference,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  loadRapier,
  type AssemblyFrame,
  type AssemblyInput,
  type Body,
  type BodyEdit,
  type BodyForce,
  type BodyId,
  type BodyImpulse,
  type Contact,
} from "@promptctl/candymotion/rapier";
import {
  FINISHES,
  RESTITUTION_COLUMNS,
  SHAPE_FRAME,
  createHexDrumRegion,
  createPaddleWheelRegion,
  createPegRegion,
  createShapeTemplate,
  getPreset,
  type BodyFinish,
  type PresetId,
  type ShapeKind,
  type ShapeTemplate,
} from "./shapes.js";

const SIM_STEP_MS = 8;
const MAX_DT_MS = 40;
const METRES_PER_UNIT = 1;
const MAX_FLASHES = 64;
const MAX_SPARKS = 140;
const MAX_TRAIL_POINTS = 48;

export const WORLD_BOUNDS = {
  minX: -4.2,
  maxX: 4.2,
  minY: 0,
  maxY: 6.5,
} as const;

export const RESTITUTION_FLOOR_TOP_Y = 1.05;
export const RESTITUTION_RELEASE_Y = 5.35;

type RapierModule = Awaited<ReturnType<typeof loadRapier>>;
type TimedWorld = ReturnType<typeof createTimedWorld<symbol>>;
type AssemblyStateRef = Reference<symbol, AssemblyFrame, BodyEdit>;
type AssemblyPort = Receiving<symbol, AssemblyInput>;

interface FixedWallTrack {
  readonly key: symbol;
  readonly kind: "wall" | "pad" | "peg" | "divider" | "chamfer";
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly halfWidth: number;
  readonly halfHeight: number;
  readonly region?: Region<typeof SHAPE_FRAME>;
  readonly frame?: ReturnType<typeof plateFrame<typeof SHAPE_FRAME>>;
  readonly restitution: number;
  readonly friction: number;
  readonly accent?: string;
  readonly label?: string;
}

interface RotorTrack {
  readonly key: symbol;
  readonly anchorKey: symbol;
  readonly pinKey: symbol;
  bodyId: BodyId;
  anchorId: BodyId;
  readonly kind: "hex-drum" | "paddle-wheel" | "deflector";
  readonly x: number;
  readonly y: number;
  readonly direction: 1 | -1;
  readonly leverArm: number;
  readonly radius: number;
  readonly density: number;
  readonly friction: number;
  readonly region: Region<typeof SHAPE_FRAME>;
  readonly frame: ReturnType<typeof plateFrame<typeof SHAPE_FRAME>>;
}

interface TumblerBodyTrack {
  readonly key: symbol;
  bodyId: BodyId;
  readonly template: ShapeTemplate;
  readonly frame: ReturnType<typeof plateFrame<typeof SHAPE_FRAME>>;
  readonly finish: BodyFinish;
  readonly restitutionOverride?: number;
  readonly galleryColumn?: number;
  readonly trail: Array<{ x: number; y: number }>;
  peakHeights: number[];
  lastVy: number;
  impactGlow: number;
}

interface ContactFlashState {
  readonly x: number;
  readonly y: number;
  readonly nx: number;
  readonly ny: number;
  readonly intensity: number;
  readonly bornAtMs: number;
  readonly durationMs: number;
  readonly color: string;
}

interface SparkState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  bornAtMs: number;
  durationMs: number;
  color: string;
  size: number;
}

interface SpawnPulseState {
  readonly x: number;
  readonly y: number;
  readonly bornAtMs: number;
  readonly durationMs: number;
  readonly color: string;
}

interface PendingStir {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
}

export interface RenderedPolygon {
  readonly contours: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>;
}

export interface RenderedWall {
  readonly kind: FixedWallTrack["kind"];
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly halfWidth: number;
  readonly halfHeight: number;
  readonly contours?: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>;
  readonly accent?: string;
  readonly label?: string;
}

export interface RenderedRotor {
  readonly kind: RotorTrack["kind"];
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly spin: number;
  readonly targetSpin: number;
  readonly radius: number;
  readonly contours: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>;
}

export interface RenderedBody {
  readonly kind: ShapeKind;
  readonly isDisc: boolean;
  readonly radius: number;
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly speed: number;
  readonly impactGlow: number;
  readonly finish: BodyFinish;
  readonly contours: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>;
  readonly trail: ReadonlyArray<{ x: number; y: number }>;
  readonly peakHeights: ReadonlyArray<number>;
  readonly galleryColumn?: number;
}

export interface RenderedFlash {
  readonly x: number;
  readonly y: number;
  readonly nx: number;
  readonly ny: number;
  readonly intensity: number;
  readonly progress: number;
  readonly color: string;
}

export interface RenderedSpark {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly alpha: number;
  readonly color: string;
  readonly size: number;
}

export interface RenderedPulse {
  readonly x: number;
  readonly y: number;
  readonly progress: number;
  readonly color: string;
}

export interface StageSnapshot {
  readonly preset: PresetId;
  readonly simTimeSec: number;
  readonly motorSpeed: number;
  readonly restitution: number;
  readonly gravity: number;
  readonly timeScale: number;
  readonly bodyCount: number;
  readonly contactCount: number;
  readonly walls: readonly RenderedWall[];
  readonly rotors: readonly RenderedRotor[];
  readonly bodies: readonly RenderedBody[];
  readonly flashes: readonly RenderedFlash[];
  readonly sparks: readonly RenderedSpark[];
  readonly pulses: readonly RenderedPulse[];
}

const SHAPE_CYCLE: readonly ShapeKind[] = [
  "hexagon",
  "box",
  "disc",
  "pentagon",
  "triangle",
  "diamond",
  "disc",
  "box",
];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function requireAccepted<T>(outcome: Outcome<T>, label: string): T {
  if (!outcome.accepted) {
    throw new Error(`CandyMotion ${label} rejected`);
  }
  return outcome.result;
}

function projectRegion(
  region: Region<typeof SHAPE_FRAME>,
  frame: ReturnType<typeof plateFrame<typeof SHAPE_FRAME>>,
  pose: { readonly x: number; readonly y: number; readonly angle: number },
): ReadonlyArray<ReadonlyArray<{ x: number; y: number }>> {
  return region.contours.map((contour) =>
    contour.map((pt) => {
      const world = frame.world(pt, pose);
      return { x: world.x, y: world.y };
    }),
  );
}

export class TumblerSimulation {
  readonly #rapier: RapierModule;
  #world!: TimedWorld;
  #bodiesState!: AssemblyStateRef;
  #bodiesPort!: AssemblyPort;

  #preset: PresetId = "tumbler";
  #motorSpeed = getPreset("tumbler").defaultSpeed;
  #restitution = getPreset("tumbler").defaultRestitution;
  #gravity = getPreset("tumbler").defaultGravity;
  #timeScale = 1;

  #walls: FixedWallTrack[] = [];
  #rotors: RotorTrack[] = [];
  #bodies: TumblerBodyTrack[] = [];
  #bodyById = new Map<BodyId, TumblerBodyTrack>();

  #flashes: ContactFlashState[] = [];
  #sparks: SparkState[] = [];
  #pulses: SpawnPulseState[] = [];
  #pendingStirs: PendingStir[] = [];

  #simTimeMs = 0;
  #accumulatorMs = 0;
  #pachinkoRainCooldownMs = 0;
  #lastStepContacts = 0;
  #nextBodyIndex = 1;
  #rngState = 0x9e3779b9;

  private constructor(rapier: RapierModule) {
    this.#rapier = rapier;
    this.setPreset("tumbler");
  }

  static async create(): Promise<TumblerSimulation> {
    const rapier = await loadRapier();
    return new TumblerSimulation(rapier);
  }

  get preset(): PresetId {
    return this.#preset;
  }

  get motorSpeed(): number {
    return this.#motorSpeed;
  }

  get restitution(): number {
    return this.#restitution;
  }

  get gravity(): number {
    return this.#gravity;
  }

  get timeScale(): number {
    return this.#timeScale;
  }

  #nextRandom(): number {
    let x = this.#rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.#rngState = x >>> 0;
    return (this.#rngState & 0x00ffffff) / 0x01000000;
  }

  #readFrame(): AssemblyFrame {
    return requireAccepted(this.#world.read(this.#bodiesState), "read assembly");
  }

  #disposeWorld(): void {
    if (this.#world) {
      this.#world.dispose();
    }
  }

  setPreset(preset: PresetId): void {
    const spec = getPreset(preset);
    this.#preset = spec.id;
    this.#motorSpeed = spec.defaultSpeed;
    this.#restitution = spec.defaultRestitution;
    this.#gravity = spec.defaultGravity;
    this.reset();
  }

  setMotorSpeed(speed: number): void {
    this.#motorSpeed = clamp(speed, -2.4, 2.4);
  }

  setRestitution(restitution: number): void {
    const next = clamp(restitution, 0, 1);
    if (Math.abs(next - this.#restitution) < 1e-4) return;
    this.#restitution = next;
    // In Restitution Gallery the 6 reference columns stay calibrated at 0..1;
    // in all other presets update every live body & wall restitution seamlessly.
    if (this.#preset !== "restitution") {
      this.#rebuildPreservingMotion();
    }
  }

  setGravity(gravity: number): void {
    const next = clamp(gravity, 0, 18);
    if (Math.abs(next - this.#gravity) < 1e-4) return;
    this.#gravity = next;
    this.#rebuildPreservingMotion();
  }

  setTimeScale(rate: number): void {
    const clamped = clamp(rate, 0.1, 2);
    this.#timeScale = clamped;
    this.#world.time.setRate(clamped);
  }

  reset(): void {
    this.#disposeWorld();
    this.#walls = [];
    this.#rotors = [];
    this.#bodies = [];
    this.#bodyById.clear();
    this.#flashes = [];
    this.#sparks = [];
    this.#pulses = [];
    this.#pendingStirs = [];
    this.#simTimeMs = 0;
    this.#accumulatorMs = 0;
    this.#pachinkoRainCooldownMs = 450;
    this.#lastStepContacts = 0;
    this.#rngState = 0x9e3779b9 ^ (this.#preset.length * 2654435761);

    const initialBodies: Array<{
      readonly x: number;
      readonly y: number;
      readonly angle: number;
      readonly vx: number;
      readonly vy: number;
      readonly spin: number;
      readonly template: ShapeTemplate;
      readonly finish: BodyFinish;
      readonly restitutionOverride?: number;
      readonly galleryColumn?: number;
    }> = [];

    if (this.#preset === "tumbler") {
      this.#buildHexTumblerLayout(initialBodies);
    } else if (this.#preset === "spinners") {
      this.#buildTwinSpinnersLayout(initialBodies);
    } else if (this.#preset === "restitution") {
      this.#buildRestitutionGalleryLayout(initialBodies);
    } else {
      this.#buildPachinkoLayout(initialBodies);
    }

    this.#installAssembly(
      this.#rotors.map((r) => ({
        rotor: r,
        angle: 0,
        spin: this.#motorSpeed * r.direction * 0.5,
      })),
      initialBodies.map((spec) => ({
        key: Symbol(`body-${this.#nextBodyIndex++}`),
        template: spec.template,
        frame: plateFrame(spec.template.region, METRES_PER_UNIT),
        finish: spec.finish,
        x: spec.x,
        y: spec.y,
        angle: spec.angle,
        vx: spec.vx,
        vy: spec.vy,
        spin: spec.spin,
        restitutionOverride: spec.restitutionOverride,
        galleryColumn: spec.galleryColumn,
        trail: [],
        peakHeights: [],
        lastVy: spec.vy,
        impactGlow: 0,
      })),
    );
  }

  #buildHexTumblerLayout(
    initialBodies: Array<{
      readonly x: number;
      readonly y: number;
      readonly angle: number;
      readonly vx: number;
      readonly vy: number;
      readonly spin: number;
      readonly template: ShapeTemplate;
      readonly finish: BodyFinish;
    }>,
  ): void {
    const cx = 0;
    const cy = 3.25;
    const outerRadius = 2.94;
    const innerRadius = 2.54;
    const drumRegion = createHexDrumRegion(outerRadius, innerRadius, 0.34, 0.14);

    this.#rotors.push({
      key: Symbol("hex-drum"),
      anchorKey: Symbol("hex-drum-anchor"),
      pinKey: Symbol("hex-drum-pin"),
      bodyId: undefined as unknown as BodyId,
      anchorId: undefined as unknown as BodyId,
      kind: "hex-drum",
      x: cx,
      y: cy,
      direction: 1,
      leverArm: 2.2,
      radius: outerRadius,
      density: 110,
      friction: 0.72,
      region: drumRegion,
      frame: plateFrame(drumRegion, METRES_PER_UNIT),
    });

    // Pack 48 glowing mixed polygons, blocks, and discs neatly inside the drum
    // (radius <= 1.72m keeps everything well clear of the inner lifter paddles).
    const cols = 7;
    const rows = 7;
    const spacingX = 0.44;
    const spacingY = 0.43;
    let index = 0;

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const lx = (col - (cols - 1) / 2) * spacingX + (row % 2 ? 0.08 : -0.08);
        const ly = (row - (rows - 1) / 2) * spacingY;
        if (Math.hypot(lx, ly) > 1.66) continue;
        const kind = SHAPE_CYCLE[index % SHAPE_CYCLE.length]!;
        const scale = 0.74 + (index % 3) * 0.11;
        const finish = FINISHES[index % FINISHES.length]!;
        initialBodies.push({
          x: cx + lx,
          y: cy + ly,
          angle: this.#nextRandom() * Math.PI * 2,
          vx: (this.#nextRandom() - 0.5) * 0.35,
          vy: (this.#nextRandom() - 0.5) * 0.25,
          spin: (this.#nextRandom() - 0.5) * 1.4,
          template: createShapeTemplate(kind, scale),
          finish,
        });
        index++;
      }
    }

    // Ensure at least 46 bodies inside the tumbler on load.
    while (initialBodies.length < 48) {
      const a = this.#nextRandom() * Math.PI * 2;
      const r = 0.2 + this.#nextRandom() * 1.35;
      const kind = SHAPE_CYCLE[index % SHAPE_CYCLE.length]!;
      initialBodies.push({
        x: cx + Math.cos(a) * r,
        y: cy + Math.sin(a) * r,
        angle: this.#nextRandom() * Math.PI * 2,
        vx: 0,
        vy: 0,
        spin: 0,
        template: createShapeTemplate(kind, 0.76),
        finish: FINISHES[index % FINISHES.length]!,
      });
      index++;
    }
  }

  #buildTwinSpinnersLayout(
    initialBodies: Array<{
      readonly x: number;
      readonly y: number;
      readonly angle: number;
      readonly vx: number;
      readonly vy: number;
      readonly spin: number;
      readonly template: ShapeTemplate;
      readonly finish: BodyFinish;
    }>,
  ): void {
    const wallThickness = 0.16;
    const chamberHalfW = 3.52;
    const floorY = 0.42;
    const topY = 6.18;
    const midY = (floorY + topY) * 0.5;
    const wallHalfH = (topY - floorY) * 0.5;

    // Chamber perimeter walls
    this.#walls.push(
      {
        key: Symbol("chamber-floor"),
        kind: "wall",
        x: 0,
        y: floorY,
        angle: 0,
        halfWidth: chamberHalfW + wallThickness,
        halfHeight: wallThickness,
        restitution: this.#restitution,
        friction: 0.45,
      },
      {
        key: Symbol("chamber-ceiling"),
        kind: "wall",
        x: 0,
        y: topY,
        angle: 0,
        halfWidth: chamberHalfW + wallThickness,
        halfHeight: wallThickness,
        restitution: this.#restitution,
        friction: 0.35,
      },
      {
        key: Symbol("chamber-left"),
        kind: "wall",
        x: -chamberHalfW,
        y: midY,
        angle: 0,
        halfWidth: wallThickness,
        halfHeight: wallHalfH,
        restitution: this.#restitution,
        friction: 0.35,
      },
      {
        key: Symbol("chamber-right"),
        kind: "wall",
        x: chamberHalfW,
        y: midY,
        angle: 0,
        halfWidth: wallThickness,
        halfHeight: wallHalfH,
        restitution: this.#restitution,
        friction: 0.35,
      },
      // Bottom angled chamfers funneling settled bodies back into the paddles
      {
        key: Symbol("chamfer-left"),
        kind: "chamfer",
        x: -3.08,
        y: 0.92,
        angle: -Math.PI / 4,
        halfWidth: 0.68,
        halfHeight: 0.11,
        restitution: this.#restitution,
        friction: 0.25,
      },
      {
        key: Symbol("chamfer-right"),
        kind: "chamfer",
        x: 3.08,
        y: 0.92,
        angle: Math.PI / 4,
        halfWidth: 0.68,
        halfHeight: 0.11,
        restitution: this.#restitution,
        friction: 0.25,
      },
      // Central bottom splitter wedge directing flow into left & right wheels
      {
        key: Symbol("center-wedge"),
        kind: "chamfer",
        x: 0,
        y: 0.72,
        angle: Math.PI / 4,
        halfWidth: 0.28,
        halfHeight: 0.28,
        restitution: this.#restitution,
        friction: 0.25,
      },
    );

    const wheelRegion = createPaddleWheelRegion(4, 0.34, 1.36, 0.26, 0.085);
    const wheelY = 2.65;

    this.#rotors.push(
      {
        key: Symbol("spinner-left"),
        anchorKey: Symbol("spinner-left-anchor"),
        pinKey: Symbol("spinner-left-pin"),
        bodyId: undefined as unknown as BodyId,
        anchorId: undefined as unknown as BodyId,
        kind: "paddle-wheel",
        x: -1.62,
        y: wheelY,
        direction: 1,
        leverArm: 1.15,
        radius: 1.36,
        density: 95,
        friction: 0.55,
        region: wheelRegion,
        frame: plateFrame(wheelRegion, METRES_PER_UNIT),
      },
      {
        key: Symbol("spinner-right"),
        anchorKey: Symbol("spinner-right-anchor"),
        pinKey: Symbol("spinner-right-pin"),
        bodyId: undefined as unknown as BodyId,
        anchorId: undefined as unknown as BodyId,
        kind: "paddle-wheel",
        x: 1.62,
        y: wheelY,
        direction: -1,
        leverArm: 1.15,
        radius: 1.36,
        density: 95,
        friction: 0.55,
        region: wheelRegion,
        frame: plateFrame(wheelRegion, METRES_PER_UNIT),
      },
    );

    // Populate 44 mixed tumbling bodies above the counter-rotating wheels.
    let index = 0;
    for (let row = 0; row < 4; row++) {
      const count = 11;
      for (let col = 0; col < count; col++) {
        const x = -2.88 + (col / (count - 1)) * 5.76 + (row % 2 ? 0.1 : -0.1);
        const y = 4.25 + row * 0.43;
        const kind = SHAPE_CYCLE[index % SHAPE_CYCLE.length]!;
        const scale = 0.72 + (index % 3) * 0.1;
        initialBodies.push({
          x,
          y,
          angle: this.#nextRandom() * Math.PI * 2,
          vx: (this.#nextRandom() - 0.5) * 0.5,
          vy: -0.35 * this.#nextRandom(),
          spin: (this.#nextRandom() - 0.5) * 2.0,
          template: createShapeTemplate(kind, scale),
          finish: FINISHES[index % FINISHES.length]!,
        });
        index++;
      }
    }
  }

  #buildRestitutionGalleryLayout(
    initialBodies: Array<{
      readonly x: number;
      readonly y: number;
      readonly angle: number;
      readonly vx: number;
      readonly vy: number;
      readonly spin: number;
      readonly template: ShapeTemplate;
      readonly finish: BodyFinish;
      readonly restitutionOverride?: number;
      readonly galleryColumn?: number;
    }>,
  ): void {
    const bayWidth = 1.18;
    const totalHalfW = (RESTITUTION_COLUMNS.length * bayWidth) / 2;
    const padHalfH = 0.16;
    const padY = RESTITUTION_FLOOR_TOP_Y - padHalfH;

    // Dedicated calibrated anvil floor pad per column (restitution matches its orb).
    for (const col of RESTITUTION_COLUMNS) {
      this.#walls.push({
        key: Symbol(`anvil-${col.index}`),
        kind: "pad",
        x: col.centerX,
        y: padY,
        angle: 0,
        halfWidth: bayWidth * 0.45,
        halfHeight: padHalfH,
        restitution: col.restitution,
        friction: 0.12,
        accent: col.accent,
        label: `e = ${col.restitution.toFixed(1)}`,
      });
    }

    // Translucent vertical dividers separating the 6 drop columns.
    for (let i = 0; i <= RESTITUTION_COLUMNS.length; i++) {
      const x = -totalHalfW + i * bayWidth;
      this.#walls.push({
        key: Symbol(`divider-${i}`),
        kind: "divider",
        x,
        y: 3.42,
        angle: 0,
        halfWidth: 0.04,
        halfHeight: 2.52,
        restitution: 0.25,
        friction: 0.05,
      });
    }

    // High ceiling catch bar
    this.#walls.push({
      key: Symbol("gallery-ceiling"),
      kind: "wall",
      x: 0,
      y: 6.04,
      angle: 0,
      halfWidth: totalHalfW + 0.1,
      halfHeight: 0.12,
      restitution: 0.3,
      friction: 0.1,
    });

    // Drop one calibrated luminous orb per column from identical release height.
    for (const col of RESTITUTION_COLUMNS) {
      initialBodies.push({
        x: col.centerX,
        y: RESTITUTION_RELEASE_Y,
        angle: 0,
        vx: 0,
        vy: 0,
        spin: 0,
        template: createShapeTemplate("disc", 1.15),
        finish: FINISHES[col.finishIndex]!,
        restitutionOverride: col.restitution,
        galleryColumn: col.index,
      });
    }
  }

  #buildPachinkoLayout(
    initialBodies: Array<{
      readonly x: number;
      readonly y: number;
      readonly angle: number;
      readonly vx: number;
      readonly vy: number;
      readonly spin: number;
      readonly template: ShapeTemplate;
      readonly finish: BodyFinish;
    }>,
  ): void {
    const halfW = 3.62;
    const floorTop = 0.56;
    const floorHalfH = 0.14;
    const floorY = floorTop - floorHalfH;

    // Perimeter containment walls
    this.#walls.push(
      {
        key: Symbol("pachinko-floor"),
        kind: "wall",
        x: 0,
        y: floorY,
        angle: 0,
        halfWidth: halfW + 0.14,
        halfHeight: floorHalfH,
        restitution: this.#restitution,
        friction: 0.48,
      },
      {
        key: Symbol("pachinko-left"),
        kind: "wall",
        x: -halfW,
        y: 3.3,
        angle: 0,
        halfWidth: 0.14,
        halfHeight: 2.9,
        restitution: this.#restitution,
        friction: 0.25,
      },
      {
        key: Symbol("pachinko-right"),
        kind: "wall",
        x: halfW,
        y: 3.3,
        angle: 0,
        halfWidth: 0.14,
        halfHeight: 2.9,
        restitution: this.#restitution,
        friction: 0.25,
      },
    );

    // 6 collector bin dividers at the bottom
    const binCount = 6;
    const binWidth = (halfW * 2 - 0.28) / binCount;
    for (let i = 1; i < binCount; i++) {
      const bx = -halfW + 0.14 + i * binWidth;
      this.#walls.push({
        key: Symbol(`bin-div-${i}`),
        kind: "divider",
        x: bx,
        y: floorTop + 0.52,
        angle: 0,
        halfWidth: 0.045,
        halfHeight: 0.52,
        restitution: this.#restitution * 0.6,
        friction: 0.35,
      });
    }

    // Staggered machined brass pegs (skip spots occupied by spinning deflectors)
    const pegRadius = 0.125;
    const pegRegion = createPegRegion(pegRadius);
    const pegFrame = plateFrame(pegRegion, METRES_PER_UNIT);

    const deflectorSpecs: ReadonlyArray<{
      readonly x: number;
      readonly y: number;
      readonly direction: 1 | -1;
    }> = [
      { x: -1.62, y: 3.45, direction: 1 },
      { x: 0, y: 4.35, direction: -1 },
      { x: 1.62, y: 3.45, direction: 1 },
    ];

    const pegRows = [5.15, 4.35, 3.55, 2.75, 2.05];
    for (let r = 0; r < pegRows.length; r++) {
      const py = pegRows[r]!;
      const cols = r % 2 === 0 ? 7 : 6;
      const span = r % 2 === 0 ? 5.8 : 4.9;
      for (let c = 0; c < cols; c++) {
        const px = -span / 2 + (c / (cols - 1)) * span;
        const nearDeflector = deflectorSpecs.some(
          (d) => Math.hypot(px - d.x, py - d.y) < 0.92,
        );
        if (nearDeflector) continue;
        this.#walls.push({
          key: Symbol(`peg-${r}-${c}`),
          kind: "peg",
          x: px,
          y: py,
          angle: 0,
          halfWidth: pegRadius,
          halfHeight: pegRadius,
          region: pegRegion,
          frame: pegFrame,
          restitution: Math.min(0.95, this.#restitution + 0.15),
          friction: 0.18,
        });
      }
    }

    // 3 motorized 3-blade spinning deflectors
    const deflectorRegion = createPaddleWheelRegion(3, 0.2, 0.68, 0.34, 0.065);
    for (let i = 0; i < deflectorSpecs.length; i++) {
      const spec = deflectorSpecs[i]!;
      this.#rotors.push({
        key: Symbol(`deflector-${i}`),
        anchorKey: Symbol(`deflector-anchor-${i}`),
        pinKey: Symbol(`deflector-pin-${i}`),
        bodyId: undefined as unknown as BodyId,
        anchorId: undefined as unknown as BodyId,
        kind: "deflector",
        x: spec.x,
        y: spec.y,
        direction: spec.direction,
        leverArm: 0.56,
        radius: 0.68,
        density: 85,
        friction: 0.35,
        region: deflectorRegion,
        frame: plateFrame(deflectorRegion, METRES_PER_UNIT),
      });
    }

    // Initial wave of 22 cascading jewels across the top & mid board
    for (let i = 0; i < 22; i++) {
      const col = i % 8;
      const row = Math.floor(i / 8);
      const x = -2.75 + col * 0.78 + (this.#nextRandom() - 0.5) * 0.22;
      const y = 5.45 + row * 0.42 + (this.#nextRandom() - 0.5) * 0.1;
      const kind = SHAPE_CYCLE[i % SHAPE_CYCLE.length]!;
      initialBodies.push({
        x,
        y,
        angle: this.#nextRandom() * Math.PI * 2,
        vx: (this.#nextRandom() - 0.5) * 0.6,
        vy: -0.4 * this.#nextRandom(),
        spin: (this.#nextRandom() - 0.5) * 3,
        template: createShapeTemplate(kind, 0.64 + (i % 3) * 0.07),
        finish: FINISHES[i % FINISHES.length]!,
      });
    }
  }

  #buildBodySpec(
    key: symbol,
    template: ShapeTemplate,
    finish: BodyFinish,
    x: number,
    y: number,
    angle: number,
    vx: number,
    vy: number,
    spin: number,
    restitutionOverride?: number,
  ): Body {
    return {
      id: key,
      x,
      y,
      angle,
      friction:
        this.#preset === "restitution" ? 0.02 : finish.friction,
      restitution: restitutionOverride ?? this.#restitution,
      shape: {
        kind: "plate",
        region: template.region,
        metresPerUnit: METRES_PER_UNIT,
      },
      motion: {
        kind: "dynamic",
        density: finish.density,
        vx,
        vy,
        spin,
      },
    };
  }

  #installAssembly(
    rotorStates: ReadonlyArray<{
      readonly rotor: RotorTrack;
      readonly angle: number;
      readonly spin: number;
    }>,
    bodyStates: ReadonlyArray<{
      readonly key: symbol;
      readonly template: ShapeTemplate;
      readonly frame: ReturnType<typeof plateFrame<typeof SHAPE_FRAME>>;
      readonly finish: BodyFinish;
      readonly x: number;
      readonly y: number;
      readonly angle: number;
      readonly vx: number;
      readonly vy: number;
      readonly spin: number;
      readonly restitutionOverride?: number;
      readonly galleryColumn?: number;
      readonly trail: Array<{ x: number; y: number }>;
      readonly peakHeights: number[];
      readonly lastVy: number;
      readonly impactGlow: number;
    }>,
  ): void {
    this.#disposeWorld();
    const world = createTimedWorld(Symbol("tumbler-lab"), {
      unit: "simulation ms",
      value: SIM_STEP_MS,
    });

    const nativeBodies: Body[] = [];

    // 1. Fixed chamber walls, anvil pads, dividers, and pegs
    for (const wall of this.#walls) {
      const restitution =
        wall.kind === "pad" ? wall.restitution : this.#restitution;
      if (wall.region) {
        nativeBodies.push({
          id: wall.key,
          x: wall.x,
          y: wall.y,
          angle: wall.angle,
          friction: wall.friction,
          restitution,
          shape: {
            kind: "plate",
            region: wall.region,
            metresPerUnit: METRES_PER_UNIT,
          },
          motion: { kind: "fixed" },
        });
      } else {
        nativeBodies.push({
          id: wall.key,
          x: wall.x,
          y: wall.y,
          angle: wall.angle,
          friction: wall.friction,
          restitution,
          shape: {
            kind: "box",
            halfWidth: wall.halfWidth,
            halfHeight: wall.halfHeight,
          },
          motion: { kind: "fixed" },
        });
      }
    }

    // 2. Rotors + fixed sensor anchors at each rotor center
    for (const { rotor, angle, spin } of rotorStates) {
      nativeBodies.push({
        id: rotor.anchorKey,
        x: rotor.x,
        y: rotor.y,
        sensor: true,
        shape: { kind: "box", halfWidth: 0.08, halfHeight: 0.08 },
        motion: { kind: "fixed" },
      });
      nativeBodies.push({
        id: rotor.key,
        x: rotor.x,
        y: rotor.y,
        angle,
        friction: rotor.friction,
        restitution: this.#restitution,
        shape: {
          kind: "plate",
          region: rotor.region,
          metresPerUnit: METRES_PER_UNIT,
        },
        motion: {
          kind: "dynamic",
          density: rotor.density,
          vx: 0,
          vy: 0,
          spin,
        },
      });
    }

    // 3. Dynamic tumbling bodies
    for (const spec of bodyStates) {
      nativeBodies.push(
        this.#buildBodySpec(
          spec.key,
          spec.template,
          spec.finish,
          spec.x,
          spec.y,
          spec.angle,
          spec.vx,
          spec.vy,
          spec.spin,
          spec.restitutionOverride,
        ),
      );
    }

    const [bodiesState, bodiesPort] = requireAccepted(
      world.edit((d) =>
        assembly(d, this.#rapier, {
          gravity: { x: 0, y: -this.#gravity },
          solverIterations: 12,
          bodies: nativeBodies,
        }),
      ),
      "create assembly",
    );

    this.#world = world;
    this.#bodiesState = bodiesState;
    this.#bodiesPort = bodiesPort;
    this.#world.time.setRate(this.#timeScale);

    const frame = this.#readFrame();
    this.#bodyById.clear();

    // Pin each rotor to its fixed sensor hub using a revolute Pin connection.
    for (const { rotor } of rotorStates) {
      const anchorId = frame.member(rotor.anchorKey);
      const bodyId = frame.member(rotor.key);
      if (!anchorId || !bodyId) continue;
      rotor.anchorId = anchorId;
      rotor.bodyId = bodyId;

      this.#world.edit((d) => {
        d.set(this.#bodiesState, {
          kind: "pin",
          key: rotor.pinKey,
          contacts: false,
          a: { frame: { local: anchorId }, x: 0, y: 0 },
          b: { frame: { local: bodyId }, x: 0, y: 0 },
        });
      });
    }

    this.#bodies = [];
    for (const spec of bodyStates) {
      const bodyId = frame.member(spec.key);
      if (!bodyId) continue;
      const track: TumblerBodyTrack = {
        key: spec.key,
        bodyId,
        template: spec.template,
        frame: spec.frame,
        finish: spec.finish,
        restitutionOverride: spec.restitutionOverride,
        galleryColumn: spec.galleryColumn,
        trail: spec.trail,
        peakHeights: spec.peakHeights,
        lastVy: spec.lastVy,
        impactGlow: spec.impactGlow,
      };
      this.#bodies.push(track);
      this.#bodyById.set(bodyId, track);
    }
  }

  // [LAW:one-source-of-truth] Gravity and restitution belong to the Rapier
  // assembly; changing either rebuilds the assembly cleanly while preserving
  // every rotor angle/spin and every tumbling body pose/velocity.
  #rebuildPreservingMotion(): void {
    const frame = this.#readFrame();

    const rotorStates = this.#rotors.map((rotor) => {
      const pose = frame.get(rotor.bodyId);
      return {
        rotor,
        angle: pose?.angle ?? 0,
        spin: pose?.spin ?? 0,
      };
    });

    const bodyStates: Array<{
      readonly key: symbol;
      readonly template: ShapeTemplate;
      readonly frame: ReturnType<typeof plateFrame<typeof SHAPE_FRAME>>;
      readonly finish: BodyFinish;
      readonly x: number;
      readonly y: number;
      readonly angle: number;
      readonly vx: number;
      readonly vy: number;
      readonly spin: number;
      readonly restitutionOverride?: number;
      readonly galleryColumn?: number;
      readonly trail: Array<{ x: number; y: number }>;
      readonly peakHeights: number[];
      readonly lastVy: number;
      readonly impactGlow: number;
    }> = [];

    for (const track of this.#bodies) {
      const pose = frame.get(track.bodyId);
      if (!pose) continue;
      bodyStates.push({
        key: track.key,
        template: track.template,
        frame: track.frame,
        finish: track.finish,
        x: pose.x,
        y: pose.y,
        angle: pose.angle,
        vx: pose.vx,
        vy: pose.vy,
        spin: pose.spin,
        restitutionOverride: track.restitutionOverride,
        galleryColumn: track.galleryColumn,
        trail: track.trail,
        peakHeights: track.peakHeights,
        lastVy: track.lastVy,
        impactGlow: track.impactGlow,
      });
    }

    this.#installAssembly(rotorStates, bodyStates);
  }

  #clampSpawnPoint(wx: number, wy: number): { x: number; y: number } {
    if (this.#preset === "tumbler") {
      const cx = 0;
      const cy = 3.25;
      const dx = wx - cx;
      const dy = wy - cy;
      const dist = Math.hypot(dx, dy);
      const maxR = 1.75;
      if (dist > maxR && dist > 1e-6) {
        return { x: cx + (dx / dist) * maxR, y: cy + (dy / dist) * maxR };
      }
      return { x: wx, y: wy };
    }
    if (this.#preset === "spinners") {
      return { x: clamp(wx, -3.05, 3.05), y: clamp(wy, 1.35, 5.65) };
    }
    if (this.#preset === "restitution") {
      const bayWidth = 1.18;
      const halfSpan = (RESTITUTION_COLUMNS.length * bayWidth) / 2;
      const clampedX = clamp(wx, -halfSpan + 0.34, halfSpan - 0.34);
      const colIdx = clamp(
        Math.floor((clampedX + halfSpan) / bayWidth),
        0,
        RESTITUTION_COLUMNS.length - 1,
      );
      const col = RESTITUTION_COLUMNS[colIdx]!;
      return {
        x: clamp(wx, col.centerX - 0.25, col.centerX + 0.25),
        y: clamp(wy, 1.45, 5.35),
      };
    }
    return { x: clamp(wx, -3.15, 3.15), y: clamp(wy, 1.85, 5.95) };
  }

  #addSingleBody(
    x: number,
    y: number,
    options?: {
      readonly kind?: ShapeKind;
      readonly scale?: number;
      readonly finish?: BodyFinish;
      readonly restitutionOverride?: number;
      readonly galleryColumn?: number;
      readonly vx?: number;
      readonly vy?: number;
      readonly spin?: number;
      readonly emitPulse?: boolean;
    },
  ): void {
    const cap = this.#preset === "restitution" ? 36 : 86;
    while (this.#bodies.length >= cap) {
      const oldest = this.#bodies.shift();
      if (!oldest) break;
      this.#bodyById.delete(oldest.bodyId);
      const current = this.#readFrame();
      if (current.get(oldest.bodyId)) {
        this.#world.edit((d) => {
          d.set(this.#bodiesState, { kind: "remove", id: oldest.bodyId });
        });
      }
    }

    const idx = this.#nextBodyIndex++;
    const kind = options?.kind ?? SHAPE_CYCLE[idx % SHAPE_CYCLE.length]!;
    const defaultScale =
      this.#preset === "pachinko"
        ? 0.64 + (idx % 3) * 0.06
        : this.#preset === "restitution"
          ? 1.12
          : 0.78 + (idx % 3) * 0.1;
    const template = createShapeTemplate(kind, options?.scale ?? defaultScale);
    const finish = options?.finish ?? FINISHES[idx % FINISHES.length]!;
    const key = Symbol(`body-${idx}`);
    const body = this.#buildBodySpec(
      key,
      template,
      finish,
      x,
      y,
      this.#nextRandom() * Math.PI * 2,
      options?.vx ?? (this.#nextRandom() - 0.5) * 0.45,
      options?.vy ?? -0.2,
      options?.spin ?? (this.#nextRandom() - 0.5) * 2.4,
      options?.restitutionOverride,
    );

    this.#world.edit((d) => {
      d.set(this.#bodiesState, { kind: "add", body });
    });

    const frame = this.#readFrame();
    const bodyId = frame.member(key);
    if (!bodyId) return;

    const track: TumblerBodyTrack = {
      key,
      bodyId,
      template,
      frame: plateFrame(template.region, METRES_PER_UNIT),
      finish,
      restitutionOverride: options?.restitutionOverride,
      galleryColumn: options?.galleryColumn,
      trail: [],
      peakHeights: [],
      lastVy: options?.vy ?? 0,
      impactGlow: 0.55,
    };
    this.#bodies.push(track);
    this.#bodyById.set(bodyId, track);

    if (options?.emitPulse !== false) {
      this.#pulses.push({
        x,
        y,
        bornAtMs: this.#simTimeMs,
        durationMs: 360,
        color: finish.rim,
      });
    }
  }

  spawnAt(wx: number, wy: number): void {
    const pos = this.#clampSpawnPoint(wx, wy);

    if (this.#preset === "restitution") {
      const bayWidth = 1.18;
      const halfSpan = (RESTITUTION_COLUMNS.length * bayWidth) / 2;
      const colIdx = clamp(
        Math.floor((pos.x + halfSpan) / bayWidth),
        0,
        RESTITUTION_COLUMNS.length - 1,
      );
      const col = RESTITUTION_COLUMNS[colIdx]!;
      this.#addSingleBody(col.centerX, pos.y, {
        kind: "disc",
        scale: 1.08,
        finish: FINISHES[col.finishIndex]!,
        restitutionOverride: col.restitution,
        galleryColumn: col.index,
        vx: 0,
        vy: 0,
        spin: 0,
      });
      return;
    }

    this.#addSingleBody(pos.x, pos.y);
  }

  dropBatch(): void {
    if (this.#preset === "restitution") {
      for (const col of RESTITUTION_COLUMNS) {
        this.#addSingleBody(col.centerX, RESTITUTION_RELEASE_Y, {
          kind: "disc",
          scale: 1.1,
          finish: FINISHES[col.finishIndex]!,
          restitutionOverride: col.restitution,
          galleryColumn: col.index,
          vx: 0,
          vy: 0,
          spin: 0,
        });
      }
      return;
    }

    if (this.#preset === "tumbler") {
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2 + this.#nextRandom() * 0.3;
        const r = 0.25 + this.#nextRandom() * 1.15;
        this.#addSingleBody(Math.cos(a) * r, 3.25 + Math.sin(a) * r, {
          vx: (this.#nextRandom() - 0.5) * 0.8,
          vy: -0.4,
          emitPulse: i < 4,
        });
      }
      return;
    }

    if (this.#preset === "spinners") {
      for (let i = 0; i < 12; i++) {
        const x = -2.8 + (i / 11) * 5.6 + (this.#nextRandom() - 0.5) * 0.15;
        const y = 5.05 + (i % 2) * 0.42;
        this.#addSingleBody(x, y, {
          vx: (this.#nextRandom() - 0.5) * 0.6,
          vy: -0.7,
          emitPulse: i % 3 === 0,
        });
      }
      return;
    }

    // Pachinko batch drop across the upper hopper
    for (let i = 0; i < 12; i++) {
      const x = -2.85 + (i / 11) * 5.7 + (this.#nextRandom() - 0.5) * 0.18;
      const y = 5.65 + (i % 2) * 0.35;
      this.#addSingleBody(x, y, {
        vx: (this.#nextRandom() - 0.5) * 0.7,
        vy: -0.5,
        emitPulse: i % 3 === 0,
      });
    }
  }

  queueStir(wx: number, wy: number, vx: number, vy: number): void {
    this.#pendingStirs.push({
      x: wx,
      y: wy,
      vx: clamp(vx, -16, 16),
      vy: clamp(vy, -16, 16),
    });
  }

  // [LAW:dataflow-not-control-flow] Every rotor uses the exact same pure-torque
  // force-couple law: two opposing forces at local lever arms (+L, 0) and (-L, 0)
  // cancel linear load on the Pin joint while driving angular speed smoothly.
  #submitMotorTorques(frame: AssemblyFrame): void {
    if (this.#rotors.length === 0) return;

    const loads: BodyForce[] = [];
    for (const rotor of this.#rotors) {
      const pose = frame.get(rotor.bodyId);
      if (!pose?.mass) continue;

      const targetOmega = this.#motorSpeed * rotor.direction;
      const error = targetOmega - pose.spin;
      const gain = rotor.kind === "hex-drum" ? 18 : 26;
      const maxTorque = Math.max(240, pose.mass.inertia * 95);
      const torque = clamp(pose.mass.inertia * gain * error, -maxTorque, maxTorque);
      if (Math.abs(torque) < 1e-4) continue;

      const forceMag = torque / (2 * rotor.leverArm);
      const fx = -Math.sin(pose.angle) * forceMag;
      const fy = Math.cos(pose.angle) * forceMag;
      const target = { id: rotor.bodyId, accepts: "N" as const };

      loads.push(
        {
          target,
          x: { unit: "N", value: fx },
          y: { unit: "N", value: fy },
          at: { frame: { local: rotor.bodyId }, x: rotor.leverArm, y: 0 },
        },
        {
          target,
          x: { unit: "N", value: -fx },
          y: { unit: "N", value: -fy },
          at: { frame: { local: rotor.bodyId }, x: -rotor.leverArm, y: 0 },
        },
      );
    }

    if (loads.length === 0) return;
    this.#world.edit((d) => {
      for (const load of loads) {
        d.submit(this.#bodiesPort, "motor", load, captureLoad);
      }
    });
  }

  #submitStirImpulses(frame: AssemblyFrame): void {
    if (this.#pendingStirs.length === 0) return;
    const stirs = this.#pendingStirs.splice(0);
    const radius = 1.75;
    const impulses: BodyImpulse[] = [];

    for (const stir of stirs) {
      const dragSpeed = Math.hypot(stir.vx, stir.vy);
      for (const track of this.#bodies) {
        const pose = frame.get(track.bodyId);
        if (!pose?.mass) continue;
        const dx = pose.x - stir.x;
        const dy = pose.y - stir.y;
        const dist = Math.hypot(dx, dy);
        if (dist > radius) continue;

        const falloff = (1 - dist / radius) ** 1.4;
        // Blend direct drag push with a tactile counterclockwise swirl around the pointer.
        const swirlDirX = dist > 0.06 ? -dy / dist : 0;
        const swirlDirY = dist > 0.06 ? dx / dist : 0;
        const swirlMag = Math.min(4.2, dragSpeed * 0.45 + 1.4);

        const jx =
          (stir.vx * 0.24 + swirlDirX * swirlMag * 0.22) *
          falloff *
          pose.mass.mass;
        const jy =
          (stir.vy * 0.24 + swirlDirY * swirlMag * 0.22) *
          falloff *
          pose.mass.mass;

        if (Math.hypot(jx, jy) < 0.002) continue;

        impulses.push({
          target: { id: track.bodyId, accepts: "N s" },
          x: { unit: "N s", value: clamp(jx, -14, 14) },
          y: { unit: "N s", value: clamp(jy, -14, 14) },
          at: { frame: "world", x: pose.x, y: pose.y },
        });
        track.impactGlow = Math.max(track.impactGlow, falloff * 0.75);
      }
    }

    if (impulses.length === 0) return;
    this.#world.edit((d) => {
      for (const impulse of impulses) {
        d.submit(this.#bodiesPort, "stir", impulse, captureLoad);
      }
    });
  }

  #harvestContacts(contacts: readonly Contact[]): void {
    let solvedCount = 0;
    for (const hit of contacts) {
      if (hit.kind !== "solved") continue;
      solvedCount++;

      const mag = Math.hypot(hit.impulse.x, hit.impulse.y);
      // Prioritize fresh impacts and high-energy collisions so resting piles stay crisp.
      const threshold = hit.began ? 0.16 : 0.48;
      if (mag < threshold) continue;

      const intensity = clamp((mag - threshold) / 2.4, 0.12, 1);
      const fromTrack = this.#bodyById.get(hit.from);
      const toTrack = this.#bodyById.get(hit.to);
      if (fromTrack) {
        fromTrack.impactGlow = Math.max(fromTrack.impactGlow, intensity);
      }
      if (toTrack) {
        toTrack.impactGlow = Math.max(toTrack.impactGlow, intensity);
      }

      const accent =
        fromTrack?.finish.rim ?? toTrack?.finish.rim ?? "#67d8ff";

      for (const patch of hit.patches) {
        const pt = patch.solverPoints[0];
        if (!pt) continue;

        if (this.#flashes.length >= MAX_FLASHES) {
          this.#flashes.shift();
        }
        this.#flashes.push({
          x: pt.x,
          y: pt.y,
          nx: patch.normal.x,
          ny: patch.normal.y,
          intensity,
          bornAtMs: this.#simTimeMs,
          durationMs: 220 + intensity * 180,
          color: intensity > 0.58 ? "#ffd28a" : accent,
        });

        // Emit crisp directional sparks on punchier collisions.
        if (intensity > 0.28) {
          const sparkCount = intensity > 0.65 ? 3 : 1;
          const tx = -patch.normal.y;
          const ty = patch.normal.x;
          for (let s = 0; s < sparkCount; s++) {
            if (this.#sparks.length >= MAX_SPARKS) {
              this.#sparks.shift();
            }
            const spread = (this.#nextRandom() - 0.5) * 3.8;
            const out = (this.#nextRandom() - 0.35) * 2.4;
            this.#sparks.push({
              x: pt.x,
              y: pt.y,
              vx: tx * spread + patch.normal.x * out,
              vy: ty * spread + patch.normal.y * out + 0.6,
              bornAtMs: this.#simTimeMs,
              durationMs: 260 + this.#nextRandom() * 240,
              color: s === 0 ? "#fff1d0" : accent,
              size: 1.2 + intensity * 1.4,
            });
          }
        }
        break;
      }
    }
    this.#lastStepContacts = solvedCount;
  }

  #updateBodyTelemetry(frame: AssemblyFrame, stepSec: number): void {
    const glowDecay = stepSec * 2.6;
    for (const track of this.#bodies) {
      track.impactGlow = Math.max(0, track.impactGlow - glowDecay);
      const pose = frame.get(track.bodyId);
      if (!pose) continue;

      if (this.#preset === "restitution") {
        // Record smooth bounce trail and peak rebound heights after upward→downward turn.
        const lastPt = track.trail.at(-1);
        if (
          !lastPt ||
          Math.hypot(pose.x - lastPt.x, pose.y - lastPt.y) > 0.045
        ) {
          track.trail.push({ x: pose.x, y: pose.y });
          if (track.trail.length > MAX_TRAIL_POINTS) {
            track.trail.shift();
          }
        }
        if (
          track.lastVy > 0.08 &&
          pose.vy <= 0.08 &&
          pose.y > RESTITUTION_FLOOR_TOP_Y + track.template.radius + 0.08
        ) {
          track.peakHeights.push(pose.y);
          if (track.peakHeights.length > 6) {
            track.peakHeights.shift();
          }
        }
        track.lastVy = pose.vy;
      }
    }

    // Advance incandescent contact sparks
    for (let i = this.#sparks.length - 1; i >= 0; i--) {
      const sp = this.#sparks[i]!;
      if (this.#simTimeMs - sp.bornAtMs >= sp.durationMs) {
        this.#sparks.splice(i, 1);
        continue;
      }
      sp.vy -= this.#gravity * 0.45 * stepSec;
      sp.x += sp.vx * stepSec;
      sp.y += sp.vy * stepSec;
    }

    // Prune expired flashes & spawn pulses
    this.#flashes = this.#flashes.filter(
      (f) => this.#simTimeMs - f.bornAtMs < f.durationMs,
    );
    this.#pulses = this.#pulses.filter(
      (p) => this.#simTimeMs - p.bornAtMs < p.durationMs,
    );
  }

  #stepOnce(): void {
    const before = this.#readFrame();
    this.#submitMotorTorques(before);
    this.#submitStirImpulses(before);

    const outcome = this.#world.time.advance(1);
    if (!outcome.accepted) return;
    this.#simTimeMs += SIM_STEP_MS;

    const after = this.#readFrame();
    this.#harvestContacts(after.contacts);
    this.#updateBodyTelemetry(after, SIM_STEP_MS / 1000);

    // Keep Pachinko Cascade gently raining jewels up to 54 bodies.
    if (this.#preset === "pachinko") {
      this.#pachinkoRainCooldownMs -= SIM_STEP_MS;
      if (this.#pachinkoRainCooldownMs <= 0) {
        this.#pachinkoRainCooldownMs = 520;
        if (this.#bodies.length < 56) {
          const rx = (this.#nextRandom() - 0.5) * 5.6;
          this.#addSingleBody(rx, 5.95, {
            vx: (this.#nextRandom() - 0.5) * 0.8,
            vy: -0.35,
            emitPulse: false,
          });
        }
      }
    }
  }

  step(elapsedMs: number): void {
    const clampedDt = clamp(elapsedMs, 0, MAX_DT_MS);
    this.#accumulatorMs += clampedDt * this.#timeScale;

    let steps = 0;
    const maxStepsPerFrame = 6;
    while (this.#accumulatorMs >= SIM_STEP_MS && steps < maxStepsPerFrame) {
      this.#accumulatorMs -= SIM_STEP_MS;
      this.#stepOnce();
      steps++;
    }
    if (steps === maxStepsPerFrame) {
      this.#accumulatorMs = 0;
    }
  }

  snapshot(): StageSnapshot {
    const frame = this.#readFrame();

    const walls: RenderedWall[] = this.#walls.map((w) => ({
      kind: w.kind,
      x: w.x,
      y: w.y,
      angle: w.angle,
      halfWidth: w.halfWidth,
      halfHeight: w.halfHeight,
      contours:
        w.region && w.frame
          ? projectRegion(w.region, w.frame, { x: w.x, y: w.y, angle: w.angle })
          : undefined,
      accent: w.accent,
      label: w.label,
    }));

    const rotors: RenderedRotor[] = [];
    for (const rotor of this.#rotors) {
      const pose = frame.get(rotor.bodyId);
      if (!pose) continue;
      rotors.push({
        kind: rotor.kind,
        x: pose.x,
        y: pose.y,
        angle: pose.angle,
        spin: pose.spin,
        targetSpin: this.#motorSpeed * rotor.direction,
        radius: rotor.radius,
        contours: projectRegion(rotor.region, rotor.frame, pose),
      });
    }

    const bodies: RenderedBody[] = [];
    for (const track of this.#bodies) {
      const pose = frame.get(track.bodyId);
      if (!pose) continue;
      bodies.push({
        kind: track.template.kind,
        isDisc: track.template.isDisc,
        radius: track.template.radius,
        x: pose.x,
        y: pose.y,
        angle: pose.angle,
        speed: Math.hypot(pose.vx, pose.vy),
        impactGlow: track.impactGlow,
        finish: track.finish,
        contours: projectRegion(track.template.region, track.frame, pose),
        trail: track.trail,
        peakHeights: track.peakHeights,
        galleryColumn: track.galleryColumn,
      });
    }

    const flashes: RenderedFlash[] = this.#flashes.map((f) => ({
      x: f.x,
      y: f.y,
      nx: f.nx,
      ny: f.ny,
      intensity: f.intensity,
      progress: clamp((this.#simTimeMs - f.bornAtMs) / f.durationMs, 0, 1),
      color: f.color,
    }));

    const sparks: RenderedSpark[] = this.#sparks.map((s) => ({
      x: s.x,
      y: s.y,
      vx: s.vx,
      vy: s.vy,
      alpha: 1 - clamp((this.#simTimeMs - s.bornAtMs) / s.durationMs, 0, 1),
      color: s.color,
      size: s.size,
    }));

    const pulses: RenderedPulse[] = this.#pulses.map((p) => ({
      x: p.x,
      y: p.y,
      progress: clamp((this.#simTimeMs - p.bornAtMs) / p.durationMs, 0, 1),
      color: p.color,
    }));

    return {
      preset: this.#preset,
      simTimeSec: this.#simTimeMs / 1000,
      motorSpeed: this.#motorSpeed,
      restitution: this.#restitution,
      gravity: this.#gravity,
      timeScale: this.#timeScale,
      bodyCount: bodies.length,
      contactCount: this.#lastStepContacts,
      walls,
      rotors,
      bodies,
      flashes,
      sparks,
      pulses,
    };
  }
}
