import {
  MotionError,
  type Piece,
  type ThermalBody,
  type ThermalParticipant,
  type ThermalSampleBatch,
  type ThermalSummary,
  type ThermalTransfer,
  type Vec,
} from "./contract.js";
import {
  ExchangeScratch,
  directRate,
  type DirectEdge,
  createExchangeScope,
  createThermalEndpoint,
  integrateThermalStep,
  isThermalSurface,
  registerSummaryPopulations,
  registerTouchReader,
  requireHeatLink,
  thermalPair,
  unregisterTouchReader,
  validateHeat,
  type ActiveSlotView,
  type CustomPairProposal,
  type CustomStepOutcome,
  type ExchangeRuleEntry,
  type Heat,
  type InternalScope,
  type InternalThermalEndpoint,
  type Pair,
  type Response,
  type Surface,
} from "./exchange.js";
import {
  defaultAmbientKelvin,
  type DepositConfig,
  type DepositSample,
  type HeatEdit,
  type PopulationProperties,
  type ThermalSettings,
} from "./values.js";

// Stefan-Boltzmann constant in W / (m² · K⁴).
export const stefanBoltzmann = 5.670374419e-8;

// Temperature tolerance (0.1 mK) for connected-component equilibrium snapping,
// independent of relaxation time tau = C / G.
const equilibriumKelvinTolerance = 1e-4;

export interface SolidTouchSource<K> {
  readonly poseVersion: number;
  visitSolidTouches(
    visit: (
      a: { readonly partId: number; readonly key: K; readonly interval: Vec },
      b: { readonly partId: number; readonly key: K; readonly interval: Vec },
    ) => void,
  ): void;
  visitSampleTouches(
    samples: ReadonlyArray<{
      readonly id: number;
      readonly x: number;
      readonly y: number;
      readonly radius: number;
    }>,
    visit: (
      solid: {
        readonly partId: number;
        readonly key: K;
        readonly interval: Vec;
      },
      sampleId: number,
    ) => void,
  ): void;
}

export type SavedPopulationBatch = {
  readonly handle: object;
  readonly ordinal: number;
  readonly properties: PopulationProperties;
  readonly count: number;
  readonly positions: Float64Array;
} & (
  | { readonly kind: "unequipped" }
  | { readonly kind: "equipped"; readonly kelvin: Float64Array }
);

export interface SavedThermalState<K> {
  readonly nextBatchOrdinal: number;
  readonly bodies: ReadonlyArray<{
    readonly partId: number;
    readonly admission: symbol;
    readonly key: K;
    readonly interval: Vec;
    readonly kelvin: number;
    readonly frozenSettings?: ThermalSettings;
  }>;
  readonly populations: readonly SavedPopulationBatch[];
  readonly transfers: ReadonlyArray<{
    readonly canonicalKey: string;
    readonly firstKey: string;
    readonly a: ThermalParticipant<K>;
    readonly b: ThermalParticipant<K>;
    readonly joules: number;
    readonly commits: number;
  }>;
  readonly environmentJoules: number;
  readonly emittedJoules: number;
  readonly convertedJoules: number;
  readonly unconvertedMechanicalLoss: number;
}

// [LAW:single-enforcer] Each dissipative event owns one budget so fracture
// claims separation/damage/heat work first and bulk heat conversion claims the
// remaining dissipation at most once.
export class DissipationBudget {
  private available: number;
  constructor(available: number) {
    this.available =
      available > 0 && Number.isFinite(available) ? available : 0;
  }
  get remaining(): number {
    return this.available;
  }
  claim(amount = this.available): number {
    if (!(amount > 0) || !(this.available > 0)) return 0;
    const taken = Math.min(this.available, amount);
    this.available -= taken;
    return taken;
  }
}

interface BodyNode<K> extends ActiveSlotView {
  readonly kind: "body";
  readonly partId: number;
  readonly endpoint: InternalThermalEndpoint;
  admission: symbol;
  readonly key: K;
  interval: Vec;
  participant: ThermalParticipant<K>;
  readonly participantKey: string;
  slot: number;
  status: Piece<K>["status"];
  mass: number;
  area: number;
  settings: ThermalSettings;
  capacity: number;
  kelvin: number;
}

interface EquippedPopulationThermal<K> {
  readonly kind: "equipped";
  settings: ThermalSettings;
  kelvin: Float64Array;
  readonly nodes: Array<SampleNode<K>>;
}

type PopulationThermalState<K> =
  | { readonly kind: "unequipped" }
  | EquippedPopulationThermal<K>;

interface SampleNode<K> extends ActiveSlotView {
  readonly kind: "sample";
  readonly endpoint: InternalThermalEndpoint;
  readonly batch: PopulationBatch<K>;
  readonly equipped: EquippedPopulationThermal<K>;
  readonly index: number;
  readonly participant: ThermalParticipant<K>;
  readonly participantKey: string;
  slot: number;
}

// [LAW:types-are-the-program] Separate intrinsic physical exchange reservoirs
// (convection and Stefan-Boltzmann radiation) from caller-named external
// supply/sink strings so user `from`/`to` labels cannot pollute environmentJoules
// or emittedJoules.
type BoundaryMechanism = "convection" | "radiation" | "external";

interface BoundaryNode<K> extends ActiveSlotView {
  readonly kind: "boundary";
  readonly mechanism: BoundaryMechanism;
  readonly endpoint: InternalThermalEndpoint;
  readonly source: string;
  readonly participant: ThermalParticipant<K>;
  readonly participantKey: string;
  slot: number;
  kelvin: number;
}

type FiniteNode<K> = BodyNode<K> | SampleNode<K>;
type NodeRecord<K> = FiniteNode<K> | BoundaryNode<K>;

interface PopulationBatch<K> {
  readonly handle: object;
  readonly ordinal: number;
  readonly properties: PopulationProperties;
  count: number;
  positions: Float64Array;
  thermal: PopulationThermalState<K>;
}

function seriesConductance(a: number, b: number): number {
  return a > 0 && b > 0 ? (2 * a * b) / (a + b) : 0;
}

// [LAW:types-are-the-program] Only detached shards carry frozenSettings; live
// and retiring control portions read their current rule from claims.thermals.
export type PortionThermalDescriptor<K> = {
  readonly partId: number;
  readonly admission: symbol;
  readonly key: K;
  readonly interval: Vec;
  readonly mass: number;
  readonly area: number;
} & (
  | { readonly status: "fitted" | "clipped" | "retiring" }
  | {
      readonly status: "detached";
      readonly frozenSettings: ThermalSettings | undefined;
    }
);

export interface SplitThermalChild {
  readonly partId: number;
  readonly status: Piece<unknown>["status"];
  readonly interval: Vec;
  readonly mass: number;
  readonly area: number;
  readonly heatWeight: number;
}

export interface ThermalClaimsView<K> {
  readonly ambient: number;
  readonly thermals: ReadonlyMap<K, ThermalSettings>;
  readonly populations: ReadonlyMap<
    object,
    {
      readonly properties: PopulationProperties;
      readonly thermal: ThermalSettings | undefined;
    }
  >;
  readonly exchanges: readonly ExchangeRuleEntry[];
}

