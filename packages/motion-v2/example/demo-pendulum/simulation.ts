import {
  Region,
  createTimedWorld,
  pointVelocity,
  worldPoint,
  type Outcome,
  type Point,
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
  type Pose,
} from "@promptctl/candymotion/rapier";
import { getPresetConfig, type PresetId } from "./presets.js";

const DISC_FRAME = Symbol("disc-plate");
const SIM_STEP_MS = 4;
const SIM_DT_SEC = SIM_STEP_MS / 1000;
const SOLVER_ITERATIONS = 16;
const FLOOR_Y = 0;
const MAX_DROPPED_SPHERES = 12;
const MAX_IMPACT_SPARKS = 80;
const MAX_IMPACT_RINGS = 18;
const TRAIL_MAX_POINTS = 220;
const TRAIL_SAMPLE_INTERVAL = 2; // Sample every 2 substeps (8 ms) for silky curves.

type RapierModule = Awaited<ReturnType<typeof loadRapier>>;
type TimedWorld = ReturnType<typeof createTimedWorld<symbol>>;
type AssemblyStateRef = Reference<symbol, AssemblyFrame, BodyEdit>;
type AssemblyPort = Receiving<symbol, AssemblyInput>;

export type BodyRole =
  | "anchor"
  | "link"
  | "bob"
  | "plank"
  | "chain-link"
  | "wrecking-ball"
  | "block"
  | "sphere"
  | "floor"
  | "plinth";

export type FinishKind =
  | "brass"
  | "steel"
  | "chain"
  | "deck"
  | "slate"
  | "orb-cyan"
  | "orb-amber"
  | "anchor";

export type TrailPalette = "velocity" | "cyan" | "amber" | "gold";

export interface TrailSample {
  readonly x: number;
  readonly y: number;
  readonly speed: number;
  readonly ageMs: number;
}

export interface RenderedTrail {
  readonly palette: TrailPalette;
  readonly weight: number;
  readonly points: readonly TrailSample[];
}

export interface RenderedBody {
  readonly key: symbol;
  readonly role: BodyRole;
  readonly finish: FinishKind;
  readonly shapeKind: "box" | "disc";
  readonly halfWidth: number;
  readonly halfHeight: number;
  readonly radius: number;
  readonly tipBob?: {
    readonly localY: number;
    readonly radius: number;
    readonly finish: "steel" | "brass";
  };
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly vx: number;
  readonly vy: number;
  readonly speed: number;
  readonly dynamic: boolean;
  readonly hovered: boolean;
  readonly grabbed: boolean;
}

export interface RenderedPin {
  readonly x: number;
  readonly y: number;
  readonly style: "pivot" | "hinge" | "shackle";
  readonly speed: number;
}

export interface RenderedImpactSpark {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly life: number;
  readonly warm: boolean;
}

export interface RenderedImpactRing {
  readonly x: number;
  readonly y: number;
  readonly progress: number;
  readonly radius: number;
  readonly warm: boolean;
}

export interface RenderedDragTether {
  readonly anchorX: number;
  readonly anchorY: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly stretch: number;
}

export interface StageSnapshot {
  readonly preset: PresetId;
  readonly simTimeMs: number;
  readonly bodies: readonly RenderedBody[];
  readonly pins: readonly RenderedPin[];
  readonly trails: readonly RenderedTrail[];
  readonly sparks: readonly RenderedImpactSpark[];
  readonly rings: readonly RenderedImpactRing[];
  readonly dragTether: RenderedDragTether | undefined;
  readonly trailsEnabled: boolean;
}

interface BodyRecord {
  readonly key: symbol;
  bodyId: BodyId;
  readonly role: BodyRole;
  readonly finish: FinishKind;
  readonly dynamic: boolean;
  readonly shapeKind: "box" | "disc";
  readonly halfWidth: number;
  readonly halfHeight: number;
  readonly radius: number;
  readonly tipBob?: {
    readonly localY: number;
    readonly radius: number;
    readonly finish: "steel" | "brass";
  };
  readonly region?: Region<typeof DISC_FRAME>;
  readonly density: number;
  readonly friction: number;
  readonly restitution: number;
}

interface PinRecord {
  readonly key: symbol;
  readonly aKey: symbol;
  readonly ax: number;
  readonly ay: number;
  readonly bKey: symbol;
  readonly bx: number;
  readonly by: number;
  readonly contacts: boolean;
  readonly style: "pivot" | "hinge" | "shackle";
}

interface TrailTrack {
  readonly bodyKey: symbol;
  readonly localX: number;
  readonly localY: number;
  readonly palette: TrailPalette;
  readonly weight: number;
  readonly maxAgeMs: number;
  readonly samples: Array<{
    x: number;
    y: number;
    speed: number;
    bornAtMs: number;
  }>;
}

interface ImpactSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  bornAtMs: number;
  maxLifeMs: number;
  warm: boolean;
}

interface ImpactRing {
  x: number;
  y: number;
  bornAtMs: number;
  durationMs: number;
  radius: number;
  warm: boolean;
}

interface ActiveGrab {
  readonly bodyKey: symbol;
  readonly localX: number;
  readonly localY: number;
  targetX: number;
  targetY: number;
}

interface InitialBodySpec {
  readonly key: symbol;
  readonly role: BodyRole;
  readonly finish: FinishKind;
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly vx: number;
  readonly vy: number;
  readonly spin: number;
  readonly dynamic: boolean;
  readonly shapeKind: "box" | "disc";
  readonly halfWidth: number;
  readonly halfHeight: number;
  readonly radius: number;
  readonly tipBob?: {
    readonly localY: number;
    readonly radius: number;
    readonly finish: "steel" | "brass";
  };
  readonly density: number;
  readonly friction: number;
  readonly restitution: number;
}

function requireAccepted<T>(outcome: Outcome<T>, label: string): T {
  if (!outcome.accepted) {
    throw new Error(`${label} refused: ${outcome.cause}`);
  }
  return outcome.result;
}

function quantizeDyadic(value: number): number {
  return Math.round(value * 256) / 256;
}

// Symmetric dyadic 16-gon keeps Region exact-rational arithmetic fast and
// guarantees its centroid sits at exact local (0, 0).
const discRegionCache = new Map<number, Region<typeof DISC_FRAME>>();
function createDiscRegion(radius: number): Region<typeof DISC_FRAME> {
  const key = Math.round(radius * 256);
  const cached = discRegionCache.get(key);
  if (cached) return cached;

  const r = Math.max(0.0625, quantizeDyadic(radius));
  const sides = 16;
  const pts: Array<Point<typeof DISC_FRAME>> = [];
  for (let i = 0; i < sides; i++) {
    const theta = (i * Math.PI * 2) / sides;
    const x = quantizeDyadic(Math.cos(theta) * r);
    const y = quantizeDyadic(Math.sin(theta) * r);
    pts.push({ frame: DISC_FRAME, x, y });
  }
  const region = new Region(DISC_FRAME, [pts]);
  discRegionCache.set(key, region);
  return region;
}

