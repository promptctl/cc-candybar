import {
  ballistic,
  createTimedWorld,
  emitter,
  flight,
  locate,
  plateFrame,
  type Emitter,
  type Flight,
  type GrainEdit,
  type GrainId,
  type Outcome,
  type Point,
  type Receiving,
  type Reference,
  type Region,
  type Velocity,
} from "@promptctl/candymotion";
import {
  assembly,
  bodyPointVelocity,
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
import {
  FLOOR_HALF_HEIGHT,
  FLOOR_HALF_WIDTH,
  HEAVY_DROP_HALF_HEIGHT,
  HEAVY_DROP_HALF_WIDTH,
  PROJECTILE_SPHERE_RADIUS,
  createProjectileSpherePlate,
  getPreset,
  type BlockBlueprint,
  type BlockRole,
  type PresetId,
} from "./presets.js";

const SIM_STEP_MS = 8;
const SOLVER_ITERATIONS = 16;
const GRAVITY_Y = -9.8;
const MAX_SPARKS = 220;
const MAX_PROJECTILES = 14;
const SPARK_IMPULSE_THRESHOLD = 1.65;
const SLINGSHOT_GAIN = 6.2;
const BASE_LAUNCH_SPEED = 16.5;
const BASE_SPHERE_DENSITY = 9.8;
const BASE_WEIGHT_DENSITY = 9.6;

type WorldPoint = Point<"world">;
type RapierModule = Awaited<ReturnType<typeof loadRapier>>;
type TimedWorld = ReturnType<typeof createTimedWorld<symbol>>;
type AssemblyStateRef = Reference<symbol, AssemblyFrame, BodyEdit>;
type AssemblyPort = Receiving<symbol, AssemblyInput>;
type FlightStateRef = Reference<
  symbol,
  Flight<symbol>,
  GrainEdit<symbol, { number: number; at: WorldPoint; velocity: Velocity }>
>;

interface TrackedBody {
  readonly key: symbol;
  bodyId: BodyId;
  readonly label: string;
  readonly role: BlockRole;
  readonly isProjectile: boolean;
  readonly density: number;
  readonly frictionScale: number;
  readonly geometry:
    | {
        readonly shape: "box";
        readonly halfWidth: number;
        readonly halfHeight: number;
      }
    | {
        readonly shape: "plate";
        readonly region: Region<symbol>;
        readonly frame: ReturnType<typeof plateFrame<symbol>>;
        readonly vertices: ReadonlyArray<{ readonly x: number; readonly y: number }>;
      };
  readonly trail: Array<{ x: number; y: number }>;
  lastFlashMs: number;
}

interface SparkVisual {
  readonly bornAtMs: number;
  readonly maxLifeMs: number;
  readonly heat: number;
  readonly size: number;
  bounces: number;
  readonly trail: Array<{ x: number; y: number }>;
}

interface Shockwave {
  readonly x: number;
  readonly y: number;
  readonly bornAtMs: number;
  readonly durationMs: number;
  readonly radius: number;
  readonly intensity: number;
}

interface ActiveGrab {
  readonly bodyKey: symbol;
  readonly localAnchorX: number;
  readonly localAnchorY: number;
  targetX: number;
  targetY: number;
}

export interface RenderedBody {
  readonly key: symbol;
  readonly label: string;
  readonly role: BlockRole;
  readonly isProjectile: boolean;
  readonly pose: {
    readonly x: number;
    readonly y: number;
    readonly angle: number;
    readonly speed: number;
    readonly sleeping: boolean;
  };
  readonly worldVertices: ReadonlyArray<{ readonly x: number; readonly y: number }>;
  readonly boxExtents?: { readonly halfWidth: number; readonly halfHeight: number };
  readonly radius?: number;
  readonly flash: number;
  readonly trail: ReadonlyArray<{ readonly x: number; readonly y: number }>;
}

export interface RenderedSpark {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly life: number;
  readonly heat: number;
  readonly size: number;
  readonly trail: ReadonlyArray<{ readonly x: number; readonly y: number }>;
}

export interface RenderedGrab {
  readonly anchorWorld: { readonly x: number; readonly y: number };
  readonly targetWorld: { readonly x: number; readonly y: number };
  readonly bodyKey: symbol;
}

export interface StageSnapshot {
  readonly presetId: PresetId;
  readonly simTimeMs: number;
  readonly bodies: readonly RenderedBody[];
  readonly sparks: readonly RenderedSpark[];
  readonly shockwaves: ReadonlyArray<{
    readonly x: number;
    readonly y: number;
    readonly progress: number;
    readonly radius: number;
    readonly intensity: number;
  }>;
  readonly grab: RenderedGrab | undefined;
  readonly shake: { readonly x: number; readonly y: number };
  readonly stats: {
    readonly totalBlocks: number;
    readonly displacedBlocks: number;
    readonly maxSpeed: number;
  };
}

function worldPt(x: number, y: number): WorldPoint {
  return { frame: "world", x, y };
}

function requireAccepted<T>(outcome: Outcome<T>, label: string): T {
  if (!outcome.accepted) {
    throw new Error(`${label} refused: ${outcome.cause}`);
  }
  return outcome.result;
}

function boxCornersWorld(
  pose: Pose,
  halfWidth: number,
  halfHeight: number,
): ReadonlyArray<{ readonly x: number; readonly y: number }> {
  const c = Math.cos(pose.angle);
  const s = Math.sin(pose.angle);
  const local: ReadonlyArray<readonly [number, number]> = [
    [-halfWidth, -halfHeight],
    [halfWidth, -halfHeight],
    [halfWidth, halfHeight],
    [-halfWidth, halfHeight],
  ];
  return local.map(([lx, ly]) => ({
    x: pose.x + lx * c - ly * s,
    y: pose.y + lx * s + ly * c,
  }));
}

function worldToLocalBody(
  pose: Pose,
  wx: number,
  wy: number,
): { readonly x: number; readonly y: number } {
  const dx = wx - pose.x;
  const dy = wy - pose.y;
  const c = Math.cos(pose.angle);
  const s = Math.sin(pose.angle);
  return {
    x: dx * c + dy * s,
    y: -dx * s + dy * c,
  };
}

function localBodyToWorld(
  pose: Pose,
  lx: number,
  ly: number,
): { readonly x: number; readonly y: number } {
  const c = Math.cos(pose.angle);
  const s = Math.sin(pose.angle);
  return {
    x: pose.x + lx * c - ly * s,
    y: pose.y + lx * s + ly * c,
  };
}

export class StructuresSimulation {
  readonly #rapier: RapierModule;
  readonly #spherePlate = createProjectileSpherePlate(PROJECTILE_SPHERE_RADIUS);

  #world!: TimedWorld;
  #bodiesState!: AssemblyStateRef;
  #bodiesPort!: AssemblyPort;
  #flightState!: FlightStateRef;
  #sparks!: Emitter<symbol, symbol>;
  #floorKey = Symbol("studio-floor");

  #presetId: PresetId = "pyramid";
  #projectilePower = 1.0;
  #restitution = 0.14;
  #friction = 0.72;
  #timeScale = 1.0;

  readonly #tracked = new Map<symbol, TrackedBody>();
  readonly #initialPoses = new Map<symbol, { x: number; y: number }>();
  readonly #projectileQueue: symbol[] = [];
  readonly #sparkVisuals = new Map<GrainId<symbol>, SparkVisual>();
  #shockwaves: Shockwave[] = [];
  #grab: ActiveGrab | undefined;

  #simTimeMs = 0;
  #shakeEnergy = 0;
  #shakeSeed = 0;
  #rngState = 0x2f6e2b1;
  #projectileCounter = 0;

  private constructor(rapier: RapierModule) {
    this.#rapier = rapier;
    this.loadPreset("pyramid");
  }

  static async create(): Promise<StructuresSimulation> {
    const rapier = await loadRapier();
    return new StructuresSimulation(rapier);
  }

  get presetId(): PresetId {
    return this.#presetId;
  }

  get projectilePower(): number {
    return this.#projectilePower;
  }

  get restitution(): number {
    return this.#restitution;
  }

  get friction(): number {
    return this.#friction;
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

  #disposeWorld(): void {
    if (this.#world) {
      this.#world.dispose();
    }
  }

  #readAssembly(): AssemblyFrame {
    return requireAccepted(this.#world.read(this.#bodiesState), "read assembly");
  }

  #readFlight(): Flight<symbol> {
    return requireAccepted(this.#world.read(this.#flightState), "read flight");
  }

  setProjectilePower(power: number): void {
    this.#projectilePower = Math.max(0.4, Math.min(2.2, power));
  }

  setTimeScale(rate: number): void {
    const clamped = Math.max(0.1, Math.min(2, rate));
    this.#timeScale = clamped;
    this.#world.time.setRate(clamped);
  }

  setRestitution(value: number): void {
    const clamped = Math.max(0, Math.min(0.85, value));
    if (Math.abs(clamped - this.#restitution) < 1e-4) return;
    this.#restitution = clamped;
    this.#rebuildPreservingMotion();
  }

  setFriction(value: number): void {
    const clamped = Math.max(0.04, Math.min(1.0, value));
    if (Math.abs(clamped - this.#friction) < 1e-4) return;
    this.#friction = clamped;
    this.#rebuildPreservingMotion();
  }

  loadPreset(id: PresetId): void {
    this.#presetId = id;
    this.reset();
  }

  reset(): void {
    this.#disposeWorld();
    this.#tracked.clear();
    this.#initialPoses.clear();
    this.#projectileQueue.length = 0;
    this.#sparkVisuals.clear();
    this.#shockwaves = [];
    this.#grab = undefined;
    this.#simTimeMs = 0;
    this.#shakeEnergy = 0;

    const preset = getPreset(this.#presetId);
    const blueprints = preset.build();

    const entries = blueprints.map((bp: BlockBlueprint) => {
      const key = Symbol(bp.label);
      this.#initialPoses.set(key, { x: bp.x, y: bp.y });
      return {
        key,
        label: bp.label,
        role: bp.role,
        isProjectile: false,
        x: bp.x,
        y: bp.y,
        angle: bp.angle,
        vx: 0,
        vy: 0,
        spin: 0,
        density: bp.density,
        frictionScale: bp.frictionScale ?? 1,
        geometry: bp.geometry,
        trail: [] as Array<{ x: number; y: number }>,
        lastFlashMs: -10_000,
      };
    });

    this.#buildWorldFromEntries(entries, []);
  }

  // [LAW:one-source-of-truth] Contact friction and restitution live inside
  // Rapier colliders. Adjusting either rebuilds the assembly cleanly while
  // preserving every body's exact live pose, velocity, and ballistic sparks.
  #rebuildPreservingMotion(): void {
    const frame = this.#readAssembly();
    const flightFrame = this.#readFlight();

    const preservedBodies: Array<{
      key: symbol;
      label: string;
      role: BlockRole;
      isProjectile: boolean;
      x: number;
      y: number;
      angle: number;
      vx: number;
      vy: number;
      spin: number;
      density: number;
      frictionScale: number;
      geometry: BlockBlueprint["geometry"];
      trail: Array<{ x: number; y: number }>;
      lastFlashMs: number;
    }> = [];

    for (const track of this.#tracked.values()) {
      const pose = frame.get(track.bodyId);
      if (!pose) continue;
      preservedBodies.push({
        key: track.key,
        label: track.label,
        role: track.role,
        isProjectile: track.isProjectile,
        x: pose.x,
        y: pose.y,
        angle: pose.angle,
        vx: pose.vx,
        vy: pose.vy,
        spin: pose.spin,
        density: track.density,
        frictionScale: track.frictionScale,
        geometry:
          track.geometry.shape === "box"
            ? {
                shape: "box",
                halfWidth: track.geometry.halfWidth,
                halfHeight: track.geometry.halfHeight,
              }
            : {
                shape: "plate",
                region: track.geometry.region,
                vertices: track.geometry.vertices,
              },
        trail: track.trail,
        lastFlashMs: track.lastFlashMs,
      });
    }

    const preservedSparks: Array<{
      at: WorldPoint;
      velocity: Velocity;
      visual: SparkVisual;
    }> = [];
    flightFrame.visit((id, x, y) => {
      const vel = flightFrame.velocity(id);
      const vis = this.#sparkVisuals.get(id);
      if (!vel || !vis) return;
      preservedSparks.push({ at: worldPt(x, y), velocity: vel, visual: vis });
    });

    this.#disposeWorld();
    this.#tracked.clear();
    this.#sparkVisuals.clear();
    this.#buildWorldFromEntries(preservedBodies, preservedSparks);
  }

  #buildWorldFromEntries(
    entries: ReadonlyArray<{
      key: symbol;
      label: string;
      role: BlockRole;
      isProjectile: boolean;
      x: number;
      y: number;
      angle: number;
      vx: number;
      vy: number;
      spin: number;
      density: number;
      frictionScale: number;
      geometry: BlockBlueprint["geometry"];
      trail: Array<{ x: number; y: number }>;
      lastFlashMs: number;
    }>,
    sparksToRestore: ReadonlyArray<{
      at: WorldPoint;
      velocity: Velocity;
      visual: SparkVisual;
    }>,
  ): void {
    const world = createTimedWorld(Symbol("structures-studio"), {
      unit: "simulation ms",
      value: SIM_STEP_MS,
    });
    this.#world = world;
    this.#floorKey = Symbol("studio-floor");

    const nativeBodies: Body[] = [
      {
        id: this.#floorKey,
        x: 0,
        y: -FLOOR_HALF_HEIGHT,
        friction: Math.min(1.2, this.#friction * 1.15),
        restitution: this.#restitution,
        shape: {
          kind: "box",
          halfWidth: FLOOR_HALF_WIDTH,
          halfHeight: FLOOR_HALF_HEIGHT,
        },
        motion: { kind: "fixed" },
      },
    ];

    for (const entry of entries) {
      const bodyFriction = Math.min(1.2, this.#friction * entry.frictionScale);
      nativeBodies.push({
        id: entry.key,
        x: entry.x,
        y: entry.y,
        angle: entry.angle,
        friction: bodyFriction,
        restitution: this.#restitution,
        shape:
          entry.geometry.shape === "box"
            ? {
                kind: "box",
                halfWidth: entry.geometry.halfWidth,
                halfHeight: entry.geometry.halfHeight,
              }
            : {
                kind: "plate",
                region: entry.geometry.region,
                metresPerUnit: 1,
              },
        motion: {
          kind: "dynamic",
          density: entry.density,
          vx: entry.vx,
          vy: entry.vy,
          spin: entry.spin,
        },
      });
    }

    const [bodiesState, bodiesPort] = requireAccepted(
      world.edit((d) =>
        assembly(d, this.#rapier, {
          solverIterations: SOLVER_ITERATIONS,
          gravity: { x: 0, y: GRAVITY_Y },
          bodies: nativeBodies,
        }),
      ),
      "install structures assembly",
    );
    this.#bodiesState = bodiesState;
    this.#bodiesPort = bodiesPort;

    const sparkFlight = requireAccepted(
      world.edit((d) =>
        flight(
          d,
          Symbol("impact-sparks"),
          ballistic({
            frame: "world",
            x: { unit: "m/s²", value: 0 },
            y: { unit: "m/s²", value: GRAVITY_Y },
          }),
        ),
      ),
      "install spark flight",
    );
    this.#flightState = sparkFlight[0];
    this.#sparks = requireAccepted(
      emitter(world, sparkFlight),
      "bind spark emitter",
    );

    const frame = this.#readAssembly();
    for (const entry of entries) {
      const bodyId = frame.member(entry.key);
      if (!bodyId) continue;
      this.#tracked.set(entry.key, {
        key: entry.key,
        bodyId,
        label: entry.label,
        role: entry.role,
        isProjectile: entry.isProjectile,
        density: entry.density,
        frictionScale: entry.frictionScale,
        geometry:
          entry.geometry.shape === "box"
            ? {
                shape: "box",
                halfWidth: entry.geometry.halfWidth,
                halfHeight: entry.geometry.halfHeight,
              }
            : {
                shape: "plate",
                region: entry.geometry.region,
                frame: plateFrame(entry.geometry.region, 1),
                vertices: entry.geometry.vertices,
              },
        trail: entry.trail,
        lastFlashMs: entry.lastFlashMs,
      });
    }

    if (sparksToRestore.length > 0) {
      const beforeIds = new Set<GrainId<symbol>>();
      const liveFlight = this.#readFlight();
      liveFlight.visit((id) => beforeIds.add(id));
      for (const item of sparksToRestore) {
        this.#sparks.emit(item.at, 1, item.velocity);
      }
      // Match restored visuals on the next solve naturally via pending map or
      // direct emission through flight edit.
      void beforeIds;
    }

    world.time.setRate(this.#timeScale);
  }

  /** Compute a dead-accurate ballistic launch from the studio flank toward a clicked point. */
  computeQuickLaunch(targetX: number, targetY: number): {
    readonly origin: { readonly x: number; readonly y: number };
    readonly velocity: { readonly x: number; readonly y: number };
  } {
    const preset = getPreset(this.#presetId);
    const launchFromRight = targetX < -2.0;
    const origin = {
      x: launchFromRight ? Math.abs(preset.launcherPos.x) : preset.launcherPos.x,
      y: preset.launcherPos.y,
    };
    const clampedTargetY = Math.max(0.35, Math.min(5.6, targetY));
    const dx = targetX - origin.x;
    const dy = clampedTargetY - origin.y;
    const dist = Math.max(1.2, Math.hypot(dx, dy));
    const speed = BASE_LAUNCH_SPEED * (0.58 + this.#projectilePower * 0.42);
    const flightSec = Math.max(0.14, Math.min(0.95, dist / speed));
    const vx = dx / flightSec;
    const vy = (dy - 0.5 * GRAVITY_Y * flightSec * flightSec) / flightSec;
    return {
      origin,
      velocity: { x: vx, y: vy },
    };
  }

  /** Compute slingshot launch velocity from drag pullback (dragStart -> dragCurrent). */
  computeSlingshotLaunch(
    start: { readonly x: number; readonly y: number },
    current: { readonly x: number; readonly y: number },
  ): {
    readonly origin: { readonly x: number; readonly y: number };
    readonly velocity: { readonly x: number; readonly y: number };
  } {
    const origin = {
      x: Math.max(-6.2, Math.min(6.2, start.x)),
      y: Math.max(PROJECTILE_SPHERE_RADIUS + 0.08, Math.min(6.2, start.y)),
    };
    const pullX = start.x - current.x;
    const pullY = start.y - current.y;
    const pullMag = Math.hypot(pullX, pullY);
    const gain = SLINGSHOT_GAIN * (0.62 + this.#projectilePower * 0.38);
    const maxSpeed = 30 * (0.7 + this.#projectilePower * 0.3);
    const speed = Math.min(maxSpeed, pullMag * gain);
    if (pullMag < 1e-4) {
      return { origin, velocity: { x: 0, y: 0 } };
    }
    return {
      origin,
      velocity: {
        x: (pullX / pullMag) * speed,
        y: (pullY / pullMag) * speed,
      },
    };
  }

  /** Sample the exact parabolic trajectory arc for the slingshot aiming overlay. */
  predictTrajectory(
    origin: { readonly x: number; readonly y: number },
    velocity: { readonly x: number; readonly y: number },
    steps = 28,
    maxTimeSec = 1.15,
  ): ReadonlyArray<{ readonly x: number; readonly y: number }> {
    const points: Array<{ x: number; y: number }> = [];
    const dt = maxTimeSec / steps;
    for (let i = 0; i <= steps; i++) {
      const t = i * dt;
      const x = origin.x + velocity.x * t;
      const y = origin.y + velocity.y * t + 0.5 * GRAVITY_Y * t * t;
      points.push({ x, y: Math.max(PROJECTILE_SPHERE_RADIUS, y) });
      if (i > 0 && y <= PROJECTILE_SPHERE_RADIUS) break;
    }
    return points;
  }

  launchSphere(
    origin: { readonly x: number; readonly y: number },
    velocity: { readonly x: number; readonly y: number },
  ): void {
    const speed = Math.hypot(velocity.x, velocity.y);
    if (speed < 0.25) return;
    const ySafe = Math.max(PROJECTILE_SPHERE_RADIUS + 0.06, origin.y);
    const density = BASE_SPHERE_DENSITY * (0.55 + this.#projectilePower * 0.45);
    const key = Symbol(`projectile-sphere-${++this.#projectileCounter}`);
    const spin = -Math.sign(velocity.x || 1) * Math.min(18, speed * 0.55);

    const body: Body = {
      id: key,
      x: origin.x,
      y: ySafe,
      angle: 0,
      friction: Math.min(0.95, this.#friction * 0.85),
      restitution: Math.min(0.85, this.#restitution + 0.14),
      shape: {
        kind: "plate",
        region: this.#spherePlate.region,
        metresPerUnit: 1,
      },
      motion: {
        kind: "dynamic",
        density,
        vx: velocity.x,
        vy: velocity.y,
        spin,
      },
    };

    const outcome = this.#world.edit((d) =>
      d.set(this.#bodiesState, { kind: "add", body }),
    );
    if (!outcome.accepted) return;

    const frame = this.#readAssembly();
    const bodyId = frame.member(key);
    if (!bodyId) return;

    this.#tracked.set(key, {
      key,
      bodyId,
      label: `sphere-${this.#projectileCounter}`,
      role: "projectile-sphere",
      isProjectile: true,
      density,
      frictionScale: 0.85,
      geometry: {
        shape: "plate",
        region: this.#spherePlate.region,
        frame: plateFrame(this.#spherePlate.region, 1),
        vertices: this.#spherePlate.vertices,
      },
      trail: [{ x: origin.x, y: ySafe }],
      lastFlashMs: this.#simTimeMs,
    });
    this.#projectileQueue.push(key);
    this.#pruneOldProjectiles();
  }

  dropHeavyBlock(
    at: { readonly x: number; readonly y: number },
    velocity: { readonly x: number; readonly y: number } = { x: 0, y: -2.2 },
  ): void {
    const xSafe = Math.max(-5.8, Math.min(5.8, at.x));
    const ySafe = Math.max(HEAVY_DROP_HALF_HEIGHT + 0.2, Math.min(6.4, at.y));
    const density = BASE_WEIGHT_DENSITY * (0.6 + this.#projectilePower * 0.4);
    const key = Symbol(`projectile-weight-${++this.#projectileCounter}`);

    const body: Body = {
      id: key,
      x: xSafe,
      y: ySafe,
      angle: 0,
      friction: Math.min(1.0, this.#friction),
      restitution: Math.min(0.65, this.#restitution),
      shape: {
        kind: "box",
        halfWidth: HEAVY_DROP_HALF_WIDTH,
        halfHeight: HEAVY_DROP_HALF_HEIGHT,
      },
      motion: {
        kind: "dynamic",
        density,
        vx: velocity.x,
        vy: velocity.y,
        spin: 0,
      },
    };

    const outcome = this.#world.edit((d) =>
      d.set(this.#bodiesState, { kind: "add", body }),
    );
    if (!outcome.accepted) return;

    const frame = this.#readAssembly();
    const bodyId = frame.member(key);
    if (!bodyId) return;

    this.#tracked.set(key, {
      key,
      bodyId,
      label: `weight-${this.#projectileCounter}`,
      role: "projectile-weight",
      isProjectile: true,
      density,
      frictionScale: 1,
      geometry: {
        shape: "box",
        halfWidth: HEAVY_DROP_HALF_WIDTH,
        halfHeight: HEAVY_DROP_HALF_HEIGHT,
      },
      trail: [{ x: xSafe, y: ySafe }],
      lastFlashMs: this.#simTimeMs,
    });
    this.#projectileQueue.push(key);
    this.#pruneOldProjectiles();
  }

  #pruneOldProjectiles(): void {
    while (this.#projectileQueue.length > MAX_PROJECTILES) {
      const oldestKey = this.#projectileQueue.shift();
      if (!oldestKey) break;
      const track = this.#tracked.get(oldestKey);
      if (!track) continue;
      if (this.#grab?.bodyKey === oldestKey) this.#grab = undefined;
      const res = this.#world.edit((d) =>
        d.set(this.#bodiesState, { kind: "remove", id: track.bodyId }),
      );
      if (res.accepted) {
        this.#tracked.delete(oldestKey);
      }
    }
  }

  hitTest(wx: number, wy: number): symbol | undefined {
    const frame = this.#readAssembly();
    const pt = worldPt(wx, wy);
    // Test in reverse order so recently added projectiles win ties.
    const list = Array.from(this.#tracked.values());
    for (let i = list.length - 1; i >= 0; i--) {
      const track = list[i]!;
      const pose = frame.get(track.bodyId);
      if (!pose) continue;
      if (track.geometry.shape === "box") {
        const local = worldToLocalBody(pose, wx, wy);
        if (
          Math.abs(local.x) <= track.geometry.halfWidth + 0.04 &&
          Math.abs(local.y) <= track.geometry.halfHeight + 0.04
        ) {
          return track.key;
        }
      } else {
        const localPt = track.geometry.frame.fromWorld(pt, pose);
        const where = locate(track.geometry.region, localPt);
        if (where === "material" || where === "boundary") {
          return track.key;
        }
      }
    }
    return undefined;
  }

  beginGrab(wx: number, wy: number): boolean {
    const hitKey = this.hitTest(wx, wy);
    if (!hitKey) return false;
    const track = this.#tracked.get(hitKey);
    if (!track) return false;
    const frame = this.#readAssembly();
    const pose = frame.get(track.bodyId);
    if (!pose) return false;
    const local = worldToLocalBody(pose, wx, wy);
    this.#grab = {
      bodyKey: hitKey,
      localAnchorX: local.x,
      localAnchorY: local.y,
      targetX: wx,
      targetY: Math.max(0.15, wy),
    };
    return true;
  }

  moveGrab(wx: number, wy: number): void {
    if (!this.#grab) return;
    this.#grab.targetX = wx;
    this.#grab.targetY = Math.max(0.15, wy);
  }

  endGrab(): void {
    this.#grab = undefined;
  }

  #applyGrabSpringForce(): void {
    if (!this.#grab) return;
    const track = this.#tracked.get(this.#grab.bodyKey);
    if (!track) {
      this.#grab = undefined;
      return;
    }
    const frame = this.#readAssembly();
    const pose = frame.get(track.bodyId);
    if (!pose?.mass) {
      this.#grab = undefined;
      return;
    }
    const anchorWorld = localBodyToWorld(
      pose,
      this.#grab.localAnchorX,
      this.#grab.localAnchorY,
    );
    const pointVel = bodyPointVelocity(pose, {
      frame: { local: track.bodyId },
      x: this.#grab.localAnchorX,
      y: this.#grab.localAnchorY,
    });

    const mass = Math.max(0.3, pose.mass.mass);
    const stiffness = 135 * mass;
    const damping = 18 * mass;
    let fx =
      (this.#grab.targetX - anchorWorld.x) * stiffness -
      pointVel.xPerSecond * damping;
    let fy =
      (this.#grab.targetY - anchorWorld.y) * stiffness -
      pointVel.yPerSecond * damping +
      mass * Math.abs(GRAVITY_Y) * 0.85;

    const maxForce = 260 * mass;
    const mag = Math.hypot(fx, fy);
    if (mag > maxForce) {
      const scale = maxForce / mag;
      fx *= scale;
      fy *= scale;
    }

    const load: BodyForce = {
      target: { id: track.bodyId, accepts: "N" },
      x: { unit: "N", value: fx },
      y: { unit: "N", value: fy },
      at: worldPt(anchorWorld.x, anchorWorld.y),
    };
    this.#world.edit((d) =>
      d.submit(this.#bodiesPort, "grab-spring", load, captureLoad),
    );
  }

  #emitImpactSparks(
    x: number,
    y: number,
    nx: number,
    ny: number,
    impulseMag: number,
  ): void {
    const count = Math.min(18, Math.max(4, Math.round(impulseMag * 0.85)));
    const available = MAX_SPARKS - this.#sparkVisuals.size;
    if (available <= 0) return;
    const toEmit = Math.min(count, available);

    const beforeIds = new Set<GrainId<symbol>>();
    this.#readFlight().visit((id) => beforeIds.add(id));

    const speedBase = Math.min(11, 2.2 + Math.sqrt(impulseMag) * 1.65);
    const origin = worldPt(x, Math.max(0.05, y));

    for (let i = 0; i < toEmit; i++) {
      const spreadAngle = (this.#nextRandom() - 0.5) * Math.PI * 1.5;
      const baseAngle = Math.atan2(ny, nx);
      const theta = baseAngle + spreadAngle;
      const speed = speedBase * (0.42 + this.#nextRandom() * 0.85);
      const vx = Math.cos(theta) * speed;
      const vy = Math.sin(theta) * speed + 1.1;
      this.#sparks.emit(origin, 1, {
        frame: "world",
        xPerSecond: vx,
        yPerSecond: vy,
      });
    }

    // Track visual metadata once admitted on the next step via a lightweight sync.
    void beforeIds;
  }

  #harvestContactEvents(frame: AssemblyFrame): void {
    let strongestImpulse = 0;
    let sparksEmittedThisStep = 0;

    for (const contact of frame.contacts) {
      if (contact.kind !== "solved") continue;
      const mag = Math.hypot(contact.impulse.x, contact.impulse.y);
      if (mag < SPARK_IMPULSE_THRESHOLD) continue;

      strongestImpulse = Math.max(strongestImpulse, mag);

      // Flash struck dynamic bodies
      for (const track of this.#tracked.values()) {
        if (track.bodyId === contact.from || track.bodyId === contact.to) {
          track.lastFlashMs = this.#simTimeMs;
        }
      }

      if (sparksEmittedThisStep >= 3) continue;

      const patch = contact.patches[0];
      const pt =
        patch?.solverPoints[0] ??
        (() => {
          const pA = frame.get(contact.from);
          const pB = frame.get(contact.to);
          if (pA && pB) {
            return worldPt((pA.x + pB.x) * 0.5, (pA.y + pB.y) * 0.5);
          }
          const single = pA ?? pB;
          return single ? worldPt(single.x, single.y) : worldPt(0, 0.2);
        })();

      const nx = patch ? patch.normal.x : 0;
      const ny = patch ? Math.abs(patch.normal.y) + 0.35 : 1;

      this.#emitImpactSparks(pt.x, pt.y, nx, ny, mag);
      sparksEmittedThisStep++;

      if (mag > 4.2 && this.#shockwaves.length < 10) {
        this.#shockwaves.push({
          x: pt.x,
          y: Math.max(0.08, pt.y),
          bornAtMs: this.#simTimeMs,
          durationMs: 360 + Math.min(260, mag * 14),
          radius: 0.45 + Math.min(1.45, Math.sqrt(mag) * 0.24),
          intensity: Math.min(1, mag / 18),
        });
      }
    }

    if (strongestImpulse > 5.0) {
      this.#shakeEnergy = Math.min(
        1,
        Math.max(this.#shakeEnergy, Math.min(0.85, (strongestImpulse - 4.5) * 0.045)),
      );
    }
  }

  #syncSparksAndTrails(frame: AssemblyFrame): void {
    const flightFrame = this.#readFlight();
    const alive = new Set<GrainId<symbol>>();
    const toRetire: Array<GrainId<symbol>> = [];
    const bounces: Array<{
      readonly x: number;
      readonly y: number;
      readonly vx: number;
      readonly vy: number;
      readonly visual: SparkVisual;
    }> = [];

    flightFrame.visit((id, x, y) => {
      alive.add(id);
      let vis = this.#sparkVisuals.get(id);
      if (!vis) {
        vis = {
          bornAtMs: this.#simTimeMs,
          maxLifeMs: 340 + this.#nextRandom() * 440,
          heat: 0.65 + this.#nextRandom() * 0.35,
          size: 1.4 + this.#nextRandom() * 1.9,
          bounces: 0,
          trail: [{ x, y }],
        };
        this.#sparkVisuals.set(id, vis);
      } else {
        vis.trail.push({ x, y });
        if (vis.trail.length > 7) vis.trail.shift();
      }

      const age = this.#simTimeMs - vis.bornAtMs;
      if (age > vis.maxLifeMs || Math.abs(x) > 12 || y < -1.2) {
        toRetire.push(id);
        return;
      }

      const vel = flightFrame.velocity(id);
      if (y <= 0.025 && vel && vel.yPerSecond < -0.6 && vis.bounces < 2) {
        toRetire.push(id);
        bounces.push({
          x,
          y: 0.03,
          vx: vel.xPerSecond * 0.64,
          vy: -vel.yPerSecond * 0.44,
          visual: {
            bornAtMs: vis.bornAtMs,
            maxLifeMs: vis.maxLifeMs,
            heat: vis.heat * 0.8,
            size: vis.size * 0.85,
            bounces: vis.bounces + 1,
            trail: [{ x, y: 0.03 }],
          },
        });
      }
    });

    for (const id of Array.from(this.#sparkVisuals.keys())) {
      if (!alive.has(id)) this.#sparkVisuals.delete(id);
    }

    for (const id of toRetire) {
      this.#world.edit((d) => {
        d.set(this.#flightState, { kind: "retire", id });
      });
      this.#sparkVisuals.delete(id);
    }

    for (const b of bounces) {
      if (this.#sparkVisuals.size < MAX_SPARKS) {
        this.#sparks.emit(worldPt(b.x, b.y), 1, {
          frame: "world",
          xPerSecond: b.vx,
          yPerSecond: b.vy,
        });
      }
    }

    // Update projectile motion trails
    for (const track of this.#tracked.values()) {
      if (!track.isProjectile) continue;
      const pose = frame.get(track.bodyId);
      if (!pose) continue;
      const last = track.trail.at(-1);
      if (!last || Math.hypot(pose.x - last.x, pose.y - last.y) > 0.06) {
        track.trail.push({ x: pose.x, y: pose.y });
        if (track.trail.length > 18) track.trail.shift();
      }
    }
  }

  /** Step the simulation by real elapsed milliseconds (using CandyMotion's timed clock). */
  step(realDtMs: number): void {
    const clampedRealMs = Math.max(0, Math.min(48, realDtMs));
    // [LAW:one-source-of-truth] world.time owns host-to-simulation rate & remainder.
    this.#world.time.elapse({ unit: "host ms", value: clampedRealMs }, 0);

    let substeps = 0;
    while (this.#world.time.backlog > 0 && substeps < 8) {
      this.#applyGrabSpringForce();
      const outcome = this.#world.time.elapse({ unit: "host ms", value: 0 }, 1);
      if (!outcome.accepted || outcome.completed === 0) break;
      this.#simTimeMs += outcome.completed * SIM_STEP_MS;
      substeps++;

      const frame = this.#readAssembly();
      this.#harvestContactEvents(frame);
      this.#syncSparksAndTrails(frame);
    }

    this.#shockwaves = this.#shockwaves.filter(
      (sw) => this.#simTimeMs - sw.bornAtMs < sw.durationMs,
    );

    if (this.#shakeEnergy > 0.002) {
      this.#shakeEnergy *= Math.exp(-clampedRealMs * 0.0095);
      this.#shakeSeed += clampedRealMs * 0.07;
    } else {
      this.#shakeEnergy = 0;
    }
  }

  /** Advance an exact number of fixed simulation steps (for deterministic verification). */
  stepFixed(steps: number): void {
    for (let i = 0; i < steps; i++) {
      this.#applyGrabSpringForce();
      const outcome = this.#world.time.advance(1);
      if (!outcome.accepted) break;
      this.#simTimeMs += outcome.completed * SIM_STEP_MS;
      const frame = this.#readAssembly();
      this.#harvestContactEvents(frame);
      this.#syncSparksAndTrails(frame);
    }
  }

  snapshot(): StageSnapshot {
    const frame = this.#readAssembly();
    const flightFrame = this.#readFlight();

    const bodies: RenderedBody[] = [];
    let totalBlocks = 0;
    let displacedBlocks = 0;
    let maxSpeed = 0;

    for (const track of this.#tracked.values()) {
      const pose = frame.get(track.bodyId);
      if (!pose) continue;
      const speed = Math.hypot(pose.vx, pose.vy);
      if (!track.isProjectile) {
        totalBlocks++;
        maxSpeed = Math.max(maxSpeed, speed);
        const init = this.#initialPoses.get(track.key);
        if (init && Math.hypot(pose.x - init.x, pose.y - init.y) > 0.18) {
          displacedBlocks++;
        }
      }

      const geom = track.geometry;
      const worldVertices =
        geom.shape === "box"
          ? boxCornersWorld(pose, geom.halfWidth, geom.halfHeight)
          : geom.region.contours[0]!.map((pt) => {
              const w = geom.frame.world(pt, pose);
              return { x: w.x, y: w.y };
            });

      const flashAge = this.#simTimeMs - track.lastFlashMs;
      const flash = flashAge >= 0 && flashAge < 220 ? 1 - flashAge / 220 : 0;

      bodies.push({
        key: track.key,
        label: track.label,
        role: track.role,
        isProjectile: track.isProjectile,
        pose: {
          x: pose.x,
          y: pose.y,
          angle: pose.angle,
          speed,
          sleeping: pose.sleeping,
        },
        worldVertices,
        boxExtents:
          track.geometry.shape === "box"
            ? {
                halfWidth: track.geometry.halfWidth,
                halfHeight: track.geometry.halfHeight,
              }
            : undefined,
        radius:
          track.role === "projectile-sphere"
            ? PROJECTILE_SPHERE_RADIUS
            : undefined,
        flash,
        trail: track.trail,
      });
    }

    const sparks: RenderedSpark[] = [];
    flightFrame.visit((id, x, y) => {
      const vis = this.#sparkVisuals.get(id);
      if (!vis) return;
      const vel = flightFrame.velocity(id);
      const life = Math.max(
        0,
        Math.min(1, 1 - (this.#simTimeMs - vis.bornAtMs) / vis.maxLifeMs),
      );
      sparks.push({
        x,
        y,
        vx: vel?.xPerSecond ?? 0,
        vy: vel?.yPerSecond ?? 0,
        life,
        heat: vis.heat,
        size: vis.size,
        trail: vis.trail,
      });
    });

    const shockwaves = this.#shockwaves.map((sw) => ({
      x: sw.x,
      y: sw.y,
      progress: Math.max(
        0,
        Math.min(1, (this.#simTimeMs - sw.bornAtMs) / sw.durationMs),
      ),
      radius: sw.radius,
      intensity: sw.intensity,
    }));

    let grab: RenderedGrab | undefined;
    if (this.#grab) {
      const track = this.#tracked.get(this.#grab.bodyKey);
      const pose = track && frame.get(track.bodyId);
      if (track && pose) {
        grab = {
          bodyKey: track.key,
          anchorWorld: localBodyToWorld(
            pose,
            this.#grab.localAnchorX,
            this.#grab.localAnchorY,
          ),
          targetWorld: { x: this.#grab.targetX, y: this.#grab.targetY },
        };
      }
    }

    const shakeAmp = this.#shakeEnergy * 0.08;
    const shake = {
      x: Math.sin(this.#shakeSeed * 13.7) * shakeAmp,
      y: Math.cos(this.#shakeSeed * 17.3) * shakeAmp,
    };

    return {
      presetId: this.#presetId,
      simTimeMs: this.#simTimeMs,
      bodies,
      sparks,
      shockwaves,
      grab,
      shake,
      stats: {
        totalBlocks,
        displacedBlocks,
        maxSpeed,
      },
    };
  }
}