export class Thermal<K> {
  readonly scope: InternalScope = createExchangeScope();
  private nextId = 1;
  private readonly nodes = new Map<number, NodeRecord<K>>();
  // [LAW:one-source-of-truth] Index live body nodes in deterministic host order
  // by unique portion partId so 2D fragments sharing horizontal intervals and
  // coexisting detached/fitted generations of the same key never alias.
  private readonly bodyByPart = new Map<number, BodyNode<K>>();
  private readonly convectionBoundary: BoundaryNode<K>;
  private readonly radiationBoundary: BoundaryNode<K>;
  private readonly externalBoundaries = new Map<string, BoundaryNode<K>>();
  private readonly batches = new Map<object, PopulationBatch<K>>();
  private nextBatchOrdinal = 0;

  private activeSlots: Array<NodeRecord<K>> = [];
  private readonly slotOfNodeId = new Map<number, number>();
  private slotsDirty = true;
  private readonly scratch = new ExchangeScratch();

  private ambient = defaultAmbientKelvin;
  private exchangeRules: readonly ExchangeRuleEntry[] = [];
  private readonly pendingTransfers = new Map<
    string,
    {
      firstKey: string;
      a: ThermalParticipant<K>;
      b: ThermalParticipant<K>;
      joules: number;
      commits: number;
    }
  >();
  private environmentJoules = 0;
  private emittedJoules = 0;
  private convertedJoules = 0;
  private unconvertedMechanicalLoss = 0;

  // [LAW:one-source-of-truth] Cached geometric touch pairs derive strictly from
  // Solids.poseVersion and Thermal.nodeSetVersion; any collider movement or
  // thermal node addition/removal invalidates the cache.
  private cachedPoseVersion = -1;
  private cachedNodeSetVersion = -1;
  private nodeSetVersion = 0;
  private cachedTouches: Array<readonly [number, number]> = [];
  private activityPoseVersion = -1;
  private isActive = false;

  constructor(
    private readonly solids: SolidTouchSource<K>,
    saved?: SavedThermalState<K>,
  ) {
    registerTouchReader(this.scope, {
      visitContactPairs: (keys, visit) => this.visitContactPairs(keys, visit),
    });
    this.convectionBoundary = this.makeBoundaryNode(
      "convection",
      "environment",
    );
    this.radiationBoundary = this.makeBoundaryNode("radiation", "radiation");
    if (saved) {
      this.nextBatchOrdinal = saved.nextBatchOrdinal;
      for (const entry of saved.transfers) {
        this.pendingTransfers.set(entry.canonicalKey, {
          firstKey: entry.firstKey,
          a: entry.a,
          b: entry.b,
          joules: entry.joules,
          commits: entry.commits,
        });
      }
      this.environmentJoules = saved.environmentJoules;
      this.emittedJoules = saved.emittedJoules;
      this.convertedJoules = saved.convertedJoules;
      this.unconvertedMechanicalLoss = saved.unconvertedMechanicalLoss;
    }
  }

  dispose() {
    unregisterTouchReader(this.scope);
    this.nodes.clear();
    this.bodyByPart.clear();
    this.batches.clear();
    this.externalBoundaries.clear();
    this.pendingTransfers.clear();
    this.activeSlots.length = 0;
    this.slotOfNodeId.clear();
    this.isActive = false;
  }

  // [LAW:one-source-of-truth] [LAW:no-ambient-temporal-coupling] Re-evaluate
  // touch-coupled thermal activity automatically whenever Solids.poseVersion
  // advances so callers never need manual onPoseChanged notifications.
  get active(): boolean {
    if (this.solids.poseVersion !== this.activityPoseVersion)
      this.updateEquilibriumAndActivity(false);
    return this.isActive;
  }

  get byteLength(): number {
    let bytes = 0;
    for (const batch of this.batches.values())
      bytes += batch.count * (batch.thermal.kind === "equipped" ? 24 : 16);
    return bytes;
  }

  capture(): SavedThermalState<K> {
    return {
      nextBatchOrdinal: this.nextBatchOrdinal,
      bodies: Array.from(this.bodyByPart.values(), (node) => ({
        partId: node.partId,
        admission: node.admission,
        key: node.key,
        interval: [...node.interval] as Vec,
        kelvin: node.kelvin,
        frozenSettings: node.status === "detached" ? node.settings : undefined,
      })),
      populations: Array.from(this.batches.values(), (batch) => ({
        handle: batch.handle,
        ordinal: batch.ordinal,
        properties: batch.properties,
        count: batch.count,
        positions: batch.positions.slice(0, batch.count * 2),
        ...(batch.thermal.kind === "equipped"
          ? {
              kind: "equipped" as const,
              kelvin: batch.thermal.kelvin.slice(0, batch.count),
            }
          : { kind: "unequipped" as const }),
      })),
      transfers: Array.from(this.pendingTransfers, ([canonicalKey, value]) => ({
        canonicalKey,
        firstKey: value.firstKey,
        a: value.a,
        b: value.b,
        joules: value.joules,
        commits: value.commits,
      })),
      environmentJoules: this.environmentJoules,
      emittedJoules: this.emittedJoules,
      convertedJoules: this.convertedJoules,
      unconvertedMechanicalLoss: this.unconvertedMechanicalLoss,
    };
  }

  private setAmbient(kelvin: number) {
    this.ambient = kelvin;
    this.convectionBoundary.kelvin = kelvin;
    this.radiationBoundary.kelvin = kelvin;
  }

  restoreSaved(
    saved: SavedThermalState<K>,
    claims: ThermalClaimsView<K>,
    portions: ReadonlyArray<PortionThermalDescriptor<K>>,
  ) {
    this.setAmbient(claims.ambient);
    this.exchangeRules = claims.exchanges;
    for (const savedBatch of saved.populations) {
      const settings = claims.populations.get(savedBatch.handle)?.thermal;
      const batch: PopulationBatch<K> = {
        handle: savedBatch.handle,
        ordinal: savedBatch.ordinal,
        properties: savedBatch.properties,
        count: savedBatch.count,
        positions: savedBatch.positions.slice(),
        thermal: { kind: "unequipped" },
      };
      if (savedBatch.ordinal >= this.nextBatchOrdinal)
        this.nextBatchOrdinal = savedBatch.ordinal + 1;
      this.batches.set(savedBatch.handle, batch);
      if (settings) {
        this.equipBatch(
          batch,
          settings,
          savedBatch.kind === "equipped"
            ? savedBatch.kelvin
            : new Float64Array(savedBatch.count).fill(
                settings.kelvin ?? this.ambient,
              ),
        );
      } else {
        this.markTopologyChanged();
      }
    }
    const savedBodies = new Map(
      saved.bodies.map((b) => [
        b.partId,
        { kelvin: b.kelvin, frozenSettings: b.frozenSettings },
      ]),
    );
    this.syncPortions(claims, portions, savedBodies);
  }

  private markTopologyChanged() {
    this.nodeSetVersion++;
    this.slotsDirty = true;
  }

  private ensureActiveSlots() {
    this.convectionBoundary.kelvin = this.ambient;
    this.radiationBoundary.kelvin = this.ambient;
    if (!this.slotsDirty) return;
    this.activeSlots = [...this.nodes.values()];
    this.slotOfNodeId.clear();
    for (let s = 0; s < this.activeSlots.length; s++) {
      const node = this.activeSlots[s]!;
      node.slot = s;
      this.slotOfNodeId.set(node.id, s);
    }
    this.slotsDirty = false;
  }