function buildBodyDescriptor(spec: InitialBodySpec): {
  body: Body;
  region?: Region<typeof DISC_FRAME>;
} {
  const motion: Body["motion"] = spec.dynamic
    ? {
        kind: "dynamic",
        density: spec.density,
        vx: spec.vx,
        vy: spec.vy,
        spin: spec.spin,
      }
    : { kind: "fixed" };

  if (spec.shapeKind === "disc") {
    const region = createDiscRegion(spec.radius);
    return {
      region,
      body: {
        id: spec.key,
        x: spec.x,
        y: spec.y,
        angle: spec.angle,
        motion,
        friction: spec.friction,
        restitution: spec.restitution,
        shape: { kind: "plate", region, metresPerUnit: 1 },
      },
    };
  }

  return {
    body: {
      id: spec.key,
      x: spec.x,
      y: spec.y,
      angle: spec.angle,
      motion,
      friction: spec.friction,
      restitution: spec.restitution,
      shape: {
        kind: "box",
        halfWidth: spec.halfWidth,
        halfHeight: spec.halfHeight,
      },
    },
  };
}

export class PendulumSimulation {
  readonly #rapier: RapierModule;
  #world!: TimedWorld;
  #assemblyState!: AssemblyStateRef;
  #assemblyPort!: AssemblyPort;

  #preset: PresetId = "multi-pendulum";
  #lengthParam: number;
  #gravity = 9.8;
  #damping = 0.06;
  #timeScale = 1;
  #trailsEnabled = true;

  #bodies = new Map<symbol, BodyRecord>();
  #pins: PinRecord[] = [];
  #trails: TrailTrack[] = [];
  #droppedSphereKeys: symbol[] = [];
  #sparks: ImpactSpark[] = [];
  #rings: ImpactRing[] = [];
  #grab: ActiveGrab | undefined;
  #hoveredKey: symbol | undefined;

  #simTimeMs = 0;
  #stepCounter = 0;
  #forcesQueued = false;
  #rngState = 0x2f6e2b1d;

  private constructor(rapier: RapierModule) {
    this.#rapier = rapier;
    this.#lengthParam = getPresetConfig(this.#preset).lengthControl.defaultValue;
    this.reset();
  }

  static async create(): Promise<PendulumSimulation> {
    const rapier = await loadRapier();
    return new PendulumSimulation(rapier);
  }

  get preset(): PresetId {
    return this.#preset;
  }

  get lengthParam(): number {
    return this.#lengthParam;
  }

  get gravity(): number {
    return this.#gravity;
  }

  get damping(): number {
    return this.#damping;
  }

  get timeScale(): number {
    return this.#timeScale;
  }

  get trailsEnabled(): boolean {
    return this.#trailsEnabled;
  }

  #nextRandom(): number {
    let x = this.#rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.#rngState = x >>> 0;
    return (this.#rngState & 0x00ffffff) / 0x01000000;
  }

