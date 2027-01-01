import {
  Region,
  area,
  ballistic,
  createTimedWorld,
  cut,
  dividePlate,
  emitter,
  flight,
  fracturePlate,
  locate,
  measure,
  plateFrame,
  plateMass,
  worldPoint,
  type CutEdge,
  type Division,
  type Emitter,
  type Flight,
  type GrainEdit,
  type GrainId,
  type Outcome,
  type Point,
  type Receiving,
  type Reference,
  type Velocity,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  loadRapier,
  onCarrier,
  separating,
  type AssemblyFrame,
  type AssemblyInput,
  type Body,
  type BodyEdit,
  type BodyId,
  type BodyImpulse,
  type Pose,
} from "@promptctl/candymotion/rapier";
import { getMaterialLook, type MaterialId } from "./materials.js";

const PLATE_FRAME = Symbol("architectural plate");
const METRES_PER_UNIT = 1;
const SIM_STEP_MS = 8;
const FLOOR_Y = 0;
const CEILING_Y = 6.2;
const PLATE_CENTER_Y = 3.45;
const MIN_FRACTURE_AREA = 0.15;
const MIN_CHILD_AREA = 0.035;
const MAX_SPARKS = 240;

type PlatePoint = Point<typeof PLATE_FRAME>;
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

interface CableTrack {
  readonly index: 0 | 1;
  readonly ceilingX: number;
  readonly ceilingId: BodyId;
  readonly cableBodyId: BodyId;
  readonly cableHalfHeight: number;
  readonly platePinKey: symbol;
  readonly anchorLocal: PlatePoint;
  attachedShardKey: symbol | undefined;
}

interface FreshSeam {
  readonly start: PlatePoint;
  readonly end: PlatePoint;
  readonly createdAtMs: number;
}

interface ShardTrack {
  readonly key: symbol;
  bodyId: BodyId;
  readonly region: Region<typeof PLATE_FRAME>;
  readonly frame: ReturnType<typeof plateFrame<typeof PLATE_FRAME>>;
  readonly area: number;
  readonly generation: number;
  readonly freshSeams: FreshSeam[];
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
  readonly kind: "strike" | "slice" | "miss";
}

interface PendingImpulse {
  readonly shardKey: symbol;
  readonly xNs: number;
  readonly yNs: number;
  readonly atWorld: WorldPoint;
}

interface PendingCascade {
  readonly shardKey: symbol;
  readonly impactWorld: WorldPoint;
  readonly energy: number;
  readonly angleRad: number;
}

export interface RenderedShard {
  readonly key: symbol;
  readonly contours: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>;
  readonly pose: { x: number; y: number; angle: number; speed: number };
  readonly area: number;
  readonly freshSeams: ReadonlyArray<{
    readonly a: { x: number; y: number };
    readonly b: { x: number; y: number };
    readonly glow: number;
  }>;
  readonly grommets: ReadonlyArray<{ x: number; y: number }>;
}

export interface RenderedCable {
  readonly top: { x: number; y: number };
  readonly bottom: { x: number; y: number };
  readonly attached: boolean;
}

export interface RenderedSpark {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly life: number;
  readonly heat: number;
  readonly size: number;
  readonly trail: ReadonlyArray<{ x: number; y: number }>;
}

export interface SlicePreviewSegment {
  readonly a: { x: number; y: number };
  readonly b: { x: number; y: number };
}

export interface StageSnapshot {
  readonly simTimeMs: number;
  readonly shards: readonly RenderedShard[];
  readonly cables: readonly RenderedCable[];
  readonly sparks: readonly RenderedSpark[];
  readonly shockwaves: ReadonlyArray<{
    readonly x: number;
    readonly y: number;
    readonly progress: number;
    readonly radius: number;
    readonly kind: "strike" | "slice" | "miss";
  }>;
  readonly shake: { readonly x: number; readonly y: number };
  readonly intact: boolean;
}