  private makeBoundaryNode(
    mechanism: BoundaryMechanism,
    source: string,
  ): BoundaryNode<K> {
    const id = this.nextId++;
    const participant: ThermalParticipant<K> = { kind: "boundary", source };
    const created: BoundaryNode<K> = {
      id,
      kind: "boundary",
      mechanism,
      endpoint: createThermalEndpoint(this.scope, id),
      source,
      participant,
      participantKey: `boundary:${source}`,
      slot: -1,
      capacity: Infinity,
      kelvin: this.ambient,
    };
    this.nodes.set(id, created);
    this.slotsDirty = true;
    return created;
  }

  private externalBoundary(source: string): BoundaryNode<K> {
    const existing = this.externalBoundaries.get(source);
    if (existing) return existing;
    const created = this.makeBoundaryNode("external", source);
    this.externalBoundaries.set(source, created);
    return created;
  }

  private surfaceOf(node: BodyNode<K> | SampleNode<K>): Surface {
    return {
      endpoint: node.endpoint,
      kelvin: node.kelvin,
      area: node.kind === "body" ? node.area : node.batch.properties.area,
      capacity: node.capacity,
    };
  }

  // [LAW:one-source-of-truth] Key pending transfers by canonical participant
  // strings cached on each node so snapshot restores and ID rebuilds never collide.
  private recordTransfer(
    aNode: NodeRecord<K>,
    bNode: NodeRecord<K>,
    joules: number,
    commits = 1,
  ) {
    if (joules === 0 || commits <= 0 || aNode.id === bNode.id) return;
    const keyA = aNode.participantKey;
    const keyB = bNode.participantKey;
    const canonical = keyA < keyB ? `${keyA}<->${keyB}` : `${keyB}<->${keyA}`;
    const existing = this.pendingTransfers.get(canonical);
    if (!existing) {
      this.pendingTransfers.set(canonical, {
        firstKey: keyA,
        a: aNode.participant,
        b: bNode.participant,
        joules,
        commits,
      });
    } else {
      existing.joules += existing.firstKey === keyA ? joules : -joules;
      existing.commits += commits;
    }

    if (aNode.kind === "boundary" && bNode.kind !== "boundary")
      this.tallyBoundary(aNode, -joules);
    else if (bNode.kind === "boundary" && aNode.kind !== "boundary")
      this.tallyBoundary(bNode, joules);
  }

  private tallyBoundary(boundary: BoundaryNode<K>, joulesIntoMaterial: number) {
    if (boundary.mechanism === "convection")
      this.environmentJoules += joulesIntoMaterial;
    else if (boundary.mechanism === "radiation")
      this.emittedJoules -= joulesIntoMaterial;
  }

  private createSampleNode(
    batch: PopulationBatch<K>,
    equipped: EquippedPopulationThermal<K>,
    index: number,
  ): SampleNode<K> {
    const id = this.nextId++;
    const participant: ThermalParticipant<K> = {
      kind: "sample",
      population: batch.ordinal,
      index,
    };
    const node: SampleNode<K> = {
      id,
      kind: "sample",
      endpoint: createThermalEndpoint(this.scope, id),
      batch,
      equipped,
      index,
      participant,
      participantKey: `sample:${batch.ordinal}:${index}`,
      slot: -1,
      get capacity() {
        return batch.properties.mass * equipped.settings.specificHeat;
      },
      get kelvin() {
        return equipped.kelvin[index]!;
      },
    };
    this.nodes.set(id, node);
    this.slotsDirty = true;
    return node;
  }

  private equipBatch(
    batch: PopulationBatch<K>,
    settings: ThermalSettings,
    savedKelvin?: Float64Array,
  ) {
    const initK = settings.kelvin ?? this.ambient;
    const kelvin = savedKelvin
      ? savedKelvin.slice()
      : new Float64Array(batch.count).fill(initK);
    const equipped: EquippedPopulationThermal<K> = {
      kind: "equipped",
      settings,
      kelvin,
      nodes: [],
    };
    const admitted = savedKelvin
      ? undefined
      : this.externalBoundary("admitted");
    const capacity = batch.properties.mass * settings.specificHeat;
    for (let i = 0; i < batch.count; i++) {
      const node = this.createSampleNode(batch, equipped, i);
      equipped.nodes.push(node);
      if (admitted) this.recordTransfer(node, admitted, capacity * kelvin[i]!);
    }
    batch.thermal = equipped;
    this.markTopologyChanged();
  }

  private unequipBatch(batch: PopulationBatch<K>) {
    if (batch.thermal.kind !== "equipped") return;
    if (batch.count > 0) {
      const retired = this.externalBoundary("retired");
      const capacity =
        batch.properties.mass * batch.thermal.settings.specificHeat;
      for (const node of batch.thermal.nodes) {
        this.recordTransfer(node, retired, -capacity * node.kelvin);
        this.nodes.delete(node.id);
      }
    }
    batch.thermal = { kind: "unequipped" };
    this.markTopologyChanged();
  }

  private createOrUpdateBatch(
    handle: object,
    properties: PopulationProperties,
    settings: ThermalSettings | undefined,
  ): PopulationBatch<K> {
    let batch = this.batches.get(handle);
    if (!batch) {
      batch = {
        handle,
        ordinal: this.nextBatchOrdinal++,
        properties,
        count: 0,
        positions: new Float64Array(0),
        thermal: { kind: "unequipped" },
      };
      this.batches.set(handle, batch);
      if (settings) this.equipBatch(batch, settings);
      else this.markTopologyChanged();
      return batch;
    }
    if (batch.thermal.kind === "equipped" && settings) {
      if (batch.thermal.settings.specificHeat !== settings.specificHeat)
        throw new MotionError(
          "Cannot redefine live specificHeat on a population",
        );
      batch.thermal.settings = settings;
    } else if (batch.thermal.kind === "unequipped" && settings) {
      this.equipBatch(batch, settings);
    } else if (batch.thermal.kind === "equipped" && !settings) {
      this.unequipBatch(batch);
    }
    return batch;
  }

  validateClaims(
    claims: ThermalClaimsView<K>,
    portions: ReadonlyArray<PortionThermalDescriptor<K>>,
  ): { readonly key: string; readonly message: string } | undefined {
    for (const p of portions) {
      if (p.status === "detached") continue;
      const next = claims.thermals.get(p.key);
      const existing = this.bodyByPart.get(p.partId);
      if (
        next &&
        existing &&
        existing.settings.specificHeat !== next.specificHeat
      )
        return {
          key: String(p.key),
          message: `Cannot redefine live specificHeat on ${String(p.key)}`,
        };
    }
    for (const [handle, claimed] of claims.populations) {
      const next = claimed.thermal;
      const batch = this.batches.get(handle);
      if (
        next &&
        batch?.thermal.kind === "equipped" &&
        batch.thermal.settings.specificHeat !== next.specificHeat
      )
        return {
          key: "population",
          message: "Cannot redefine live specificHeat on a population",
        };
    }
    return undefined;
  }