  #disposeWorld(): void {
    if (this.#world) {
      this.#world.dispose();
    }
  }

  setPreset(next: PresetId): void {
    this.#preset = next;
    this.#lengthParam = getPresetConfig(next).lengthControl.defaultValue;
    this.reset();
  }

  setLengthParam(value: number): void {
    const spec = getPresetConfig(this.#preset).lengthControl;
    const clamped = Math.max(spec.min, Math.min(spec.max, value));
    const snapped =
      spec.step >= 1
        ? Math.round(clamped)
        : Math.round(clamped / spec.step) * spec.step;
    if (Math.abs(snapped - this.#lengthParam) < 1e-4) return;
    this.#lengthParam = snapped;
    this.reset();
  }

  setDamping(value: number): void {
    this.#damping = Math.max(0, Math.min(1.5, value));
  }

  setGravity(value: number): void {
    const clamped = Math.max(0, Math.min(20, value));
    if (Math.abs(clamped - this.#gravity) < 1e-4) return;
    this.#gravity = clamped;
    this.#rebuildPreservingMotion();
  }

  setTimeScale(rate: number): void {
    const clamped = Math.max(0.1, Math.min(2, rate));
    this.#timeScale = clamped;
    this.#world.time.setRate(clamped);
  }

  setTrailsEnabled(enabled: boolean): void {
    this.#trailsEnabled = enabled;
    if (!enabled) {
      for (const track of this.#trails) track.samples.length = 0;
    }
  }

  setHoverWorld(worldX: number | undefined, worldY: number | undefined): void {
    if (worldX === undefined || worldY === undefined) {
      this.#hoveredKey = undefined;
      return;
    }
    const hit = this.#pickBody(worldX, worldY);
    this.#hoveredKey = hit?.bodyKey;
  }

  reset(): void {
    this.#grab = undefined;
    this.#hoveredKey = undefined;
    this.#droppedSphereKeys = [];
    this.#sparks = [];
    this.#rings = [];
    this.#simTimeMs = 0;
    this.#stepCounter = 0;
    this.#forcesQueued = false;

    const built = this.#buildPresetScene(this.#preset, this.#lengthParam);
    this.#installWorld(built.bodies, built.pins, built.trails);
  }

  // [LAW:one-source-of-truth] Gravity lives inside the Rapier assembly;
  // updating it rebuilds the world while preserving every live body pose,
  // velocity, revolute pin joint, and motion trail seamlessly.
  #rebuildPreservingMotion(): void {
    const frame = this.#readAssembly();
    const specs: InitialBodySpec[] = [];
    for (const rec of this.#bodies.values()) {
      const pose = frame.get(rec.bodyId);
      if (!pose) continue;
      specs.push({
        key: rec.key,
        role: rec.role,
        finish: rec.finish,
        x: pose.x,
        y: pose.y,
        angle: pose.angle,
        vx: pose.vx,
        vy: pose.vy,
        spin: pose.spin,
        dynamic: rec.dynamic,
        shapeKind: rec.shapeKind,
        halfWidth: rec.halfWidth,
        halfHeight: rec.halfHeight,
        radius: rec.radius,
        tipBob: rec.tipBob,
        density: rec.density,
        friction: rec.friction,
        restitution: rec.restitution,
      });
    }
    const pinsCopy = [...this.#pins];
    const trailsCopy = [...this.#trails];
    this.#forcesQueued = false;
    this.#installWorld(specs, pinsCopy, trailsCopy);
  }

  #installWorld(
    specs: readonly InitialBodySpec[],
    pins: readonly PinRecord[],
    trails: readonly TrailTrack[],
  ): void {
    this.#disposeWorld();

    const builtBodies: Body[] = [];
    const regionsByKey = new Map<symbol, Region<typeof DISC_FRAME>>();
    for (const spec of specs) {
      const built = buildBodyDescriptor(spec);
      builtBodies.push(built.body);
      if (built.region) regionsByKey.set(spec.key, built.region);
    }

    const world = createTimedWorld(Symbol("pendulum-studio"), {
      unit: "simulation ms",
      value: SIM_STEP_MS,
    });
    const [assemblyState, assemblyPort] = requireAccepted(
      world.edit((d) =>
        assembly(d, this.#rapier, {
          solverIterations: SOLVER_ITERATIONS,
          gravity: { x: 0, y: -this.#gravity },
          bodies: builtBodies,
        }),
      ),
      "create assembly",
    );

    world.time.setRate(this.#timeScale);

    const frame = requireAccepted(world.read(assemblyState), "read initial assembly");
    this.#bodies.clear();
    for (const spec of specs) {
      const bodyId = frame.member(spec.key);
      if (!bodyId) continue;
      this.#bodies.set(spec.key, {
        key: spec.key,
        bodyId,
        role: spec.role,
        finish: spec.finish,
        dynamic: spec.dynamic,
        shapeKind: spec.shapeKind,
        halfWidth: spec.halfWidth,
        halfHeight: spec.halfHeight,
        radius: spec.radius,
        tipBob: spec.tipBob,
        region: regionsByKey.get(spec.key),
        density: spec.density,
        friction: spec.friction,
        restitution: spec.restitution,
      });
    }

    this.#pins = [];
    for (const pin of pins) {
      const recA = this.#bodies.get(pin.aKey);
      const recB = this.#bodies.get(pin.bKey);
      if (!recA || !recB) continue;
      requireAccepted(
        world.set(assemblyState, {
          kind: "pin",
          key: pin.key,
          a: { frame: { local: recA.bodyId }, x: pin.ax, y: pin.ay },
          b: { frame: { local: recB.bodyId }, x: pin.bx, y: pin.by },
          contacts: pin.contacts,
        }),
        "install revolute pin",
      );
      this.#pins.push(pin);
    }

    this.#world = world;
    this.#assemblyState = assemblyState;
    this.#assemblyPort = assemblyPort;
    this.#trails = [...trails];
  }

  #buildPresetScene(
    preset: PresetId,
    lengthParam: number,
  ): {
    bodies: InitialBodySpec[];
    pins: PinRecord[];
    trails: TrailTrack[];
  } {
    switch (preset) {
      case "multi-pendulum":
        return this.#buildMultiPendulum(Math.round(lengthParam));
      case "suspension-bridge":
        return this.#buildSuspensionBridge(Math.round(lengthParam));
      case "ball-and-chain":
        return this.#buildBallAndChain(Math.round(lengthParam));
      case "double-pendulum":
        return this.#buildDoublePendulum(lengthParam);
    }
  }

  #makeFloorSpec(): InitialBodySpec {
    return {
      key: Symbol("studio-floor"),
      role: "floor",
      finish: "anchor",
      x: 0,
      y: FLOOR_Y - 0.4,
      angle: 0,
      vx: 0,
      vy: 0,
      spin: 0,
      dynamic: false,
      shapeKind: "box",
      halfWidth: 16,
      halfHeight: 0.4,
      radius: 0,
      density: 1,
      friction: 0.6,
      restitution: 0.25,
    };
  }

  #buildMultiPendulum(linkCount: number): {
    bodies: InitialBodySpec[];
    pins: PinRecord[];
    trails: TrailTrack[];
  } {
    const bodies: InitialBodySpec[] = [this.#makeFloorSpec()];
    const pins: PinRecord[] = [];
    const trails: TrailTrack[] = [];

    const pivotX = 0;
    const pivotY = 5.45;
    const anchorKey = Symbol("ceiling-pivot");
    bodies.push({
      key: anchorKey,
      role: "anchor",
      finish: "anchor",
      x: pivotX,
      y: pivotY,
      angle: 0,
      vx: 0,
      vy: 0,
      spin: 0,
      dynamic: false,
      shapeKind: "box",
      halfWidth: 0.48,
      halfHeight: 0.16,
      radius: 0,
      density: 1,
      friction: 0.4,
      restitution: 0.2,
    });

    const totalReach = 4.15;
    const linkLen = totalReach / linkCount;
    const halfLen = linkLen * 0.5;
    const halfThickness = Math.max(0.068, Math.min(0.115, 0.58 / linkCount));

    let curX = pivotX;
    let curY = pivotY;
    let prevKey = anchorKey;
    let prevLocalY = 0;

    for (let i = 0; i < linkCount; i++) {
      const t = linkCount > 1 ? i / (linkCount - 1) : 1;
      // Launch from an elevated sweeping wave so chaotic whipping begins immediately.
      const angle = 1.42 - t * 0.42 + Math.sin(t * Math.PI * 1.4) * 0.26;
      const cx = curX + halfLen * Math.sin(angle);
      const cy = curY - halfLen * Math.cos(angle);
      const linkKey = Symbol(`pendulum-link-${i}`);

      bodies.push({
        key: linkKey,
        role: "link",
        finish: i % 2 === 0 ? "steel" : "brass",
        x: cx,
        y: cy,
        angle,
        vx: 0,
        vy: 0,
        spin: -0.65 - t * 0.85,
        dynamic: true,
        shapeKind: "box",
        halfWidth: halfThickness,
        halfHeight: halfLen + 0.04,
        radius: 0,
        density: 2.8 + t * 0.8,
        friction: 0.3,
        restitution: 0.2,
      });

      pins.push({
        key: Symbol(`pendulum-pin-${i}`),
        aKey: prevKey,
        ax: 0,
        ay: prevLocalY,
        bKey: linkKey,
        bx: 0,
        by: halfLen,
        contacts: false,
        style: i === 0 ? "pivot" : "hinge",
      });

      if (i === Math.floor(linkCount * 0.5)) {
        trails.push({
          bodyKey: linkKey,
          localX: 0,
          localY: -halfLen,
          palette: "cyan",
          weight: 0.55,
          maxAgeMs: 1700,
          samples: [],
        });
      }

      curX += linkLen * Math.sin(angle);
      curY -= linkLen * Math.cos(angle);
      prevKey = linkKey;
      prevLocalY = -halfLen;
    }

    // Weighted machined brass end bob pinned to the terminal link.
    const bobRadius = 0.24;
    const bobKey = Symbol("pendulum-end-bob");
    bodies.push({
      key: bobKey,
      role: "bob",
      finish: "brass",
      x: curX,
      y: curY,
      angle: 0,
      vx: 0,
      vy: 0,
      spin: 0,
      dynamic: true,
      shapeKind: "disc",
      halfWidth: bobRadius,
      halfHeight: bobRadius,
      radius: bobRadius,
      density: 5.4,
      friction: 0.35,
      restitution: 0.45,
    });

    pins.push({
      key: Symbol("pendulum-bob-pin"),
      aKey: prevKey,
      ax: 0,
      ay: prevLocalY,
      bKey: bobKey,
      bx: 0,
      by: 0,
      contacts: false,
      style: "hinge",
    });

    trails.push({
      bodyKey: bobKey,
      localX: 0,
      localY: 0,
      palette: "velocity",
      weight: 1.0,
      maxAgeMs: 2600,
      samples: [],
    });

    return { bodies, pins, trails };
  }

  #buildSuspensionBridge(plankCount: number): {
    bodies: InitialBodySpec[];
    pins: PinRecord[];
    trails: TrailTrack[];
  } {
    const bodies: InitialBodySpec[] = [this.#makeFloorSpec()];
    const pins: PinRecord[] = [];
    const trails: TrailTrack[] = [];

    const halfSpan = 4.35;
    const anchorY = 3.1;
    const sag = 0.46;

    const leftAbutmentKey = Symbol("bridge-abutment-left");
    const rightAbutmentKey = Symbol("bridge-abutment-right");

    for (const [key, xPos] of [
      [leftAbutmentKey, -halfSpan - 0.32],
      [rightAbutmentKey, halfSpan + 0.32],
    ] as const) {
      bodies.push({
        key,
        role: "anchor",
        finish: "anchor",
        x: xPos,
        y: anchorY * 0.5,
        angle: 0,
        vx: 0,
        vy: 0,
        spin: 0,
        dynamic: false,
        shapeKind: "box",
        halfWidth: 0.32,
        halfHeight: anchorY * 0.5 + 0.14,
        radius: 0,
        density: 1,
        friction: 0.65,
        restitution: 0.2,
      });
    }

    // Exact parabolic catenary waypoints so every revolute pin coincides at t = 0.
    const knots: Array<{ x: number; y: number }> = [];
    for (let i = 0; i <= plankCount; i++) {
      const u = (i / plankCount) * 2 - 1; // -1 .. +1
      knots.push({
        x: u * halfSpan,
        y: anchorY - sag * (1 - u * u),
      });
    }

    let prevKey = leftAbutmentKey;
    let prevLocalX = 0.32;
    let prevLocalY = anchorY - anchorY * 0.5; // local y of top inner bracket

    for (let i = 0; i < plankCount; i++) {
      const p0 = knots[i]!;
      const p1 = knots[i + 1]!;
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const len = Math.hypot(dx, dy);
      const halfLen = len * 0.5;
      const angle = Math.atan2(dy, dx);
      const cx = (p0.x + p1.x) * 0.5;
      const cy = (p0.y + p1.y) * 0.5;

      const plankKey = Symbol(`bridge-plank-${i}`);
      bodies.push({
        key: plankKey,
        role: "plank",
        finish: "deck",
        x: cx,
        y: cy,
        angle,
        vx: 0,
        vy: 0,
        spin: 0,
        dynamic: true,
        shapeKind: "box",
        halfWidth: Math.max(0.14, halfLen * 0.94),
        halfHeight: 0.1,
        radius: 0,
        density: 2.2,
        friction: 0.6,
        restitution: 0.18,
      });

      pins.push({
        key: Symbol(`bridge-pin-${i}`),
        aKey: prevKey,
        ax: prevLocalX,
        ay: prevLocalY,
        bKey: plankKey,
        bx: -halfLen,
        by: 0,
        contacts: false,
        style: i === 0 ? "pivot" : "hinge",
      });

      prevKey = plankKey;
      prevLocalX = halfLen;
      prevLocalY = 0;
    }

    // Close the span onto the right abutment.
    pins.push({
      key: Symbol("bridge-pin-end"),
      aKey: prevKey,
      ax: prevLocalX,
      ay: prevLocalY,
      bKey: rightAbutmentKey,
      bx: -0.32,
      by: anchorY - anchorY * 0.5,
      contacts: false,
      style: "pivot",
    });

    // Seed two heavy glowing spheres above the deck so the bridge ripples alive immediately.
    const seededSpheres: ReadonlyArray<{
      x: number;
      y: number;
      r: number;
      finish: "orb-amber" | "orb-cyan";
      palette: TrailPalette;
    }> = [
      { x: -1.35, y: 4.95, r: 0.34, finish: "orb-amber", palette: "amber" },
      { x: 1.55, y: 5.55, r: 0.28, finish: "orb-cyan", palette: "cyan" },
    ];
    for (let i = 0; i < seededSpheres.length; i++) {
      const s = seededSpheres[i]!;
      const sphereKey = Symbol(`bridge-seed-sphere-${i}`);
      bodies.push({
        key: sphereKey,
        role: "sphere",
        finish: s.finish,
        x: s.x,
        y: s.y,
        angle: 0,
        vx: i === 0 ? 0.35 : -0.45,
        vy: 0,
        spin: 0,
        dynamic: true,
        shapeKind: "disc",
        halfWidth: s.r,
        halfHeight: s.r,
        radius: s.r,
        density: 5.2,
        friction: 0.45,
        restitution: 0.48,
      });
      trails.push({
        bodyKey: sphereKey,
        localX: 0,
        localY: 0,
        palette: s.palette,
        weight: 0.65,
        maxAgeMs: 1400,
        samples: [],
      });
    }

    return { bodies, pins, trails };
  }

  #buildBallAndChain(chainCount: number): {
    bodies: InitialBodySpec[];
    pins: PinRecord[];
    trails: TrailTrack[];
  } {
    const bodies: InitialBodySpec[] = [this.#makeFloorSpec()];
    const pins: PinRecord[] = [];
    const trails: TrailTrack[] = [];

    const gantryX = -0.88;
    const gantryY = 5.55;
    const anchorKey = Symbol("wrecking-gantry");
    bodies.push({
      key: anchorKey,
      role: "anchor",
      finish: "anchor",
      x: gantryX,
      y: gantryY,
      angle: 0,
      vx: 0,
      vy: 0,
      spin: 0,
      dynamic: false,
      shapeKind: "box",
      halfWidth: 0.52,
      halfHeight: 0.16,
      radius: 0,
      density: 1,
      friction: 0.4,
      restitution: 0.2,
    });

    const totalChainLen = 3.25;
    const linkLen = totalChainLen / chainCount;
    const halfLen = linkLen * 0.5;
    const startAngle = -1.24; // Pulled back high to the left for an immediate wrecking swing!

    let curX = gantryX;
    let curY = gantryY;
    let prevKey = anchorKey;
    let prevLocalY = 0;

    for (let i = 0; i < chainCount; i++) {
      const linkAngle = startAngle + i * 0.02;
      const cx = curX + halfLen * Math.sin(linkAngle);
      const cy = curY - halfLen * Math.cos(linkAngle);
      const linkKey = Symbol(`chain-link-${i}`);
      bodies.push({
        key: linkKey,
        role: "chain-link",
        finish: "chain",
        x: cx,
        y: cy,
        angle: linkAngle,
        vx: 0.8 + i * 0.2,
        vy: 0,
        spin: 0,
        dynamic: true,
        shapeKind: "box",
        halfWidth: 0.078,
        halfHeight: halfLen + 0.035,
        radius: 0,
        density: 2.6,
        friction: 0.35,
        restitution: 0.15,
      });

      pins.push({
        key: Symbol(`chain-pin-${i}`),
        aKey: prevKey,
        ax: 0,
        ay: prevLocalY,
        bKey: linkKey,
        bx: 0,
        by: halfLen,
        contacts: false,
        style: i === 0 ? "pivot" : "shackle",
      });

      curX += linkLen * Math.sin(linkAngle);
      curY -= linkLen * Math.cos(linkAngle);
      prevKey = linkKey;
      prevLocalY = -halfLen;
    }

    // Massive machined wrecking bob attached cleanly at the chain's terminal pin.
    const bobRadius = 0.52;
    const finalAngle = startAngle + chainCount * 0.02;
    const bobX = curX + bobRadius * Math.sin(finalAngle);
    const bobY = curY - bobRadius * Math.cos(finalAngle);
    const bobKey = Symbol("wrecking-bob");
    bodies.push({
      key: bobKey,
      role: "wrecking-ball",
      finish: "brass",
      x: bobX,
      y: bobY,
      angle: finalAngle,
      vx: 2.8,
      vy: 0,
      spin: 0,
      dynamic: true,
      shapeKind: "disc",
      halfWidth: bobRadius,
      halfHeight: bobRadius,
      radius: bobRadius,
      density: 9.2,
      friction: 0.45,
      restitution: 0.38,
    });

    pins.push({
      key: Symbol("wrecking-bob-pin"),
      aKey: prevKey,
      ax: 0,
      ay: prevLocalY,
      bKey: bobKey,
      bx: 0,
      by: bobRadius,
      contacts: false,
      style: "shackle",
    });

    trails.push({
      bodyKey: bobKey,
      localX: 0,
      localY: 0,
      palette: "gold",
      weight: 1.0,
      maxAgeMs: 1900,
      samples: [],
    });

    // Raised architectural plinth + staggered tower of blocks on the right side.
    const plinthY = 0.32;
    const plinthTop = plinthY + 0.32;
    const towerCenterX = 2.15;
    bodies.push({
      key: Symbol("tower-plinth"),
      role: "plinth",
      finish: "anchor",
      x: towerCenterX,
      y: plinthY,
      angle: 0,
      vx: 0,
      vy: 0,
      spin: 0,
      dynamic: false,
      shapeKind: "box",
      halfWidth: 1.45,
      halfHeight: 0.32,
      radius: 0,
      density: 1,
      friction: 0.72,
      restitution: 0.12,
    });

    const blockHalfW = 0.36;
    const blockHalfH = 0.24;
    const rowCounts = [3, 3, 2, 2, 1] as const;
    for (let row = 0; row < rowCounts.length; row++) {
      const count = rowCounts[row]!;
      const spacing = blockHalfW * 2.08;
      const y = plinthTop + blockHalfH + row * (blockHalfH * 2 + 0.004);
      for (let col = 0; col < count; col++) {
        const offset = (col - (count - 1) * 0.5) * spacing;
        bodies.push({
          key: Symbol(`tower-block-${row}-${col}`),
          role: "block",
          finish: (row + col) % 2 === 0 ? "slate" : "brass",
          x: towerCenterX + offset,
          y,
          angle: 0,
          vx: 0,
          vy: 0,
          spin: 0,
          dynamic: true,
          shapeKind: "box",
          halfWidth: blockHalfW,
          halfHeight: blockHalfH,
          radius: 0,
          density: 1.35,
          friction: 0.58,
          restitution: 0.18,
        });
      }
    }

    return { bodies, pins, trails };
  }

  #buildDoublePendulum(armScale: number): {
    bodies: InitialBodySpec[];
    pins: PinRecord[];
    trails: TrailTrack[];
  } {
    const bodies: InitialBodySpec[] = [this.#makeFloorSpec()];
    const pins: PinRecord[] = [];
    const trails: TrailTrack[] = [];

    const pivotX = 0;
    const pivotY = 3.55;
    const anchorKey = Symbol("double-pivot");
    bodies.push({
      key: anchorKey,
      role: "anchor",
      finish: "anchor",
      x: pivotX,
      y: pivotY,
      angle: 0,
      vx: 0,
      vy: 0,
      spin: 0,
      dynamic: false,
      shapeKind: "box",
      halfWidth: 0.36,
      halfHeight: 0.14,
      radius: 0,
      density: 1,
      friction: 0.4,
      restitution: 0.2,
    });

    const len1 = 1.48 * armScale;
    const len2 = 1.32 * armScale;
    // Near-inverted high-energy release angles for immediate chaotic flips.
    // Pure two-body revolute chain with contacts: false so the arms sweep
    // through full 360° chaotic inversions with zero self-collision.
    const angle1 = 2.26;
    const angle2 = 2.86;

    const arm1Key = Symbol("double-arm-1");
    const arm1X = pivotX + len1 * 0.5 * Math.sin(angle1);
    const arm1Y = pivotY - len1 * 0.5 * Math.cos(angle1);
    bodies.push({
      key: arm1Key,
      role: "link",
      finish: "steel",
      x: arm1X,
      y: arm1Y,
      angle: angle1,
      vx: 0,
      vy: 0,
      spin: 0.8,
      dynamic: true,
      shapeKind: "box",
      halfWidth: 0.09,
      halfHeight: len1 * 0.5 + 0.04,
      radius: 0,
      tipBob: { localY: -len1 * 0.5, radius: 0.22, finish: "steel" },
      density: 4.2,
      friction: 0.2,
      restitution: 0.25,
    });

    pins.push({
      key: Symbol("double-pin-root"),
      aKey: anchorKey,
      ax: 0,
      ay: 0,
      bKey: arm1Key,
      bx: 0,
      by: len1 * 0.5,
      contacts: false,
      style: "pivot",
    });

    const elbowX = pivotX + len1 * Math.sin(angle1);
    const elbowY = pivotY - len1 * Math.cos(angle1);

    const arm2Key = Symbol("double-arm-2");
    const arm2X = elbowX + len2 * 0.5 * Math.sin(angle2);
    const arm2Y = elbowY - len2 * 0.5 * Math.cos(angle2);
    bodies.push({
      key: arm2Key,
      role: "link",
      finish: "brass",
      x: arm2X,
      y: arm2Y,
      angle: angle2,
      vx: 0,
      vy: 0,
      spin: -1.8,
      dynamic: true,
      shapeKind: "box",
      halfWidth: 0.082,
      halfHeight: len2 * 0.5 + 0.04,
      radius: 0,
      tipBob: { localY: -len2 * 0.5, radius: 0.27, finish: "brass" },
      density: 4.8,
      friction: 0.2,
      restitution: 0.25,
    });

    pins.push({
      key: Symbol("double-pin-elbow"),
      aKey: arm1Key,
      ax: 0,
      ay: -len1 * 0.5,
      bKey: arm2Key,
      bx: 0,
      by: len2 * 0.5,
      contacts: false,
      style: "hinge",
    });

    trails.push(
      {
        bodyKey: arm1Key,
        localX: 0,
        localY: -len1 * 0.5,
        palette: "cyan",
        weight: 0.85,
        maxAgeMs: 3200,
        samples: [],
      },
      {
        bodyKey: arm2Key,
        localX: 0,
        localY: -len2 * 0.5,
        palette: "amber",
        weight: 1.0,
        maxAgeMs: 3600,
        samples: [],
      },
    );

    return { bodies, pins, trails };
  }

  #readAssembly(): AssemblyFrame {
    return requireAccepted(
      this.#world.read(this.#assemblyState),
      "read assembly",
    );
  }

  #pickBody(
    worldX: number,
    worldY: number,
  ): { bodyKey: symbol; localX: number; localY: number } | undefined {
    const frame = this.#readAssembly();
    let best:
      | { bodyKey: symbol; localX: number; localY: number; score: number }
      | undefined;

    for (const rec of this.#bodies.values()) {
      if (!rec.dynamic) continue;
      const pose = frame.get(rec.bodyId);
      if (!pose) continue;

      const dx = worldX - pose.x;
      const dy = worldY - pose.y;
      const cos = Math.cos(-pose.angle);
      const sin = Math.sin(-pose.angle);
      const lx = dx * cos - dy * sin;
      const ly = dx * sin + dy * cos;

      // Generous pick padding makes moving links & bobs tactile on touchscreens.
      const pad = rec.shapeKind === "disc" ? 0.22 : 0.18;
      if (rec.shapeKind === "disc") {
        const dist = Math.hypot(lx, ly);
        if (dist <= rec.radius + pad) {
          // Prefer bobs/spheres slightly over overlapping rods at pins.
          const priority =
            rec.role === "bob" ||
            rec.role === "wrecking-ball" ||
            rec.role === "sphere"
              ? 0.0
              : 0.1;
          const score = dist + priority;
          if (!best || score < best.score) {
            const clampedScale =
              dist > rec.radius && dist > 1e-4 ? rec.radius / dist : 1;
            best = {
              bodyKey: rec.key,
              localX: lx * clampedScale,
              localY: ly * clampedScale,
              score,
            };
          }
        }
      } else {
        const overX = Math.max(0, Math.abs(lx) - rec.halfWidth);
        const overY = Math.max(0, Math.abs(ly) - rec.halfHeight);
        let dist = Math.hypot(overX, overY);
        if (rec.tipBob) {
          const tipDist = Math.max(
            0,
            Math.hypot(lx, ly - rec.tipBob.localY) - rec.tipBob.radius,
          );
          dist = Math.min(dist, tipDist);
        }
        if (dist <= pad) {
          const score = dist + 0.08;
          if (!best || score < best.score) {
            best = {
              bodyKey: rec.key,
              localX: Math.max(-rec.halfWidth, Math.min(rec.halfWidth, lx)),
              localY: Math.max(-rec.halfHeight, Math.min(rec.halfHeight, ly)),
              score,
            };
          }
        }
      }
    }

    return best
      ? { bodyKey: best.bodyKey, localX: best.localX, localY: best.localY }
      : undefined;
  }

  /**
   * Grab a dynamic body under the pointer with a live spring-damper tether.
   * Returns true if a body was grabbed; false if empty space was clicked.
   */
  beginPointer(worldX: number, worldY: number): boolean {
    const picked = this.#pickBody(worldX, worldY);
    if (!picked) {
      this.#grab = undefined;
      return false;
    }
    this.#grab = {
      bodyKey: picked.bodyKey,
      localX: picked.localX,
      localY: picked.localY,
      targetX: worldX,
      targetY: worldY,
    };
    this.#hoveredKey = picked.bodyKey;
    return true;
  }

  movePointer(worldX: number, worldY: number): void {
    if (this.#grab) {
      this.#grab.targetX = worldX;
      this.#grab.targetY = worldY;
    } else {
      this.setHoverWorld(worldX, worldY);
    }
  }

  endPointer(): void {
    this.#grab = undefined;
  }

  get isGrabbing(): boolean {
    return this.#grab !== undefined;
  }

  /**
   * Dynamically spawn a heavy glowing sphere at the clicked world coordinate.
   */
  dropSphereAt(worldX: number, worldY: number): void {
    const clampedX = Math.max(-4.9, Math.min(4.9, worldX));
    const clampedY = Math.max(0.55, Math.min(6.0, worldY));

    // Recycle oldest dropped sphere if cap is reached.
    if (this.#droppedSphereKeys.length >= MAX_DROPPED_SPHERES) {
      const oldestKey = this.#droppedSphereKeys.shift();
      if (oldestKey) {
        const oldRec = this.#bodies.get(oldestKey);
        if (oldRec) {
          this.#world.set(this.#assemblyState, {
            kind: "remove",
            id: oldRec.bodyId,
          });
          this.#bodies.delete(oldestKey);
          this.#trails = this.#trails.filter((t) => t.bodyKey !== oldestKey);
        }
      }
    }

    const radius = 0.27 + (this.#nextRandom() - 0.5) * 0.08;
    const warm = this.#droppedSphereKeys.length % 2 === 0;
    const key = Symbol(`dropped-sphere-${this.#simTimeMs}`);
    const spec: InitialBodySpec = {
      key,
      role: "sphere",
      finish: warm ? "orb-amber" : "orb-cyan",
      x: clampedX,
      y: clampedY,
      angle: 0,
      vx: (this.#nextRandom() - 0.5) * 0.4,
      vy: -0.6,
      spin: (this.#nextRandom() - 0.5) * 1.6,
      dynamic: true,
      shapeKind: "disc",
      halfWidth: radius,
      halfHeight: radius,
      radius,
      density: 5.4,
      friction: 0.45,
      restitution: 0.52,
    };

    const built = buildBodyDescriptor(spec);
    const outcome = this.#world.set(this.#assemblyState, {
      kind: "add",
      body: built.body,
    });
    if (!outcome.accepted) return;

    const frame = this.#readAssembly();
    const bodyId = frame.member(key);
    if (!bodyId) return;

    this.#bodies.set(key, {
      key,
      bodyId,
      role: spec.role,
      finish: spec.finish,
      dynamic: true,
      shapeKind: "disc",
      halfWidth: radius,
      halfHeight: radius,
      radius,
      region: built.region,
      density: spec.density,
      friction: spec.friction,
      restitution: spec.restitution,
    });
    this.#droppedSphereKeys.push(key);
    this.#trails.push({
      bodyKey: key,
      localX: 0,
      localY: 0,
      palette: warm ? "amber" : "cyan",
      weight: 0.6,
      maxAgeMs: 1200,
      samples: [],
    });

    this.#rings.push({
      x: clampedX,
      y: clampedY,
      bornAtMs: this.#simTimeMs,
      durationMs: 360,
      radius: radius * 2.4,
      warm,
    });
  }

  #submitSubstepForces(frame: AssemblyFrame): void {
    const loads: Array<{ tag: string; force: BodyForce }> = [];

    // 1. Live spring-damper pointer grab via worldPoint() + pointVelocity().
    if (this.#grab) {
      const rec = this.#bodies.get(this.#grab.bodyKey);
      const pose = rec ? frame.get(rec.bodyId) : undefined;
      if (rec && pose) {
        const mass = pose.mass?.mass ?? 1;
        const localAnchor = {
          frame: { local: rec.bodyId },
          x: this.#grab.localX,
          y: this.#grab.localY,
        } as const;
        const anchorWorld = worldPoint(pose, localAnchor);
        const anchorVel = pointVelocity(pose, localAnchor);

        const stiffness = mass * 165;
        const damper = mass * 22;
        let fx =
          (this.#grab.targetX - anchorWorld.x) * stiffness -
          anchorVel.xPerSecond * damper;
        let fy =
          (this.#grab.targetY - anchorWorld.y) * stiffness -
          anchorVel.yPerSecond * damper;

        const maxForce = Math.max(95, mass * 240);
        const mag = Math.hypot(fx, fy);
        if (mag > maxForce) {
          const scale = maxForce / mag;
          fx *= scale;
          fy *= scale;
        }

        if (Number.isFinite(fx) && Number.isFinite(fy) && mag > 1e-4) {
          loads.push({
            tag: "spring-drag",
            force: {
              target: { id: rec.bodyId, accepts: "N" },
              x: { unit: "N", value: fx },
              y: { unit: "N", value: fy },
              at: localAnchor,
            },
          });
        }
      }
    }

    // 2. Viscous linear + rotational damping via BodyForce couples.
    if (this.#damping > 0.001) {
      const d = this.#damping;
      let idx = 0;
      for (const rec of this.#bodies.values()) {
        if (!rec.dynamic) continue;
        const pose = frame.get(rec.bodyId);
        if (!pose || pose.sleeping) continue;
        const mass = pose.mass?.mass ?? 1;
        const inertia = pose.mass?.inertia ?? 0.1;

        const speed = Math.hypot(pose.vx, pose.vy);
        if (speed > 1e-3) {
          const maxLinDrag = (mass * speed * 0.78) / SIM_DT_SEC;
          const linScale = Math.min(d * mass * speed, maxLinDrag) / speed;
          const fx = -pose.vx * linScale;
          const fy = -pose.vy * linScale;
          loads.push({
            tag: `damp-lin-${idx}`,
            force: {
              target: { id: rec.bodyId, accepts: "N" },
              x: { unit: "N", value: fx },
              y: { unit: "N", value: fy },
              at: { frame: { local: rec.bodyId }, x: 0, y: 0 },
            },
          });
        }

        const absSpin = Math.abs(pose.spin);
        if (absSpin > 1e-3) {
          const maxTorque = (inertia * absSpin * 0.78) / SIM_DT_SEC;
          const torque =
            -Math.sign(pose.spin) *
            Math.min(d * 1.15 * inertia * absSpin, maxTorque);
          const arm = 0.25;
          const coupleForce = torque / (2 * arm);
          // Opposing tangential forces at local (0, +arm) and (0, -arm) apply
          // pure rotational damping torque with zero net linear force.
          loads.push(
            {
              tag: `damp-rot-a-${idx}`,
              force: {
                target: { id: rec.bodyId, accepts: "N" },
                x: { unit: "N", value: -coupleForce },
                y: { unit: "N", value: 0 },
                at: { frame: { local: rec.bodyId }, x: 0, y: arm },
              },
            },
            {
              tag: `damp-rot-b-${idx}`,
              force: {
                target: { id: rec.bodyId, accepts: "N" },
                x: { unit: "N", value: coupleForce },
                y: { unit: "N", value: 0 },
                at: { frame: { local: rec.bodyId }, x: 0, y: -arm },
              },
            },
          );
        }
        idx++;
      }
    }

    if (loads.length === 0) return;

    this.#world.edit((d) => {
      for (const item of loads) {
        d.submit(this.#assemblyPort, item.tag, item.force, captureLoad);
      }
    });
  }

  #afterSubstep(): void {
    this.#simTimeMs += SIM_STEP_MS;
    this.#stepCounter++;
    const frame = this.#readAssembly();

    // Sample motion trails at a crisp 125 Hz cadence.
    if (this.#trailsEnabled && this.#stepCounter % TRAIL_SAMPLE_INTERVAL === 0) {
      for (const track of this.#trails) {
        const rec = this.#bodies.get(track.bodyKey);
        const pose = rec ? frame.get(rec.bodyId) : undefined;
        if (!rec || !pose) continue;

        const localPt = {
          frame: { local: rec.bodyId },
          x: track.localX,
          y: track.localY,
        } as const;
        const pt = worldPoint(pose, localPt);
        const vel = pointVelocity(pose, localPt);
        const speed = Math.hypot(vel.xPerSecond, vel.yPerSecond);

        const last = track.samples[track.samples.length - 1];
        if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) > 0.014) {
          track.samples.push({
            x: pt.x,
            y: pt.y,
            speed,
            bornAtMs: this.#simTimeMs,
          });
          if (track.samples.length > TRAIL_MAX_POINTS) {
            track.samples.shift();
          }
        }
      }
    }

    // Prune aged trail samples.
    for (const track of this.#trails) {
      while (
        track.samples.length > 0 &&
        this.#simTimeMs - track.samples[0]!.bornAtMs > track.maxAgeMs
      ) {
        track.samples.shift();
      }
    }

    // Harvest crisp contact impacts from Rapier's solved contact impulses.
    for (const contact of frame.contacts) {
      if (contact.kind !== "solved") continue;
      const impulseMag = Math.hypot(contact.impulse.x, contact.impulse.y);
      if (impulseMag < 0.75) continue;

      const patch = contact.patches[0];
      const hitPt = patch?.solverPoints[0];
      if (!hitPt) continue;

      const warm = impulseMag > 2.4;
      const sparkCount = Math.min(10, Math.max(2, Math.floor(impulseMag * 1.4)));
      const nx = patch.normal.x;
      const ny = patch.normal.y;
      const tx = -ny;
      const ty = nx;

      for (let i = 0; i < sparkCount; i++) {
        const spread = (this.#nextRandom() - 0.5) * 4.8;
        const bounce = (0.8 + this.#nextRandom() * 3.2) * (i % 2 === 0 ? 1 : -1);
        this.#sparks.push({
          x: hitPt.x,
          y: hitPt.y,
          vx: nx * bounce + tx * spread,
          vy: ny * bounce + ty * spread + 1.2,
          bornAtMs: this.#simTimeMs,
          maxLifeMs: 260 + this.#nextRandom() * 260,
          warm,
        });
      }

      if (impulseMag > 1.45) {
        this.#rings.push({
          x: hitPt.x,
          y: hitPt.y,
          bornAtMs: this.#simTimeMs,
          durationMs: 320,
          radius: Math.min(0.85, 0.2 + impulseMag * 0.08),
          warm,
        });
      }
    }

    // Advance short-lived cosmetic impact sparks under scene gravity.
    const nextSparks: ImpactSpark[] = [];
    for (const sp of this.#sparks) {
      const age = this.#simTimeMs - sp.bornAtMs;
      if (age >= sp.maxLifeMs) continue;
      sp.vy -= this.#gravity * SIM_DT_SEC;
      sp.x += sp.vx * SIM_DT_SEC;
      sp.y += sp.vy * SIM_DT_SEC;
      if (sp.y < FLOOR_Y) {
        sp.y = FLOOR_Y;
        sp.vy = Math.abs(sp.vy) * 0.42;
        sp.vx *= 0.72;
      }
      nextSparks.push(sp);
    }
    this.#sparks =
      nextSparks.length > MAX_IMPACT_SPARKS
        ? nextSparks.slice(nextSparks.length - MAX_IMPACT_SPARKS)
        : nextSparks;

    this.#rings = this.#rings
      .filter((r) => this.#simTimeMs - r.bornAtMs < r.durationMs)
      .slice(-MAX_IMPACT_RINGS);
  }

  step(hostDeltaMs: number): void {
    const clampedHost = Math.max(0, Math.min(40, hostDeltaMs));
    const maxSubsteps = 12;

    if (!this.#forcesQueued) {
      this.#submitSubstepForces(this.#readAssembly());
      this.#forcesQueued = true;
    }

    let report = this.#world.time.elapse(
      { unit: "host ms", value: clampedHost },
      1,
    );
    let steps = 0;

    while (report.accepted && report.completed > 0 && steps < maxSubsteps) {
      steps++;
      this.#forcesQueued = false;
      this.#afterSubstep();

      if (steps >= maxSubsteps) break;
      this.#submitSubstepForces(this.#readAssembly());
      this.#forcesQueued = true;
      report = this.#world.time.elapse({ unit: "host ms", value: 0 }, 1);
    }
  }

  snapshot(): StageSnapshot {
    const frame = this.#readAssembly();
    const bodies: RenderedBody[] = [];
    const poseByKey = new Map<symbol, Pose<BodyId>>();

    for (const rec of this.#bodies.values()) {
      const pose = frame.get(rec.bodyId);
      if (!pose) continue;
      poseByKey.set(rec.key, pose);
      bodies.push({
        key: rec.key,
        role: rec.role,
        finish: rec.finish,
        shapeKind: rec.shapeKind,
        halfWidth: rec.halfWidth,
        halfHeight: rec.halfHeight,
        radius: rec.radius,
        tipBob: rec.tipBob,
        x: pose.x,
        y: pose.y,
        angle: pose.angle,
        vx: pose.vx,
        vy: pose.vy,
        speed: Math.hypot(pose.vx, pose.vy),
        dynamic: rec.dynamic,
        hovered: this.#hoveredKey === rec.key && this.#grab === undefined,
        grabbed: this.#grab?.bodyKey === rec.key,
      });
    }

    const pins: RenderedPin[] = [];
    for (const pin of this.#pins) {
      const recA = this.#bodies.get(pin.aKey);
      const poseA = poseByKey.get(pin.aKey);
      const poseB = poseByKey.get(pin.bKey);
      if (!recA || !poseA) continue;
      const worldPin = worldPoint(poseA, {
        frame: { local: recA.bodyId },
        x: pin.ax,
        y: pin.ay,
      });
      const speedA = Math.abs(poseA.spin);
      const speedB = poseB ? Math.abs(poseB.spin) : 0;
      pins.push({
        x: worldPin.x,
        y: worldPin.y,
        style: pin.style,
        speed: Math.abs(speedB - speedA),
      });
    }

    const trails: RenderedTrail[] = this.#trailsEnabled
      ? this.#trails.map((track) => ({
          palette: track.palette,
          weight: track.weight,
          points: track.samples.map((s) => ({
            x: s.x,
            y: s.y,
            speed: s.speed,
            ageMs: Math.max(0, this.#simTimeMs - s.bornAtMs),
          })),
        }))
      : [];

    let dragTether: RenderedDragTether | undefined;
    if (this.#grab) {
      const rec = this.#bodies.get(this.#grab.bodyKey);
      const pose = poseByKey.get(this.#grab.bodyKey);
      if (rec && pose) {
        const anchor = worldPoint(pose, {
          frame: { local: rec.bodyId },
          x: this.#grab.localX,
          y: this.#grab.localY,
        });
        dragTether = {
          anchorX: anchor.x,
          anchorY: anchor.y,
          targetX: this.#grab.targetX,
          targetY: this.#grab.targetY,
          stretch: Math.hypot(
            this.#grab.targetX - anchor.x,
            this.#grab.targetY - anchor.y,
          ),
        };
      }
    }

    const sparks: RenderedImpactSpark[] = this.#sparks.map((sp) => ({
      x: sp.x,
      y: sp.y,
      vx: sp.vx,
      vy: sp.vy,
      life: Math.max(0, 1 - (this.#simTimeMs - sp.bornAtMs) / sp.maxLifeMs),
      warm: sp.warm,
    }));

    const rings: RenderedImpactRing[] = this.#rings.map((r) => ({
      x: r.x,
      y: r.y,
      progress: Math.min(1, (this.#simTimeMs - r.bornAtMs) / r.durationMs),
      radius: r.radius,
      warm: r.warm,
    }));

    return {
      preset: this.#preset,
      simTimeMs: this.#simTimeMs,
      bodies,
      pins,
      trails,
      sparks,
      rings,
      dragTether,
      trailsEnabled: this.#trailsEnabled,
    };
  }
}