function platePoint(x: number, y: number): PlatePoint {
  return { frame: PLATE_FRAME, x, y };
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

// Dyadic coordinates keep exact rational geometry in Region/cut/fracturePlate fast.
function createArchitecturalPlate(): Region<typeof PLATE_FRAME> {
  const contour: PlatePoint[] = [
    platePoint(-1.875, -1.125),
    platePoint(1.875, -1.125),
    platePoint(2.0, -1.0),
    platePoint(2.0, 1.0),
    platePoint(1.875, 1.125),
    platePoint(-1.875, 1.125),
    platePoint(-2.0, 1.0),
    platePoint(-2.0, -1.0),
  ];
  return new Region(PLATE_FRAME, [contour]);
}

const ANCHOR_LEFT = platePoint(-1.375, 0.9375);
const ANCHOR_RIGHT = platePoint(1.375, 0.9375);

export class FractureSimulation {
  readonly #rapier: RapierModule;
  #world!: TimedWorld;
  #assemblyState!: AssemblyStateRef;
  #assemblyPort!: AssemblyPort;
  #flightState!: FlightStateRef;
  #sparksEmitter!: Emitter<symbol, symbol>;

  #shards = new Map<symbol, ShardTrack>();
  #cables: CableTrack[] = [];
  #sparkVisuals = new Map<GrainId<symbol>, SparkVisual>();
  #shockwaves: Shockwave[] = [];
  #pendingImpulses: PendingImpulse[] = [];
  #pendingCascades: PendingCascade[] = [];

  #gravity = 9.8;
  #timeScale = 1;
  #materialId: MaterialId = "obsidian";
  #simTimeMs = 0;
  #shakeEnergy = 0;
  #shakeSeed = 0;
  #rngState = 0x5f3759df;

  private constructor(rapier: RapierModule) {
    this.#rapier = rapier;
    this.reset();
  }

  static async create(): Promise<FractureSimulation> {
    const rapier = await loadRapier();
    return new FractureSimulation(rapier);
  }

  get gravity(): number {
    return this.#gravity;
  }

  get timeScale(): number {
    return this.#timeScale;
  }

  get materialId(): MaterialId {
    return this.#materialId;
  }

  #nextRandom(): number {
    // Deterministic xorshift32 for crisp spark spread and oblique crack angles.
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

  reset(): void {
    this.#disposeWorld();
    this.#shards.clear();
    this.#cables = [];
    this.#sparkVisuals.clear();
    this.#shockwaves = [];
    this.#pendingImpulses = [];
    this.#pendingCascades = [];
    this.#simTimeMs = 0;
    this.#shakeEnergy = 0;

    const plateRegion = createArchitecturalPlate();
    const plateKey = Symbol("plate-root");
    const mat = getMaterialLook(this.#materialId);

    this.#buildWorldFromState(
      [
        {
          key: plateKey,
          region: plateRegion,
          x: 0,
          y: PLATE_CENTER_Y,
          angle: 0,
          vx: 0,
          vy: 0,
          spin: 0,
          generation: 0,
          freshSeams: [],
          density: mat.density,
          friction: mat.friction,
          restitution: mat.restitution,
        },
      ],
      [
        { index: 0, anchorLocal: ANCHOR_LEFT, attachedShardKey: plateKey },
        { index: 1, anchorLocal: ANCHOR_RIGHT, attachedShardKey: plateKey },
      ],
      [],
    );
  }

  setTimeScale(rate: number): void {
    const clamped = Math.max(0.05, Math.min(2, rate));
    this.#timeScale = clamped;
    this.#world.time.setRate(clamped);
  }

  setMaterial(id: MaterialId): void {
    if (this.#materialId === id) return;
    this.#materialId = id;
    this.#rebuildPreservingMotion();
  }

  setGravity(gravity: number): void {
    const clamped = Math.max(0, Math.min(20, gravity));
    if (Math.abs(clamped - this.#gravity) < 1e-4) return;
    this.#gravity = clamped;
    this.#rebuildPreservingMotion();
  }

  // [LAW:one-source-of-truth] Gravity and material properties live inside the
  // Rapier assembly and ballistic flight; changing them rebuilds both cleanly
  // while preserving every live shard pose, cable attachment, and spark grain.
  #rebuildPreservingMotion(): void {
    const frame = this.#readAssembly();
    const flightFrame = this.#readFlight();
    const mat = getMaterialLook(this.#materialId);

    const preservedShards: Array<{
      key: symbol;
      region: Region<typeof PLATE_FRAME>;
      x: number;
      y: number;
      angle: number;
      vx: number;
      vy: number;
      spin: number;
      generation: number;
      freshSeams: FreshSeam[];
      density: number;
      friction: number;
      restitution: number;
    }> = [];

    for (const shard of this.#shards.values()) {
      const pose = frame.get(shard.bodyId);
      if (!pose) continue;
      preservedShards.push({
        key: shard.key,
        region: shard.region,
        x: pose.x,
        y: pose.y,
        angle: pose.angle,
        vx: pose.vx,
        vy: pose.vy,
        spin: pose.spin,
        generation: shard.generation,
        freshSeams: shard.freshSeams,
        density: mat.density,
        friction: mat.friction,
        restitution: mat.restitution,
      });
    }

    const preservedCables = this.#cables.map((c) => {
      const cablePose = frame.get(c.cableBodyId);
      return {
        index: c.index,
        anchorLocal: c.anchorLocal,
        attachedShardKey: c.attachedShardKey,
        pose: cablePose
          ? {
              x: cablePose.x,
              y: cablePose.y,
              angle: cablePose.angle,
              vx: cablePose.vx,
              vy: cablePose.vy,
              spin: cablePose.spin,
            }
          : undefined,
      };
    });

    const preservedSparks: Array<{
      at: WorldPoint;
      velocity: Velocity;
      visual: SparkVisual;
    }> = [];
    flightFrame.visit((id, x, y) => {
      const vel = flightFrame.velocity(id);
      const vis = this.#sparkVisuals.get(id);
      if (!vel || !vis) return;
      preservedSparks.push({
        at: worldPt(x, y),
        velocity: vel,
        visual: vis,
      });
    });

    this.#disposeWorld();
    this.#buildWorldFromState(preservedShards, preservedCables, preservedSparks);
  }

  #buildWorldFromState(
    shards: ReadonlyArray<{
      key: symbol;
      region: Region<typeof PLATE_FRAME>;
      x: number;
      y: number;
      angle: number;
      vx: number;
      vy: number;
      spin: number;
      generation: number;
      freshSeams: FreshSeam[];
      density: number;
      friction: number;
      restitution: number;
    }>,
    cables: ReadonlyArray<{
      index: 0 | 1;
      anchorLocal: PlatePoint;
      attachedShardKey: symbol | undefined;
      pose?: {
        x: number;
        y: number;
        angle: number;
        vx: number;
        vy: number;
        spin: number;
      };
    }>,
    sparks: ReadonlyArray<{
      at: WorldPoint;
      velocity: Velocity;
      visual: SparkVisual;
    }>,
  ): void {
    const world = createTimedWorld(Symbol("fracture-studio"), {
      unit: "simulation ms",
      value: SIM_STEP_MS,
    });
    world.time.setRate(this.#timeScale);

    const floorKey = Symbol("studio-floor");
    const leftWallKey = Symbol("studio-wall-left");
    const rightWallKey = Symbol("studio-wall-right");
    const ceilingKeys = [Symbol("ceiling-left"), Symbol("ceiling-right")] as const;
    const cableKeys = [Symbol("cable-left"), Symbol("cable-right")] as const;

    const anchorYWorld = PLATE_CENTER_Y + ANCHOR_LEFT.y;
    const cableHalfHeight = (CEILING_Y - anchorYWorld) / 2;
    const defaultCableY = (CEILING_Y + anchorYWorld) / 2;

    const bodies: Body[] = [
      {
        id: floorKey,
        x: 0,
        y: FLOOR_Y - 0.4,
        friction: 0.72,
        restitution: 0.25,
        shape: { kind: "box", halfWidth: 14, halfHeight: 0.4 },
        motion: { kind: "fixed" },
      },
      {
        id: leftWallKey,
        x: -7.4,
        y: 3.5,
        friction: 0.4,
        restitution: 0.35,
        shape: { kind: "box", halfWidth: 0.4, halfHeight: 6 },
        motion: { kind: "fixed" },
      },
      {
        id: rightWallKey,
        x: 7.4,
        y: 3.5,
        friction: 0.4,
        restitution: 0.35,
        shape: { kind: "box", halfWidth: 0.4, halfHeight: 6 },
        motion: { kind: "fixed" },
      },
    ];

    for (const c of cables) {
      const ceilingX = c.anchorLocal.x;
      bodies.push({
        id: ceilingKeys[c.index],
        x: ceilingX,
        y: CEILING_Y,
        sensor: true,
        shape: { kind: "box", halfWidth: 0.08, halfHeight: 0.08 },
        motion: { kind: "fixed" },
      });
      bodies.push({
        id: cableKeys[c.index],
        x: c.pose?.x ?? ceilingX,
        y: c.pose?.y ?? defaultCableY,
        angle: c.pose?.angle ?? 0,
        sensor: true,
        shape: { kind: "box", halfWidth: 0.025, halfHeight: cableHalfHeight },
        motion: {
          kind: "dynamic",
          density: 0.45,
          vx: c.pose?.vx ?? 0,
          vy: c.pose?.vy ?? 0,
          spin: c.pose?.spin ?? 0,
        },
      });
    }

    for (const s of shards) {
      bodies.push({
        id: s.key,
        x: s.x,
        y: s.y,
        angle: s.angle,
        friction: s.friction,
        restitution: s.restitution,
        shape: {
          kind: "plate",
          region: s.region,
          metresPerUnit: METRES_PER_UNIT,
        },
        motion: {
          kind: "dynamic",
          density: s.density,
          vx: s.vx,
          vy: s.vy,
          spin: s.spin,
        },
      });
    }

    const [assemblyState, assemblyPort] = requireAccepted(
      world.edit((d) =>
        assembly(d, this.#rapier, {
          gravity: { x: 0, y: -this.#gravity },
          solverIterations: 16,
          bodies,
        }),
      ),
      "install assembly",
    );

    const installedFlight = requireAccepted(
      world.edit((d) =>
        flight(
          d,
          Symbol("incandescent-sparks"),
          ballistic({
            frame: "world",
            x: { unit: "m/s²", value: 0 },
            y: { unit: "m/s²", value: -this.#gravity },
          }),
        ),
      ),
      "install ballistic flight",
    );
    const sparksEmitter = requireAccepted(
      emitter(world, installedFlight),
      "bind spark emitter",
    );

    const initialFrame = requireAccepted(
      world.read(assemblyState),
      "read initial assembly",
    );

    this.#world = world;
    this.#assemblyState = assemblyState;
    this.#assemblyPort = assemblyPort;
    this.#flightState = installedFlight[0];
    this.#sparksEmitter = sparksEmitter;

    this.#shards.clear();
    for (const s of shards) {
      const bodyId = initialFrame.member(s.key);
      if (!bodyId) continue;
      this.#shards.set(s.key, {
        key: s.key,
        bodyId,
        region: s.region,
        frame: plateFrame(s.region, METRES_PER_UNIT),
        area: area(s.region),
        generation: s.generation,
        freshSeams: s.freshSeams,
      });
    }

    this.#cables = [];
    for (const c of cables) {
      const ceilingId = initialFrame.member(ceilingKeys[c.index])!;
      const cableBodyId = initialFrame.member(cableKeys[c.index])!;
      const topPinKey = Symbol(`ceiling-pin-${c.index}`);
      const platePinKey = Symbol(`plate-pin-${c.index}`);

      requireAccepted(
        world.set(assemblyState, {
          kind: "pin",
          key: topPinKey,
          a: { frame: { local: ceilingId }, x: 0, y: 0 },
          b: { frame: { local: cableBodyId }, x: 0, y: cableHalfHeight },
          contacts: false,
        }),
        "pin cable to ceiling",
      );

      let attachedKey = c.attachedShardKey;
      const attachedShard = attachedKey
        ? this.#shards.get(attachedKey)
        : undefined;
      if (attachedShard) {
        const pinOutcome = world.set(assemblyState, {
          kind: "pin",
          key: platePinKey,
          a: { frame: { local: cableBodyId }, x: 0, y: -cableHalfHeight },
          b: attachedShard.frame.on(attachedShard.bodyId, c.anchorLocal),
          contacts: false,
        });
        if (!pinOutcome.accepted) {
          attachedKey = undefined;
        }
      } else {
        attachedKey = undefined;
      }

      this.#cables.push({
        index: c.index,
        ceilingX: c.anchorLocal.x,
        ceilingId,
        cableBodyId,
        cableHalfHeight,
        platePinKey,
        anchorLocal: c.anchorLocal,
        attachedShardKey: attachedKey,
      });
    }

    this.#sparkVisuals.clear();
    if (sparks.length > 0) {
      const emitOutcome = world.set(this.#flightState, {
        kind: "emit",
        grains: sparks.map((sp, i) => ({
          number: i,
          at: sp.at,
          velocity: sp.velocity,
        })),
      });
      if (emitOutcome.accepted) {
        const afterEmit = this.#readFlight();
        sparks.forEach((sp, i) => {
          const id = afterEmit.member(i);
          if (id) this.#sparkVisuals.set(id, sp.visual);
        });
      }
    }
  }

  #readAssembly(): AssemblyFrame {
    return requireAccepted(
      this.#world.read(this.#assemblyState),
      "read assembly",
    );
  }

  #readFlight(): Flight<symbol> {
    return requireAccepted(this.#world.read(this.#flightState), "read flight");
  }

  hitTest(worldX: number, worldY: number): symbol | undefined {
    const frame = this.#readAssembly();
    const probe = worldPt(worldX, worldY);
    for (const shard of this.#shards.values()) {
      const pose = frame.get(shard.bodyId);
      if (!pose) continue;
      const local = shard.frame.fromWorld(probe, pose);
      const where = locate(shard.region, local);
      if (where === "material" || where === "boundary") {
        return shard.key;
      }
    }
    return undefined;
  }

  // Real-time laser preview using @promptctl/candymotion's exact cut().
  previewSlice(
    startWorld: { x: number; y: number },
    endWorld: { x: number; y: number },
  ): SlicePreviewSegment[] {
    if (Math.hypot(endWorld.x - startWorld.x, endWorld.y - startWorld.y) < 0.08) {
      return [];
    }
    const frame = this.#readAssembly();
    const aWorld = worldPt(startWorld.x, startWorld.y);
    const bWorld = worldPt(endWorld.x, endWorld.y);
    const segments: SlicePreviewSegment[] = [];

    for (const shard of this.#shards.values()) {
      if (shard.area < MIN_FRACTURE_AREA) continue;
      const pose = frame.get(shard.bodyId);
      if (!pose) continue;
      const aLocal = shard.frame.fromWorld(aWorld, pose);
      const bLocal = shard.frame.fromWorld(bWorld, pose);
      try {
        const parts = cut(shard.region, aLocal, bLocal);
        if (parts.length < 2) continue;
        // Each cut edge appears on two opposing parts; deduplicate via key.
        const seen = new Set<string>();
        for (const part of parts) {
          for (const edge of part.newEdges) {
            const p1 = shard.frame.world(edge.start, pose);
            const p2 = shard.frame.world(edge.end, pose);
            const keyA = `${p1.x.toFixed(3)},${p1.y.toFixed(3)}`;
            const keyB = `${p2.x.toFixed(3)},${p2.y.toFixed(3)}`;
            const pairKey = keyA < keyB ? `${keyA}|${keyB}` : `${keyB}|${keyA}`;
            if (seen.has(pairKey)) continue;
            seen.add(pairKey);
            segments.push({ a: { x: p1.x, y: p1.y }, b: { x: p2.x, y: p2.y } });
          }
        }
      } catch {
        // Grazing or degenerate line through a vertex; ignore cleanly in preview.
      }
    }
    return segments;
  }

  strikeAt(worldX: number, worldY: number, energy: number): boolean {
    const impactWorld = worldPt(worldX, worldY);
    const hitKey = this.hitTest(worldX, worldY);
    if (!hitKey) {
      this.#shockwaves.push({
        x: worldX,
        y: worldY,
        bornAtMs: this.#simTimeMs,
        durationMs: 360,
        radius: 0.45,
        kind: "miss",
      });
      return false;
    }

    const shard = this.#shards.get(hitKey);
    const frame = this.#readAssembly();
    if (!shard) return false;
    const pose = frame.get(shard.bodyId);
    if (!pose) return false;

    const localImpact = shard.frame.fromWorld(impactWorld, pose);

    // Small surviving fragments kick dramatically instead of subdividing to dust.
    if (shard.area < MIN_FRACTURE_AREA) {
      this.#applyImpulseNow(
        shard.bodyId,
        (this.#nextRandom() - 0.5) * 4.5 * energy,
        (3.4 + this.#nextRandom() * 2.2) * energy,
        impactWorld,
      );
      this.#emitRadialSparks(impactWorld, Math.round(10 * energy), energy);
      this.#shockwaves.push({
        x: worldX,
        y: worldY,
        bornAtMs: this.#simTimeMs,
        durationMs: 420,
        radius: 0.75,
        kind: "strike",
      });
      this.#shakeEnergy = Math.min(1, this.#shakeEnergy + 0.25 * energy);
      return true;
    }

    // Choose a natural diagonal fracture orientation influenced by impact point.
    const baseAngle =
      0.32 +
      (localImpact.x * 0.14 - localImpact.y * 0.11) +
      (this.#nextRandom() - 0.5) * 0.45;
    const dir: readonly [number, number] = [
      Math.cos(baseAngle),
      Math.sin(baseAngle),
    ];

    let division = this.#tryFracture(shard.region, localImpact, {
      kind: "cross",
      direction: dir,
    });
    if (!division) {
      division = this.#tryFracture(shard.region, localImpact, {
        kind: "through",
        direction: dir,
      });
    }

    if (!division) {
      this.#applyImpulseNow(
        shard.bodyId,
        (this.#nextRandom() - 0.5) * 5 * energy,
        3.5 * energy,
        impactWorld,
      );
      this.#emitRadialSparks(impactWorld, 12, energy);
      return true;
    }

    const created = this.#commitSeparation(
      shard,
      pose,
      division,
      "strike",
      impactWorld,
      energy,
      undefined,
    );

    if (!created) return false;

    // Schedule a dramatic 1-tick secondary crack propagation on large children
    // when impact energy is sufficient (clearly visible in bullet-time!).
    if (energy >= 0.45 && shard.generation < 2) {
      const largest = [...created]
        .filter((s) => s.area > 0.75)
        .sort((a, b) => b.area - a.area)
        .slice(0, energy >= 1.2 ? 3 : 2);
      for (const child of largest) {
        this.#pendingCascades.push({
          shardKey: child.key,
          impactWorld,
          energy: energy * 0.78,
          angleRad: baseAngle + 0.52 + (this.#nextRandom() - 0.5) * 0.45,
        });
      }
    }

    this.#shockwaves.push({
      x: worldX,
      y: worldY,
      bornAtMs: this.#simTimeMs,
      durationMs: 520,
      radius: 1.05 + energy * 0.65,
      kind: "strike",
    });
    this.#shakeEnergy = Math.min(1, this.#shakeEnergy + 0.52 * energy);
    return true;
  }

  sliceAlong(
    startWorld: { x: number; y: number },
    endWorld: { x: number; y: number },
    energy: number,
  ): boolean {
    const dx = endWorld.x - startWorld.x;
    const dy = endWorld.y - startWorld.y;
    const length = Math.hypot(dx, dy);
    if (length < 0.08) return false;

    const frame = this.#readAssembly();
    const aWorld = worldPt(startWorld.x, startWorld.y);
    const bWorld = worldPt(endWorld.x, endWorld.y);
    const normal = { x: -dy / length, y: dx / length };
    const tangent = { x: dx / length, y: dy / length };

    const targets = [...this.#shards.values()];
    let slicedAny = false;

    for (const shard of targets) {
      if (shard.area < MIN_FRACTURE_AREA) continue;
      const pose = frame.get(shard.bodyId);
      if (!pose) continue;
      const aLocal = shard.frame.fromWorld(aWorld, pose);
      const bLocal = shard.frame.fromWorld(bWorld, pose);
      let division: Division<typeof PLATE_FRAME> | undefined;
      try {
        const candidate = dividePlate(shard.region, aLocal, bLocal);
        if (this.#hasViableParts(candidate)) {
          division = candidate;
        }
      } catch {
        continue;
      }
      if (!division) continue;

      const midWorld = worldPt(
        (startWorld.x + endWorld.x) / 2,
        (startWorld.y + endWorld.y) / 2,
      );
      const created = this.#commitSeparation(
        shard,
        pose,
        division,
        "slice",
        midWorld,
        energy,
        { normal, tangent },
      );
      if (created) {
        slicedAny = true;
      }
    }

    if (slicedAny) {
      this.#shockwaves.push({
        x: (startWorld.x + endWorld.x) / 2,
        y: (startWorld.y + endWorld.y) / 2,
        bornAtMs: this.#simTimeMs,
        durationMs: 440,
        radius: Math.min(2.2, length * 0.48),
        kind: "slice",
      });
      this.#shakeEnergy = Math.min(1, this.#shakeEnergy + 0.28 * energy);
    }
    return slicedAny;
  }

  #tryFracture(
    region: Region<typeof PLATE_FRAME>,
    at: PlatePoint,
    layout: { kind: "through" | "cross"; direction: readonly [number, number] },
  ): Division<typeof PLATE_FRAME> | undefined {
    try {
      const div = fracturePlate(region, at, layout);
      if (!div || !this.#hasViableParts(div)) return undefined;
      return div;
    } catch {
      return undefined;
    }
  }

  #hasViableParts(division: Division<typeof PLATE_FRAME>): boolean {
    if (division.parts.length < 2) return false;
    for (const part of division.parts) {
      if (area(part.region) < MIN_CHILD_AREA) return false;
    }
    return true;
  }

  #commitSeparation(
    shard: ShardTrack,
    pose: Pose<BodyId>,
    division: Division<typeof PLATE_FRAME>,
    mode: "strike" | "slice",
    originWorld: WorldPoint,
    energy: number,
    sliceAxes:
      | {
          readonly normal: { x: number; y: number };
          readonly tangent: { x: number; y: number };
        }
      | undefined,
  ): ShardTrack[] | undefined {
    const split = onCarrier(shard.bodyId, division);

    // Determine how any attached suspension cables transfer or release.
    const cableTransfers = new Map<CableTrack, symbol | undefined>();
    const currentFrame = this.#readAssembly();
    for (const cable of this.#cables) {
      if (cable.attachedShardKey !== shard.key) continue;
      const nextPartId = split.owner(cable.anchorLocal);
      const nextPart = nextPartId
        ? division.parts.find((p) => p.id === nextPartId)
        : undefined;
      const keepAttached =
        nextPart !== undefined && area(nextPart.region) >= 0.22;

      if (keepAttached && nextPartId) {
        cableTransfers.set(cable, split.key(nextPartId));
      } else {
        const conn = currentFrame.connection(cable.platePinKey);
        if (conn) {
          this.#world.set(this.#assemblyState, {
            kind: "release",
            id: conn.id,
          });
        }
        cableTransfers.set(cable, undefined);
      }
    }

    const submitOutcome = this.#world.edit((d) =>
      d.submit(
        this.#assemblyPort,
        mode === "strike" ? "plate fracture" : "laser cut",
        separating(split),
        captureLoad,
      ),
    );
    if (!submitOutcome.accepted) return undefined;

    // Emit incandescent sparks along the real DivisionSeams before advancing!
    if (mode === "strike") {
      this.#emitRadialSparks(
        originWorld,
        Math.round(18 + energy * 16),
        energy,
      );
      this.#emitSeamSparks(division, shard.frame, pose, energy * 0.85, undefined);
    } else {
      this.#emitSeamSparks(
        division,
        shard.frame,
        pose,
        energy * 1.15,
        sliceAxes,
      );
    }

    // Advance one simulation tick so Rapier atomically replaces the parent body
    // with exact polygonal child shards and admits the spark bursts.
    const stepOutcome = this.#world.time.advance(1);
    if (!stepOutcome.accepted) return undefined;
    this.#simTimeMs += SIM_STEP_MS;
    this.#syncSparkVisuals();

    const nextFrame = this.#readAssembly();
    this.#shards.delete(shard.key);

    const mat = getMaterialLook(this.#materialId);
    const created: ShardTrack[] = [];

    for (const part of division.parts) {
      const childKey = split.key(part.id);
      const childBodyId = nextFrame.member(childKey);
      if (!childBodyId) continue;
      const childArea = area(part.region);
      const childFrame = plateFrame(part.region, METRES_PER_UNIT);
      const freshSeams: FreshSeam[] = part.newEdges.map((edge: CutEdge<typeof PLATE_FRAME>) => ({
        start: edge.start,
        end: edge.end,
        createdAtMs: this.#simTimeMs,
      }));
      const track: ShardTrack = {
        key: childKey,
        bodyId: childBodyId,
        region: part.region,
        frame: childFrame,
        area: childArea,
        generation: shard.generation + 1,
        freshSeams,
      };
      this.#shards.set(childKey, track);
      created.push(track);

      // Compute physical parting impulse from the impact point or cut seam.
      const childPose = nextFrame.get(childBodyId);
      if (childPose) {
        const massProps = plateMass(part.region, {
          metresPerUnit: METRES_PER_UNIT,
          kilogramsPerSquareMetre: mat.density,
        });
        const mass = massProps.mass;
        if (mode === "strike") {
          const rx = childPose.x - originWorld.x;
          const ry = childPose.y - originWorld.y;
          const dist = Math.hypot(rx, ry) || 0.2;
          const nx = rx / dist;
          const ny = ry / dist;
          const falloff = 1 / (0.55 + dist * 0.65);
          const speedKick = (1.65 + energy * 2.1) * falloff;
          const jitterX = (this.#nextRandom() - 0.5) * 0.45 * energy;
          const lift = 0.55 * energy;
          // Offset application point toward the impact seam to induce realistic tumble.
          const armScale = 0.32;
          const applyPt = worldPt(
            childPose.x - nx * Math.min(0.45, dist * armScale),
            childPose.y - ny * Math.min(0.45, dist * armScale) + (this.#nextRandom() - 0.5) * 0.25,
          );
          this.#pendingImpulses.push({
            shardKey: childKey,
            xNs: mass * (nx * speedKick + jitterX),
            yNs: mass * (ny * speedKick + lift),
            atWorld: applyPt,
          });
        } else if (sliceAxes) {
          const sideSign =
            (childPose.x - originWorld.x) * sliceAxes.normal.x +
              (childPose.y - originWorld.y) * sliceAxes.normal.y >=
            0
              ? 1
              : -1;
          const partSpeed = (0.65 + energy * 0.85) * sideSign;
          const slipSpeed = (this.#nextRandom() - 0.5) * 0.5 * energy;
          const applyPt = worldPt(
            childPose.x + sliceAxes.tangent.x * 0.25 * sideSign,
            childPose.y + sliceAxes.tangent.y * 0.25 * sideSign,
          );
          this.#pendingImpulses.push({
            shardKey: childKey,
            xNs:
              mass *
              (sliceAxes.normal.x * partSpeed +
                sliceAxes.tangent.x * slipSpeed),
            yNs:
              mass *
              (sliceAxes.normal.y * partSpeed +
                sliceAxes.tangent.y * slipSpeed +
                0.22 * energy),
            atWorld: applyPt,
          });
        }
      }
    }

    for (const [cable, nextOwnerKey] of cableTransfers) {
      cable.attachedShardKey =
        nextOwnerKey && this.#shards.has(nextOwnerKey)
          ? nextOwnerKey
          : undefined;
    }

    return created;
  }

  #applyImpulseNow(
    bodyId: BodyId,
    xNs: number,
    yNs: number,
    atWorld: WorldPoint,
  ): void {
    const impulse: BodyImpulse = {
      target: { id: bodyId, accepts: "N s" },
      x: { unit: "N s", value: xNs },
      y: { unit: "N s", value: yNs },
      at: atWorld,
    };
    this.#world.edit((d) =>
      d.submit(this.#assemblyPort, "shard impulse", impulse, captureLoad),
    );
  }

  #emitRadialSparks(at: WorldPoint, count: number, energy: number): void {
    const budget = Math.max(0, MAX_SPARKS - this.#sparkVisuals.size);
    const total = Math.min(count, budget);
    if (total <= 0) return;

    // Emit one canonical fan burst via emitter() + targeted high-velocity radial embers.
    const fanCount = Math.min(6, total);
    this.#sparksEmitter.emit(at, fanCount);

    const radialCount = total - fanCount;
    for (let i = 0; i < radialCount; i++) {
      const angle =
        (i / Math.max(1, radialCount)) * Math.PI * 2 +
        (this.#nextRandom() - 0.5) * 0.35;
      const speed = (2.8 + this.#nextRandom() * 5.6) * (0.65 + energy * 0.55);
      const vx = Math.cos(angle) * speed;
      const vy = Math.sin(angle) * speed + 1.4 * energy;
      this.#sparksEmitter.emit(at, 1, {
        frame: "world",
        xPerSecond: vx,
        yPerSecond: vy,
      });
    }
  }

  #emitSeamSparks(
    division: Division<typeof PLATE_FRAME>,
    frameHelper: ReturnType<typeof plateFrame<typeof PLATE_FRAME>>,
    pose: Pose<BodyId>,
    energy: number,
    sliceAxes:
      | {
          readonly normal: { x: number; y: number };
          readonly tangent: { x: number; y: number };
        }
      | undefined,
  ): void {
    const budget = Math.max(0, MAX_SPARKS - this.#sparkVisuals.size);
    if (budget <= 0 || division.seams.length === 0) return;
    const perSeam = Math.max(
      2,
      Math.min(8, Math.floor(budget / division.seams.length)),
    );

    for (const seam of division.seams) {
      const a = frameHelper.world(seam.start, pose);
      const b = frameHelper.world(seam.end, pose);
      const sdx = b.x - a.x;
      const sdy = b.y - a.y;
      const slen = Math.hypot(sdx, sdy) || 1;
      const tx = sliceAxes ? sliceAxes.tangent.x : sdx / slen;
      const ty = sliceAxes ? sliceAxes.tangent.y : sdy / slen;
      const nx = sliceAxes ? sliceAxes.normal.x : -ty;
      const ny = sliceAxes ? sliceAxes.normal.y : tx;

      for (let i = 0; i < perSeam; i++) {
        const t = (i + 0.5) / perSeam;
        const pos = worldPt(a.x + sdx * t, a.y + sdy * t);
        const side = i % 2 === 0 ? 1 : -1;
        const outSpeed = (1.6 + this.#nextRandom() * 3.8) * (0.65 + energy * 0.5);
        const alongSpeed = (this.#nextRandom() - 0.35) * 4.2 * (0.7 + energy * 0.45);
        this.#sparksEmitter.emit(pos, 1, {
          frame: "world",
          xPerSecond: nx * outSpeed * side + tx * alongSpeed,
          yPerSecond: ny * outSpeed * side + ty * alongSpeed + 1.1,
        });
      }
    }
  }

  #flushPending(): void {
    if (this.#pendingImpulses.length > 0) {
      const batch = this.#pendingImpulses.splice(0);
      const frame = this.#readAssembly();
      for (const imp of batch) {
        const shard = this.#shards.get(imp.shardKey);
        if (!shard || !frame.get(shard.bodyId)) continue;
        this.#applyImpulseNow(shard.bodyId, imp.xNs, imp.yNs, imp.atWorld);
      }
    }

    if (this.#pendingCascades.length > 0) {
      const cascades = this.#pendingCascades.splice(0);
      for (const cascade of cascades) {
        const shard = this.#shards.get(cascade.shardKey);
        if (!shard || shard.area < 0.65) continue;
        const frame = this.#readAssembly();
        const pose = frame.get(shard.bodyId);
        if (!pose) continue;
        const centerLocal = measure(shard.region).centroid;
        const impactLocal = shard.frame.fromWorld(cascade.impactWorld, pose);
        // Pick an interior point biased between shard centroid and strike origin.
        const candidate = platePoint(
          centerLocal.x * 0.72 + impactLocal.x * 0.28,
          centerLocal.y * 0.72 + impactLocal.y * 0.28,
        );
        const targetPt =
          locate(shard.region, candidate) === "material"
            ? candidate
            : centerLocal;
        const dir: readonly [number, number] = [
          Math.cos(cascade.angleRad),
          Math.sin(cascade.angleRad),
        ];
        const div = this.#tryFracture(shard.region, targetPt, {
          kind: "through",
          direction: dir,
        });
        if (!div) continue;
        this.#commitSeparation(
          shard,
          pose,
          div,
          "strike",
          cascade.impactWorld,
          cascade.energy,
          undefined,
        );
      }
    }
  }

  #syncSparkVisuals(): void {
    const flightFrame = this.#readFlight();
    const alive = new Set<GrainId<symbol>>();
    const toRetire: GrainId<symbol>[] = [];
    const bounces: Array<{
      id: GrainId<symbol>;
      at: WorldPoint;
      velocity: Velocity;
      visual: SparkVisual;
    }> = [];

    flightFrame.visit((id, x, y) => {
      alive.add(id);
      let vis = this.#sparkVisuals.get(id);
      if (!vis) {
        vis = {
          bornAtMs: this.#simTimeMs,
          maxLifeMs: 950 + this.#nextRandom() * 1150,
          heat: 0.75 + this.#nextRandom() * 0.25,
          size: 1.4 + this.#nextRandom() * 2.1,
          bounces: 0,
          trail: [{ x, y }],
        };
        this.#sparkVisuals.set(id, vis);
      } else {
        vis.trail.push({ x, y });
        if (vis.trail.length > 7) vis.trail.shift();
      }

      const age = this.#simTimeMs - vis.bornAtMs;
      const offStage = Math.abs(x) > 8.5 || y < -1.2 || y > 9.5;
      if (age >= vis.maxLifeMs || offStage) {
        toRetire.push(id);
        return;
      }

      // Floor spark bounce: when an active ballistic spark hits the studio floor,
      // retire the incoming grain and launch its damped ricochet through emitter().
      if (y <= FLOOR_Y + 0.03) {
        const vel = flightFrame.velocity(id);
        if (vel && vel.yPerSecond < -0.45 && vis.bounces < 2) {
          bounces.push({
            id,
            at: worldPt(x, FLOOR_Y + 0.04),
            velocity: {
              frame: "world",
              xPerSecond:
                vel.xPerSecond * (0.62 + this.#nextRandom() * 0.18) +
                (this.#nextRandom() - 0.5) * 0.7,
              yPerSecond:
                Math.abs(vel.yPerSecond) * (0.38 + this.#nextRandom() * 0.2),
            },
            visual: {
              bornAtMs: vis.bornAtMs,
              maxLifeMs: vis.maxLifeMs,
              heat: vis.heat * 0.85,
              size: vis.size * 0.9,
              bounces: vis.bounces + 1,
              trail: [{ x, y: FLOOR_Y + 0.04 }],
            },
          });
        } else if (y < FLOOR_Y - 0.02) {
          toRetire.push(id);
        }
      }
    });

    for (const id of [...this.#sparkVisuals.keys()]) {
      if (!alive.has(id)) this.#sparkVisuals.delete(id);
    }

    for (const id of toRetire) {
      this.#world.set(this.#flightState, { kind: "retire", id });
      this.#sparkVisuals.delete(id);
    }

    for (const b of bounces) {
      this.#world.set(this.#flightState, { kind: "retire", id: b.id });
      this.#sparkVisuals.delete(b.id);
      const outcome = this.#sparksEmitter.emit(b.at, 1, b.velocity);
      if (outcome.accepted) {
        // Carry over bounce count on the next frame via a subtle floor spark pulse.
        this.#shockwaves.push({
          x: b.at.x,
          y: FLOOR_Y,
          bornAtMs: this.#simTimeMs,
          durationMs: 200,
          radius: 0.22,
          kind: "miss",
        });
      }
    }
  }

  step(hostDeltaMs: number): void {
    const clampedHost = Math.max(0, Math.min(48, hostDeltaMs));
    this.#flushPending();

    const report = this.#world.time.elapse(
      { unit: "host ms", value: clampedHost },
      8,
    );
    if (report.accepted && report.completed > 0) {
      this.#simTimeMs += report.completed * SIM_STEP_MS;
      this.#syncSparkVisuals();
      if (this.#pendingImpulses.length > 0 || this.#pendingCascades.length > 0) {
        this.#flushPending();
      }
    }

    // Damped camera micro-shake in host time so bullet-time stays smooth.
    if (this.#shakeEnergy > 0.001) {
      this.#shakeSeed += clampedHost * 0.045;
      this.#shakeEnergy *= Math.exp(-clampedHost * 0.012);
    } else {
      this.#shakeEnergy = 0;
    }

    this.#shockwaves = this.#shockwaves.filter(
      (sw) => this.#simTimeMs - sw.bornAtMs < sw.durationMs,
    );
  }

  snapshot(): StageSnapshot {
    const frame = this.#readAssembly();
    const flightFrame = this.#readFlight();

    const cables: RenderedCable[] = this.#cables.map((c) => {
      const cablePose = frame.get(c.cableBodyId);
      const top = { x: c.ceilingX, y: CEILING_Y };
      if (!cablePose) {
        return { top, bottom: { x: c.ceilingX, y: CEILING_Y - 1.5 }, attached: false };
      }
      const bottomPt = worldPoint(cablePose, {
        frame: { local: c.cableBodyId },
        x: 0,
        y: -c.cableHalfHeight,
      });
      return {
        top,
        bottom: { x: bottomPt.x, y: bottomPt.y },
        attached: c.attachedShardKey !== undefined,
      };
    });

    const shards: RenderedShard[] = [];
    for (const shard of this.#shards.values()) {
      const pose = frame.get(shard.bodyId);
      if (!pose) continue;
      const contours = shard.region.contours.map((loop) =>
        loop.map((pt) => {
          const wp = shard.frame.world(pt, pose);
          return { x: wp.x, y: wp.y };
        }),
      );
      const freshSeams = shard.freshSeams.map((seam) => {
        const a = shard.frame.world(seam.start, pose);
        const b = shard.frame.world(seam.end, pose);
        const ageMs = this.#simTimeMs - seam.createdAtMs;
        const glow = Math.max(0, 1 - ageMs / 1200);
        return { a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, glow };
      });
      const grommets: Array<{ x: number; y: number }> = [];
      for (const cable of this.#cables) {
        if (cable.attachedShardKey === shard.key) {
          const gp = shard.frame.world(cable.anchorLocal, pose);
          grommets.push({ x: gp.x, y: gp.y });
        }
      }
      shards.push({
        key: shard.key,
        contours,
        pose: {
          x: pose.x,
          y: pose.y,
          angle: pose.angle,
          speed: Math.hypot(pose.vx, pose.vy),
        },
        area: shard.area,
        freshSeams,
        grommets,
      });
    }

    const sparks: RenderedSpark[] = [];
    flightFrame.visit((id, x, y) => {
      const vis = this.#sparkVisuals.get(id);
      const vel = flightFrame.velocity(id);
      if (!vis || !vel) return;
      const life = Math.max(
        0,
        1 - (this.#simTimeMs - vis.bornAtMs) / vis.maxLifeMs,
      );
      sparks.push({
        x,
        y,
        vx: vel.xPerSecond,
        vy: vel.yPerSecond,
        life,
        heat: vis.heat,
        size: vis.size,
        trail: vis.trail,
      });
    });

    const shockwaves = this.#shockwaves.map((sw) => ({
      x: sw.x,
      y: sw.y,
      progress: Math.min(1, (this.#simTimeMs - sw.bornAtMs) / sw.durationMs),
      radius: sw.radius,
      kind: sw.kind,
    }));

    const shakeAmp = this.#shakeEnergy * 0.055;
    const shake = {
      x: Math.sin(this.#shakeSeed * 19.3) * shakeAmp,
      y: Math.cos(this.#shakeSeed * 27.1) * shakeAmp * 0.75,
    };

    return {
      simTimeMs: this.#simTimeMs,
      shards,
      cables,
      sparks,
      shockwaves,
      shake,
      intact: this.#shards.size === 1 && shards[0]?.freshSeams.length === 0,
    };
  }
}