  // [LAW:single-enforcer] Reconcile thermal body portions (keyed by unique
  // solver portion partId) and sample populations across configure, fit,
  // and discard, exporting retired enthalpy whenever any thermal node leaves.
  sync(
    claims: ThermalClaimsView<K>,
    portions: ReadonlyArray<PortionThermalDescriptor<K>>,
  ): boolean {
    const wasActive = this.isActive;
    const ambientChanged = this.ambient !== claims.ambient;
    this.setAmbient(claims.ambient);
    this.exchangeRules = claims.exchanges;

    let popChanged = false;
    for (const [handle, batch] of [...this.batches]) {
      if (!claims.populations.has(handle)) {
        this.unequipBatch(batch);
        this.batches.delete(handle);
        this.markTopologyChanged();
        popChanged = true;
      }
    }
    for (const [
      handle,
      { properties, thermal: nextSettings },
    ] of claims.populations) {
      const existing = this.batches.get(handle);
      const prevSettings =
        existing?.thermal.kind === "equipped"
          ? existing.thermal.settings
          : undefined;
      if (
        !existing ||
        prevSettings?.conductance !== nextSettings?.conductance ||
        prevSettings?.convection !== nextSettings?.convection ||
        prevSettings?.emissivity !== nextSettings?.emissivity ||
        Boolean(prevSettings) !== Boolean(nextSettings)
      )
        popChanged = true;
      this.createOrUpdateBatch(handle, properties, nextSettings);
    }

    const bodyChanged = this.syncPortions(claims, portions);
    // [LAW:no-ambient-temporal-coupling] Notify when activity changes in either
    // direction so stopping a live thermal rule wakes presentation to publish idle.
    return (
      ambientChanged || popChanged || bodyChanged || wasActive !== this.isActive
    );
  }

  private createBodyNode(
    partId: number,
    admission: symbol,
    key: K,
    status: Piece<K>["status"],
    rawInterval: Vec,
    mass: number,
    area: number,
    settings: ThermalSettings,
    kelvin: number,
  ): BodyNode<K> {
    const id = this.nextId++;
    const interval: Vec = [...rawInterval];
    const node: BodyNode<K> = {
      id,
      kind: "body",
      partId,
      endpoint: createThermalEndpoint(this.scope, id),
      admission,
      key,
      interval,
      participant: { kind: "body", key, interval },
      participantKey: `body:${partId}`,
      slot: -1,
      status,
      mass,
      area,
      settings,
      capacity: mass * settings.specificHeat,
      kelvin,
    };
    this.bodyByPart.set(partId, node);
    this.nodes.set(id, node);
    return node;
  }

  private syncPortions(
    claims: ThermalClaimsView<K>,
    portions: ReadonlyArray<PortionThermalDescriptor<K>>,
    savedBodies?: ReadonlyMap<
      number,
      { readonly kelvin: number; readonly frozenSettings?: ThermalSettings }
    >,
  ): boolean {
    let changed = false;
    const nextByPart = new Map<number, BodyNode<K>>();

    for (const p of portions) {
      const restored = savedBodies?.get(p.partId);
      // [LAW:composability] Severed detached debris carries its own frozen
      // thermal properties independent of subsequent unmounts or remounts of key.
      const settings =
        p.status === "detached"
          ? (p.frozenSettings ?? restored?.frozenSettings)
          : claims.thermals.get(p.key);
      if (!settings) continue;

      let node = this.bodyByPart.get(p.partId);
      if (!node) {
        const initialKelvin =
          restored?.kelvin ?? settings.kelvin ?? this.ambient;
        node = this.createBodyNode(
          p.partId,
          p.admission,
          p.key,
          p.status,
          p.interval,
          p.mass,
          p.area,
          settings,
          initialKelvin,
        );
        this.markTopologyChanged();
        // [LAW:dataflow-not-control-flow] Every new thermal portion imports its
        // initial enthalpy from boundary "admitted" symmetrically with "retired",
        // preserving First-Law energy balance across initial fit, refit, replace, and toggles.
        if (!savedBodies) {
          this.recordTransfer(
            node,
            this.externalBoundary("admitted"),
            node.capacity * initialKelvin,
          );
        }
        changed = true;
      } else {
        if (node.settings.specificHeat !== settings.specificHeat)
          throw new MotionError(
            `Cannot redefine live specificHeat on ${String(p.key)}`,
          );
        if (
          node.settings.conductance !== settings.conductance ||
          node.settings.convection !== settings.convection ||
          node.settings.emissivity !== settings.emissivity ||
          node.area !== p.area
        )
          changed = true;
        node.admission = p.admission;
        node.status = p.status;
        if (
          node.interval[0] !== p.interval[0] ||
          node.interval[1] !== p.interval[1]
        ) {
          const interval: Vec = [...p.interval];
          node.interval = interval;
          node.participant = { kind: "body", key: p.key, interval };
        }
        node.area = p.area;
        node.settings = settings;
        if (node.mass !== p.mass) {
          node.mass = p.mass;
          node.capacity = p.mass * settings.specificHeat;
          changed = true;
        }
      }
      nextByPart.set(p.partId, node);
    }

    for (const [partId, node] of this.bodyByPart) {
      if (nextByPart.has(partId)) continue;
      this.recordTransfer(
        node,
        this.externalBoundary("retired"),
        -(node.capacity * node.kelvin),
      );
      this.nodes.delete(node.id);
      this.markTopologyChanged();
      changed = true;
    }

    this.bodyByPart.clear();
    for (const [partId, node] of nextByPart) this.bodyByPart.set(partId, node);

    this.updateEquilibriumAndActivity(false);
    return changed;
  }

  // [LAW:single-enforcer] Partition a splitting thermal portion's enthalpy
  // directly across its child pieces without synthetic admitted/retired
  // boundary transfers, depositing claimed fracture dissipation heat once.
  splitPortion(
    parentPartId: number,
    children: readonly SplitThermalChild[],
    heatBudget: DissipationBudget,
  ) {
    const fractureHeat = heatBudget.claim();
    const parent = this.bodyByPart.get(parentPartId);
    if (!parent) {
      if (fractureHeat > 0) this.unconvertedMechanicalLoss += fractureHeat;
      return;
    }
    const { admission, key, settings, kelvin: parentKelvin } = parent;
    const c = settings.specificHeat;
    let totalWeight = 0;
    for (const child of children) {
      if (child.heatWeight > 0) totalWeight += child.heatWeight;
    }
    const totalMass = children.reduce((sum, ch) => sum + ch.mass, 0);
    const fractureBoundary =
      fractureHeat > 0 ? this.externalBoundary("fracture") : undefined;
    const priorEntries = [...this.bodyByPart];
    const created: Array<BodyNode<K>> = [];

    for (const child of children) {
      const capacity = child.mass * c;
      const weight =
        totalWeight > 0
          ? Math.max(0, child.heatWeight) / totalWeight
          : totalMass > 0
            ? child.mass / totalMass
            : 1 / children.length;
      const share = fractureHeat * weight;
      const childKelvin =
        capacity > 0 ? parentKelvin + share / capacity : parentKelvin;
      const node = this.createBodyNode(
        child.partId,
        admission,
        key,
        child.status,
        child.interval,
        child.mass,
        child.area,
        settings,
        childKelvin,
      );
      created.push(node);
      if (fractureBoundary && share > 0)
        this.recordTransfer(node, fractureBoundary, share);
    }

    this.nodes.delete(parent.id);
    this.bodyByPart.clear();
    for (const [partId, existing] of priorEntries) {
      if (partId === parentPartId)
        for (const ch of created) this.bodyByPart.set(ch.partId, ch);
      else this.bodyByPart.set(partId, existing);
    }
    if (fractureHeat > 0) this.convertedJoules += fractureHeat;
    this.markTopologyChanged();
    this.updateEquilibriumAndActivity(false);
  }

  applyMassTransfer(
    partId: number,
    nextAdmission: symbol,
    key: K,
    beforeMass: number,
    afterMass: number,
    removedMass: number,
    removedTo: string | undefined,
    addedMass: number,
    addedFrom: string | undefined,
    addedKelvin: number | undefined,
    mixingHeat: number,
  ) {
    const budget = new DissipationBudget(mixingHeat);
    const node = this.bodyByPart.get(partId);
    if (!node) {
      this.unconvertedMechanicalLoss += budget.claim();
      return;
    }
    const c = node.settings.specificHeat;
    const t0 = node.kelvin;
    let energy = beforeMass * c * t0;

    if (removedMass > 0 && removedTo) {
      const qOut = removedMass * c * t0;
      energy = Math.max(0, (beforeMass - removedMass) * c * t0);
      this.recordTransfer(node, this.externalBoundary(removedTo), -qOut);
    }
    if (addedMass > 0 && addedFrom) {
      const tIn = addedKelvin ?? this.ambient;
      const qIn = addedMass * c * tIn;
      energy += qIn;
      this.recordTransfer(node, this.externalBoundary(addedFrom), qIn);
    }
    const converted = budget.claim();
    if (converted > 0) {
      energy += converted;
      this.convertedJoules += converted;
      this.recordTransfer(node, this.externalBoundary("mixing"), converted);
    }
    node.mass = afterMass;
    node.capacity = afterMass * c;
    node.kelvin = energy / node.capacity;
    if (!(node.kelvin > 0 && Number.isFinite(node.kelvin)))
      throw new MotionError(
        `Transfer left invalid temperature on ${String(key)}`,
      );
    node.admission = nextAdmission;
    this.updateEquilibriumAndActivity(false);
  }

  // [LAW:single-enforcer] Validate every cut portion's energy floor before
  // mutating any temperature or recording any boundary transfer.
  heat(key: K, edit: HeatEdit) {
    const targets: Array<BodyNode<K>> = [];
    for (const n of this.bodyByPart.values())
      if (n.key === key && (n.status === "fitted" || n.status === "clipped"))
        targets.push(n);
    if (!targets.length)
      throw new MotionError(`No thermal material named ${String(key)}`);
    const totalCap = targets.reduce((sum, n) => sum + n.capacity, 0);
    const planned = targets.map((node) => {
      const currentEnergy = node.capacity * node.kelvin;
      const nextEnergy =
        edit.kelvin !== undefined
          ? node.capacity * edit.kelvin
          : currentEnergy + edit.joules * (node.capacity / totalCap);
      if (!(nextEnergy > 0 && Number.isFinite(nextEnergy)))
        throw new MotionError(
          `Heat withdrawal exceeds thermal energy of ${String(key)}`,
        );
      return {
        node,
        nextKelvin:
          edit.kelvin !== undefined ? edit.kelvin : nextEnergy / node.capacity,
        delta: nextEnergy - currentEnergy,
      };
    });
    const source = this.externalBoundary(edit.from);
    for (const { node, nextKelvin, delta } of planned) {
      node.kelvin = nextKelvin;
      this.recordTransfer(node, source, delta);
    }
    this.updateEquilibriumAndActivity(false);
  }

  deposit(
    populationHandle: object,
    samples: readonly DepositSample[],
    options: DepositConfig,
  ) {
    const batch = this.batches.get(populationHandle);
    if (!batch)
      throw new MotionError(
        "Deposit requires a population installed in this world",
      );
    if (!samples.length) return;
    const oldCount = batch.count;
    const newCount = oldCount + samples.length;
    const nextPos = new Float64Array(newCount * 2);
    nextPos.set(batch.positions.subarray(0, oldCount * 2));
    for (const [i, item] of samples.entries()) {
      const idx = oldCount + i;
      nextPos[2 * idx] = item.at[0];
      nextPos[2 * idx + 1] = item.at[1];
    }
    batch.count = newCount;
    batch.positions = nextPos;

    if (batch.thermal.kind === "equipped") {
      const equipped = batch.thermal;
      const nextKelvin = new Float64Array(newCount);
      nextKelvin.set(equipped.kelvin.subarray(0, oldCount));
      for (const [i, item] of samples.entries()) {
        nextKelvin[oldCount + i] =
          item.kelvin ?? equipped.settings.kelvin ?? this.ambient;
      }
      equipped.kelvin = nextKelvin;
      const capacity = batch.properties.mass * equipped.settings.specificHeat;
      const source = this.externalBoundary(options.from);
      for (let idx = oldCount; idx < newCount; idx++) {
        const node = this.createSampleNode(batch, equipped, idx);
        equipped.nodes.push(node);
        this.recordTransfer(node, source, capacity * nextKelvin[idx]!);
      }
    }
    this.markTopologyChanged();
    this.updateEquilibriumAndActivity(false);
  }

  // [LAW:one-source-of-truth] Partition dissipated mechanical energy equally
  // across thermally equipped participating sides, and by heat capacity within
  // each side so fracturing one colliding body into N fragments never dilutes
  // the unfractured partner's share or overheats tiny slivers.
  convertDissipation(
    sourceName: "contact" | "deformation" | "damping",
    participantGroups: ReadonlyArray<readonly number[]>,
    budget: DissipationBudget,
  ) {
    const available = budget.claim();
    if (!(available > 0)) return;
    const equippedSides: Array<{
      readonly nodes: ReadonlyArray<BodyNode<K>>;
      readonly totalCapacity: number;
    }> = [];
    const seenIds = new Set<number>();
    for (const group of participantGroups) {
      const nodes: Array<BodyNode<K>> = [];
      let totalCapacity = 0;
      for (const partId of group) {
        const node = this.bodyByPart.get(partId);
        if (node && !seenIds.has(node.id)) {
          seenIds.add(node.id);
          nodes.push(node);
          totalCapacity += node.capacity;
        }
      }
      if (nodes.length > 0) equippedSides.push({ nodes, totalCapacity });
    }
    if (!equippedSides.length) {
      this.unconvertedMechanicalLoss += available;
      return;
    }
    const sideShare = available / equippedSides.length;
    const source = this.externalBoundary(sourceName);
    for (const side of equippedSides) {
      for (const node of side.nodes) {
        const weight =
          side.totalCapacity > 0
            ? node.capacity / side.totalCapacity
            : 1 / side.nodes.length;
        const share = sideShare * weight;
        if (!(share > 0)) continue;
        node.kelvin = (node.capacity * node.kelvin + share) / node.capacity;
        this.recordTransfer(node, source, share);
      }
    }
    this.convertedJoules += available;
  }

  private resolveTouches(): ReadonlyArray<readonly [number, number]> {
    const poseVer = this.solids.poseVersion;
    if (
      poseVer === this.cachedPoseVersion &&
      this.nodeSetVersion === this.cachedNodeSetVersion
    )
      return this.cachedTouches;

    const touches: Array<readonly [number, number]> = [];
    if (this.bodyByPart.size > 0) {
      this.solids.visitSolidTouches((a, b) => {
        const nodeA = this.bodyByPart.get(a.partId);
        const nodeB = this.bodyByPart.get(b.partId);
        if (nodeA && nodeB && nodeA.id !== nodeB.id)
          touches.push([nodeA.id, nodeB.id]);
      });

      const querySamples: Array<{
        id: number;
        x: number;
        y: number;
        radius: number;
      }> = [];
      for (const batch of this.batches.values()) {
        if (batch.thermal.kind !== "equipped" || batch.count === 0) continue;
        const radius = batch.properties.radius;
        const { nodes } = batch.thermal;
        for (let i = 0; i < batch.count; i++) {
          querySamples.push({
            id: nodes[i]!.id,
            x: batch.positions[2 * i]!,
            y: batch.positions[2 * i + 1]!,
            radius,
          });
        }
      }
      if (querySamples.length > 0) {
        this.solids.visitSampleTouches(querySamples, (solid, sampleNodeId) => {
          const solidNode = this.bodyByPart.get(solid.partId);
          if (solidNode) touches.push([solidNode.id, sampleNodeId]);
        });
      }
    }

    this.cachedPoseVersion = poseVer;
    this.cachedNodeSetVersion = this.nodeSetVersion;
    this.cachedTouches = touches;
    return touches;
  }

  private visitContactPairs(
    keys: readonly string[],
    visit: (pair: Pair<Surface, Surface, Heat>) => void,
  ) {
    const emit = (
      from: BodyNode<K> | SampleNode<K>,
      to: BodyNode<K> | SampleNode<K>,
    ) => visit(thermalPair(this.surfaceOf(from), this.surfaceOf(to)));
    const matches = (node: BodyNode<K> | SampleNode<K>, wanted: string) =>
      node.kind === "body" && String(node.key) === wanted;
    for (const [idA, idB] of this.resolveTouches()) {
      const a = this.nodes.get(idA),
        b = this.nodes.get(idB);
      if (!a || !b || a.kind === "boundary" || b.kind === "boundary") continue;
      if (keys.length === 0) emit(a, b);
      else if (keys.length === 1) {
        if (matches(a, keys[0]!)) emit(a, b);
        else if (matches(b, keys[0]!)) emit(b, a);
      } else if (matches(a, keys[0]!) && matches(b, keys[1]!)) emit(a, b);
      else if (matches(b, keys[0]!) && matches(a, keys[1]!)) emit(b, a);
    }
  }

  private collectDirectSlotEdges(visit: (edge: DirectEdge) => void) {
    const settingsOf = (n: BodyNode<K> | SampleNode<K>) =>
      n.kind === "body" ? n.settings : n.equipped.settings;

    let conductive = 0;
    for (const node of this.activeSlots) {
      if (node.kind === "boundary") continue;
      const settings = settingsOf(node);
      if (settings.conductance > 0) conductive++;
      const area =
        node.kind === "body" ? node.area : node.batch.properties.area;
      if (area > 0 && settings.convection > 0)
        visit({
          slotA: node.slot,
          slotB: this.convectionBoundary.slot,
          coefficient: settings.convection * area,
        });
      if (area > 0 && settings.emissivity > 0)
        visit({
          slotA: node.slot,
          slotB: this.radiationBoundary.slot,
          coefficient: settings.emissivity * stefanBoltzmann * area,
          radiation: true,
        });
    }

    if (conductive < 2) return;
    const touches = this.resolveTouches();
    for (let i = 0; i < touches.length; i++) {
      const [idA, idB] = touches[i]!;
      const a = this.nodes.get(idA),
        b = this.nodes.get(idB);
      if (!a || !b || a.kind === "boundary" || b.kind === "boundary") continue;
      const g = seriesConductance(
        settingsOf(a).conductance,
        settingsOf(b).conductance,
      );
      if (g > 0) visit({ slotA: a.slot, slotB: b.slot, coefficient: g });
    }
  }

  private collectCustomProposals(
    visit: (proposal: CustomPairProposal) => void,
  ) {
    for (const { pairs, law } of this.exchangeRules) {
      pairs.sample((pair) => {
        visit({
          pair: pair as Pair<unknown, unknown, Heat>,
          law,
        });
      }, this.scope);
    }
  }

  private hasFiniteNodes(): boolean {
    return this.nodes.size > 2 + this.externalBoundaries.size;
  }

  step(duration: number) {
    if (!(duration > 0)) {
      this.updateEquilibriumAndActivity(false);
      return;
    }
    if (!this.hasFiniteNodes() && !this.exchangeRules.length) {
      this.activityPoseVersion = this.solids.poseVersion;
      this.isActive = false;
      return;
    }
    this.ensureActiveSlots();
    const { activeSlots } = this;
    const slotCount = activeSlots.length;
    // Aggregate accepted sub-step transfers by canonical slot pair over this
    // tick before writing once into pendingTransfers.
    const tickTransfers = new Map<
      number,
      { slotA: number; slotB: number; joules: number; commits: number }
    >();

    const customOutcome = integrateThermalStep(
      this.scope,
      duration,
      activeSlots,
      this.slotOfNodeId,
      this.scratch,
      (visit) => this.collectDirectSlotEdges(visit),
      (visit) => this.collectCustomProposals(visit),
      (touchedSlots, deltas, trSlotA, trSlotB, trJoules) => {
        for (let i = 0; i < touchedSlots.length; i++) {
          const slot = touchedSlots[i]!;
          const delta = deltas[slot]!;
          const node = activeSlots[slot]!;
          if (node.kind === "boundary") continue;
          const nextEnergy = node.capacity * node.kelvin + delta;
          if (!(nextEnergy > 0 && Number.isFinite(nextEnergy)))
            throw new MotionError(
              node.kind === "body"
                ? `Thermal step depleted energy on ${String(node.key)}`
                : "Thermal step depleted energy on a material sample",
            );
          const nextKelvin = nextEnergy / node.capacity;
          this.setFiniteNodeKelvin(node, nextKelvin);
        }
        for (let i = 0; i < trSlotA.length; i++) {
          const sA = trSlotA[i]!,
            sB = trSlotB[i]!,
            joules = trJoules[i]!;
          const lo = sA < sB ? sA : sB;
          const hi = sA < sB ? sB : sA;
          const edgeKey = lo * slotCount + hi;
          const entry = tickTransfers.get(edgeKey);
          if (!entry) {
            tickTransfers.set(edgeKey, {
              slotA: sA,
              slotB: sB,
              joules,
              commits: 1,
            });
          } else {
            entry.joules += entry.slotA === sA ? joules : -joules;
            entry.commits += 1;
          }
        }
      },
    );

    for (const t of tickTransfers.values()) {
      this.recordTransfer(
        activeSlots[t.slotA]!,
        activeSlots[t.slotB]!,
        t.joules,
        t.commits,
      );
    }

    this.updateEquilibriumAndActivity(true, customOutcome);
  }

  private setFiniteNodeKelvin(
    node: BodyNode<K> | SampleNode<K>,
    kelvin: number,
  ) {
    if (node.kind === "body") node.kelvin = kelvin;
    else node.equipped.kelvin[node.index] = kelvin;
  }

  private requireFiniteSlot(slot: number): FiniteNode<K> {
    const node = this.activeSlots[slot];
    if (!node || node.kind === "boundary")
      throw new MotionError("Expected a finite thermal slot");
    return node;
  }

  // [LAW:one-source-of-truth] One unified coupled-component pass determines
  // both per-island equilibrium snapping (independent of tau = C/G and other
  // islands) and solver activity at one post-step instant, sampling custom
  // exchange laws only when near steady state or outside an accepted step.
  private updateEquilibriumAndActivity(
    fromAcceptedStep: boolean,
    customOutcome?: CustomStepOutcome,
  ) {
    this.activityPoseVersion = this.solids.poseVersion;
    if (!this.hasFiniteNodes() && !this.exchangeRules.length) {
      this.isActive = false;
      return;
    }
    this.ensureActiveSlots();
    const { activeSlots } = this;
    const slotCount = activeSlots.length;
    const envSlot = this.convectionBoundary.slot;
    const radSlot = this.radiationBoundary.slot;

    const netWatts = new Float64Array(slotCount);
    const totalSlope = new Float64Array(slotCount);
    const envSlope = new Float64Array(slotCount);
    const radSlope = new Float64Array(slotCount);
    const hasCustomEdge = new Uint8Array(slotCount);
    const hasUnresolvedActiveCustom = new Uint8Array(slotCount);
    const adj: Array<Set<number>> = Array.from(
      { length: slotCount },
      () => new Set<number>(),
    );

    const addEdge = (
      slotA: number,
      slotB: number,
      watts: number,
      slope: number,
      isCustom: boolean,
    ) => {
      if (slotA === slotB) return;
      const aNode = activeSlots[slotA]!;
      const bNode = activeSlots[slotB]!;
      netWatts[slotA]! += watts;
      netWatts[slotB]! -= watts;
      totalSlope[slotA]! += slope;
      totalSlope[slotB]! += slope;

      if (aNode.kind !== "boundary" && bNode.kind !== "boundary") {
        if (slope > 0 || watts !== 0) {
          adj[slotA]!.add(slotB);
          adj[slotB]!.add(slotA);
        }
        if (isCustom) {
          hasCustomEdge[slotA] = 1;
          hasCustomEdge[slotB] = 1;
        }
      } else {
        const finiteSlot = aNode.kind !== "boundary" ? slotA : slotB;
        const boundSlot = aNode.kind !== "boundary" ? slotB : slotA;
        if (activeSlots[finiteSlot]!.kind === "boundary") return;
        if (isCustom) hasCustomEdge[finiteSlot] = 1;
        if (!isCustom && boundSlot === envSlot && slope > 0) {
          envSlope[finiteSlot]! += slope;
        } else if (!isCustom && boundSlot === radSlot && slope > 0) {
          radSlope[finiteSlot]! += slope;
        }
      }
    };

    this.collectDirectSlotEdges((edge) => {
      const rate = directRate(edge, activeSlots);
      addEdge(edge.slotA, edge.slotB, rate.watts, rate.wattsPerKelvin, false);
    });

    interface CustomEntry {
      pair: Pair<unknown, unknown, Heat>;
      law: Response<unknown, unknown, unknown>;
      rate: Heat;
    }
    const entriesBySlot = new Map<number, CustomEntry[]>();
    const shouldEvaluateCustomPostStep =
      this.exchangeRules.length > 0 &&
      (!fromAcceptedStep || Boolean(customOutcome?.nearSteadyState));

    if (shouldEvaluateCustomPostStep) {
      for (const { pairs, law } of this.exchangeRules) {
        pairs.sample((pair) => {
          const checked = validateHeat(law(pair.a, pair.b));
          const link = requireHeatLink(this.scope, pair);
          const sA = this.slotOfNodeId.get(link.a.id);
          const sB = this.slotOfNodeId.get(link.b.id);
          if (sA === undefined || sB === undefined) return;
          const entry = {
            pair: pair as Pair<unknown, unknown, Heat>,
            law,
            rate: checked,
          };
          // A dormant law need not connect the two components. Either
          // component's equilibrium snap could activate it.
          for (const slot of [sA, sB]) {
            if (activeSlots[slot]!.kind === "boundary") continue;
            const entries = entriesBySlot.get(slot);
            if (entries) entries.push(entry);
            else entriesBySlot.set(slot, [entry]);
          }
          addEdge(sA, sB, checked.watts, checked.wattsPerKelvin, true);
        }, this.scope);
      }
    } else if (customOutcome) {
      for (const [sA, sB] of customOutcome.edges) {
        if (sA === sB) continue;
        const aNode = activeSlots[sA]!;
        const bNode = activeSlots[sB]!;
        if (aNode.kind !== "boundary" && bNode.kind !== "boundary") {
          adj[sA]!.add(sB);
          adj[sB]!.add(sA);
        }
        if (aNode.kind !== "boundary") {
          hasCustomEdge[sA] = 1;
          hasUnresolvedActiveCustom[sA] = 1;
        }
        if (bNode.kind !== "boundary") {
          hasCustomEdge[sB] = 1;
          hasUnresolvedActiveCustom[sB] = 1;
        }
      }
    }

    const inspectCustomIsothermal = (
      componentSlots: readonly number[],
      targetKelvin: number,
    ): {
      readonly canSnapIsothermal: boolean;
      readonly canSettleDriven: boolean;
    } => {
      let allSurfaceLawsVanish = true;
      let hasOpaquePayload = false;
      let opaqueNearZero = true;
      const incident = new Set<CustomEntry>();
      for (const slot of componentSlots)
        for (const entry of entriesBySlot.get(slot) ?? []) incident.add(entry);
      for (const entry of incident) {
        const { a, b } = entry.pair;
        if (isThermalSurface(a) && isThermalSurface(b)) {
          const probeA: Surface = { ...a, kelvin: targetKelvin };
          const probeB: Surface = { ...b, kelvin: targetKelvin };
          const atEq = validateHeat(entry.law(probeA, probeB));
          if (Math.abs(atEq.watts) > 1e-12) allSurfaceLawsVanish = false;
        } else {
          hasOpaquePayload = true;
          const effDist =
            entry.rate.wattsPerKelvin > 0
              ? Math.abs(entry.rate.watts) / entry.rate.wattsPerKelvin
              : Math.abs(entry.rate.watts);
          if (effDist > 2 * equilibriumKelvinTolerance) opaqueNearZero = false;
        }
      }
      return {
        canSnapIsothermal: allSurfaceLawsVanish && opaqueNearZero,
        canSettleDriven: !allSurfaceLawsVanish || hasOpaquePayload,
      };
    };

    const isDrivenCustomSteadyState = (
      componentSlots: readonly number[],
      componentNetWatts: number,
      componentExtSlope: number,
    ): boolean => {
      const extBalanced =
        componentExtSlope > 0
          ? Math.abs(componentNetWatts) / componentExtSlope <=
            equilibriumKelvinTolerance
          : Math.abs(componentNetWatts) === 0;
      if (!extBalanced) return false;
      return componentSlots.every((s) => {
        const watts = Math.abs(netWatts[s]!);
        if (watts === 0) return true;
        const slope = totalSlope[s]!;
        return slope > 0 && watts / slope <= equilibriumKelvinTolerance;
      });
    };

    const visited = new Uint8Array(slotCount);
    const treeVisited = new Uint8Array(slotCount);
    const parentSlot = new Int32Array(slotCount).fill(-1);
    const residual = new Float64Array(slotCount);
    let anyActiveIsland = false;

    for (let rootSlot = 0; rootSlot < slotCount; rootSlot++) {
      const rootNode = activeSlots[rootSlot]!;
      if (rootNode.kind === "boundary" || visited[rootSlot]) continue;

      const componentSlots: number[] = [rootSlot];
      visited[rootSlot] = 1;
      for (let head = 0; head < componentSlots.length; head++) {
        const cur = componentSlots[head]!;
        for (const nb of adj[cur]!) {
          if (visited[nb]) continue;
          visited[nb] = 1;
          componentSlots.push(nb);
        }
      }

      let coupledToAmbient = false;
      let islandHasCustom = false;
      let islandFarFromCustomSteady = false;
      let totalCap = 0;
      let totalEnergy = 0;
      let componentNetWatts = 0;
      let componentExtSlope = 0;
      for (const s of componentSlots) {
        const n = this.requireFiniteSlot(s);
        if (hasCustomEdge[s]) islandHasCustom = true;
        if (hasUnresolvedActiveCustom[s]) islandFarFromCustomSteady = true;
        const localExtSlope = envSlope[s]! + radSlope[s]!;
        if (localExtSlope > 0) coupledToAmbient = true;
        componentExtSlope += localExtSlope;
        componentNetWatts += netWatts[s]!;
        totalCap += n.capacity;
        totalEnergy += n.capacity * n.kelvin;
      }

      if (islandFarFromCustomSteady) {
        anyActiveIsland = true;
        continue;
      }
      if (!coupledToAmbient && componentSlots.length === 1) {
        if (Math.abs(netWatts[componentSlots[0]!]!) > 0) anyActiveIsland = true;
        continue;
      }

      const targetKelvin = coupledToAmbient
        ? this.ambient
        : totalEnergy / totalCap;
      const withinTarget = componentSlots.every(
        (s) =>
          Math.abs(activeSlots[s]!.kelvin - targetKelvin) <=
          equilibriumKelvinTolerance,
      );
      const customCheck = islandHasCustom
        ? inspectCustomIsothermal(componentSlots, targetKelvin)
        : undefined;

      if (withinTarget && (!customCheck || customCheck.canSnapIsothermal)) {
        if (fromAcceptedStep) {
          // Multi-source BFS rooted at ambient-coupled slots (or the first
          // isolated slot) discharges every member's residual along spanning
          // tree edges without creating or destroying enthalpy.
          const treeOrder: number[] = [];
          const roots = coupledToAmbient
            ? componentSlots.filter((s) => envSlope[s]! + radSlope[s]! > 0)
            : [componentSlots[0]!];
          for (const r of roots) {
            treeVisited[r] = 1;
            treeOrder.push(r);
          }
          for (let head = 0; head < treeOrder.length; head++) {
            const cur = treeOrder[head]!;
            for (const nb of adj[cur]!) {
              if (treeVisited[nb]) continue;
              treeVisited[nb] = 1;
              parentSlot[nb] = cur;
              treeOrder.push(nb);
            }
          }
          for (const s of componentSlots) {
            const n = this.requireFiniteSlot(s);
            residual[s] = n.capacity * (targetKelvin - n.kelvin);
          }
          for (let i = treeOrder.length - 1; i >= 0; i--) {
            const s = treeOrder[i]!;
            const n = this.requireFiniteSlot(s);
            const need = residual[s]!;
            const pSlot = parentSlot[s]!;
            if (pSlot >= 0) {
              if (need !== 0) {
                this.recordTransfer(n, activeSlots[pSlot]!, need);
                residual[pSlot]! += need;
              }
            } else if (coupledToAmbient && need !== 0) {
              const gEnv = envSlope[s]!,
                gRad = radSlope[s]!;
              const envShare = gEnv / (gEnv + gRad);
              if (envShare > 0)
                this.recordTransfer(
                  n,
                  this.convectionBoundary,
                  need * envShare,
                );
              if (1 - envShare > 0)
                this.recordTransfer(
                  n,
                  this.radiationBoundary,
                  need * (1 - envShare),
                );
            }
            this.setFiniteNodeKelvin(n, targetKelvin);
          }
        } else if (
          componentSlots.some((s) => activeSlots[s]!.kelvin !== targetKelvin)
        ) {
          anyActiveIsland = true;
        }
        continue;
      }
      if (
        customCheck?.canSettleDriven &&
        isDrivenCustomSteadyState(
          componentSlots,
          componentNetWatts,
          componentExtSlope,
        )
      )
        continue;
      anyActiveIsland = true;
    }

    this.isActive = anyActiveIsland;
  }

  takeSummary(): ThermalSummary<K> {
    const bodies: Array<ThermalBody<K>> = Array.from(
      this.bodyByPart.values(),
      (node) => ({
        key: node.key,
        status: node.status,
        interval: [...node.interval] as Vec,
        area: node.area,
        capacity: node.capacity,
        kelvin: node.kelvin,
        energy: node.capacity * node.kelvin,
      }),
    );

    // [LAW:nothing-unseen] Omit non-thermal populations from ThermalSummary so
    // ThermalSampleBatch always carries valid thermal capacity and kelvin data.
    const populations: ThermalSampleBatch[] = [];
    const ordinals = new Map<object, number>();
    const orderedBatches = Array.from(this.batches.values())
      .filter(
        (
          batch,
        ): batch is PopulationBatch<K> & {
          readonly thermal: EquippedPopulationThermal<K>;
        } => batch.thermal.kind === "equipped",
      )
      .sort((a, b) => a.ordinal - b.ordinal);
    for (const batch of orderedBatches) {
      const c = batch.properties.mass * batch.thermal.settings.specificHeat;
      const kelvins = Array.from(batch.thermal.kelvin.subarray(0, batch.count));
      let energy = 0;
      for (const t of kelvins) energy += c * t;
      ordinals.set(batch.handle, populations.length);
      populations.push({
        id: batch.ordinal,
        count: batch.count,
        mass: batch.properties.mass,
        area: batch.properties.area,
        capacity: c,
        positions: Array.from(batch.positions.subarray(0, batch.count * 2)),
        kelvin: kelvins,
        energy,
      });
    }

    const transfers: Array<ThermalTransfer<K>> = [];
    for (const t of this.pendingTransfers.values()) {
      if (t.joules !== 0)
        transfers.push({
          a: t.a,
          b: t.b,
          joules: t.joules,
          commits: t.commits,
        });
    }
    const {
      environmentJoules,
      emittedJoules,
      convertedJoules,
      unconvertedMechanicalLoss,
    } = this;
    this.pendingTransfers.clear();
    this.environmentJoules =
      this.emittedJoules =
      this.convertedJoules =
      this.unconvertedMechanicalLoss =
        0;

    const summary: ThermalSummary<K> = {
      ambientKelvin: this.ambient,
      bodies,
      populations,
      transfers,
      environmentJoules,
      emittedJoules,
      convertedJoules,
      unconvertedMechanicalLoss,
    };
    registerSummaryPopulations(summary as ThermalSummary<unknown>, ordinals);
    return summary;
  }
}
