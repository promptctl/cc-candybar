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
      a: { readonly key: K; readonly interval: Vec },
      b: { readonly key: K; readonly interval: Vec },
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
      solid: { readonly key: K; readonly interval: Vec },
      sampleId: number,
    ) => void,
  ): void;
}

export interface SavedPopulationBatch {
  readonly handle: object;
  readonly ordinal: number;
  readonly properties: PopulationProperties;
  readonly hasThermal: boolean;
  readonly count: number;
  readonly positions: Float64Array;
  readonly kelvin: Float64Array;
}

export interface SavedThermalState<K> {
  readonly nextBatchOrdinal: number;
  readonly bodies: ReadonlyArray<{
    readonly admission: symbol;
    readonly key: K;
    readonly interval: Vec;
    readonly kelvin: number;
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

// [LAW:single-enforcer] Each dissipative event owns one budget so future
// fracture (P09) or spark shedding (P13) claims separation work first and
// bulk heat conversion claims the remaining dissipation at most once.
export class DissipationBudget {
  private remaining: number;
  constructor(available: number) {
    this.remaining =
      available > 0 && Number.isFinite(available) ? available : 0;
  }
  claim(amount = this.remaining): number {
    if (!(amount > 0) || !(this.remaining > 0)) return 0;
    const taken = Math.min(this.remaining, amount);
    this.remaining -= taken;
    return taken;
  }
}

interface BodyNode<K> extends ActiveSlotView {
  readonly kind: "body";
  readonly endpoint: InternalThermalEndpoint;
  readonly admission: symbol;
  readonly key: K;
  readonly interval: Vec;
  readonly participant: ThermalParticipant<K>;
  readonly participantKey: string;
  slot: number;
  status: Piece<K>["status"];
  mass: number;
  area: number;
  settings: ThermalSettings;
  capacity: number;
  kelvin: number;
}

interface SampleNode<K> extends ActiveSlotView {
  readonly kind: "sample";
  readonly endpoint: InternalThermalEndpoint;
  readonly batch: PopulationBatch<K>;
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
}

type NodeRecord<K> = BodyNode<K> | SampleNode<K> | BoundaryNode<K>;

interface PopulationBatch<K> {
  readonly handle: object;
  readonly ordinal: number;
  readonly properties: PopulationProperties;
  settings: ThermalSettings | undefined;
  count: number;
  positions: Float64Array;
  kelvin: Float64Array;
  nodes: Array<SampleNode<K>>;
}

function participantKeyOf<K>(p: ThermalParticipant<K>): string {
  switch (p.kind) {
    case "body":
      return `body:${String(p.key)}:${p.interval[0]}:${p.interval[1]}`;
    case "sample":
      return `sample:${p.population}:${p.index}`;
    case "boundary":
      return `boundary:${p.source}`;
  }
}

function seriesConductance(a: number, b: number): number {
  return a > 0 && b > 0 ? (2 * a * b) / (a + b) : 0;
}

export interface PortionThermalDescriptor<K> {
  readonly admission: symbol;
  readonly key: K;
  readonly status: Piece<K>["status"];
  readonly interval: Vec;
  readonly mass: number;
  readonly area: number;
}

export interface ThermalClaimsView<K> {
  readonly ambient: number;
  readonly thermals: ReadonlyMap<K, ThermalSettings>;
  readonly populations: ReadonlyMap<object, PopulationProperties>;
  readonly populationThermals: ReadonlyMap<object, ThermalSettings>;
  readonly exchanges: readonly ExchangeRuleEntry[];
}

export class Thermal<K> {
  readonly scope: InternalScope = createExchangeScope();
  private nextId = 1;
  private readonly nodes = new Map<number, NodeRecord<K>>();
  private readonly bodyByAdmission = new Map<
    symbol,
    Map<string, BodyNode<K>>
  >();
  private readonly bodyByKeyInterval = new Map<string, BodyNode<K>>();
  private readonly bodyOrder: Array<BodyNode<K>> = [];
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
    this.bodyByAdmission.clear();
    this.bodyByKeyInterval.clear();
    this.bodyOrder.length = 0;
    this.batches.clear();
    this.externalBoundaries.clear();
    this.pendingTransfers.clear();
    this.activeSlots.length = 0;
    this.slotOfNodeId.clear();
    this.isActive = false;
  }

  get active(): boolean {
    return this.isActive;
  }

  get byteLength(): number {
    let bytes = 0;
    for (const batch of this.batches.values()) bytes += batch.count * 24;
    return bytes;
  }

  capture(): SavedThermalState<K> {
    return {
      nextBatchOrdinal: this.nextBatchOrdinal,
      bodies: this.bodyOrder.map((node) => ({
        admission: node.admission,
        key: node.key,
        interval: [...node.interval] as Vec,
        kelvin: node.kelvin,
      })),
      populations: Array.from(this.batches.values(), (batch) => ({
        handle: batch.handle,
        ordinal: batch.ordinal,
        properties: batch.properties,
        hasThermal: Boolean(batch.settings),
        count: batch.count,
        positions: batch.positions.slice(0, batch.count * 2),
        kelvin: batch.kelvin.slice(0, batch.count),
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

  restoreSaved(
    saved: SavedThermalState<K>,
    claims: ThermalClaimsView<K>,
    portions: ReadonlyArray<PortionThermalDescriptor<K>>,
  ) {
    this.ambient = claims.ambient;
    this.exchangeRules = claims.exchanges;
    for (const savedBatch of saved.populations) {
      const settings = claims.populationThermals.get(savedBatch.handle);
      const batch = this.createOrUpdateBatch(
        savedBatch.handle,
        savedBatch.properties,
        settings,
        savedBatch.ordinal,
      );
      batch.count = savedBatch.count;
      batch.positions = savedBatch.positions.slice();
      batch.kelvin = savedBatch.kelvin.slice();
      this.rebuildBatchNodes(batch, false);
    }
    const savedKelvins = new Map<symbol, Map<string, number>>();
    for (const item of saved.bodies) {
      let bySlot = savedKelvins.get(item.admission);
      if (!bySlot) {
        bySlot = new Map();
        savedKelvins.set(item.admission, bySlot);
      }
      bySlot.set(this.lookupSlotKey(item.key, item.interval), item.kelvin);
    }
    this.syncPortions(claims, portions, savedKelvins);
  }

  private markTopologyChanged() {
    this.nodeSetVersion++;
    this.slotsDirty = true;
  }

  private ensureActiveSlots() {
    (this.convectionBoundary as { kelvin: number }).kelvin = this.ambient;
    (this.radiationBoundary as { kelvin: number }).kelvin = this.ambient;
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
      participantKey: participantKeyOf(participant),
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
    if (node.kind === "body") {
      return {
        endpoint: node.endpoint,
        kelvin: node.kelvin,
        area: node.area,
        capacity: node.capacity,
      };
    }
    return {
      endpoint: node.endpoint,
      kelvin: node.kelvin,
      area: node.batch.properties.area,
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
    index: number,
    capacity: number,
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
      index,
      participant,
      participantKey: participantKeyOf(participant),
      slot: -1,
      get capacity() {
        return capacity;
      },
      get kelvin() {
        return batch.kelvin[index]!;
      },
    };
    this.nodes.set(id, node);
    this.slotsDirty = true;
    return node;
  }

  private createOrUpdateBatch(
    handle: object,
    properties: PopulationProperties,
    settings: ThermalSettings | undefined,
    forcedOrdinal?: number,
  ): PopulationBatch<K> {
    let batch = this.batches.get(handle);
    if (!batch) {
      const ordinal = forcedOrdinal ?? this.nextBatchOrdinal++;
      if (ordinal >= this.nextBatchOrdinal) this.nextBatchOrdinal = ordinal + 1;
      batch = {
        handle,
        ordinal,
        properties,
        settings,
        count: 0,
        positions: new Float64Array(0),
        kelvin: new Float64Array(0),
        nodes: [],
      };
      this.batches.set(handle, batch);
      this.markTopologyChanged();
      return batch;
    }
    if (
      batch.settings &&
      settings &&
      batch.settings.specificHeat !== settings.specificHeat
    )
      throw new MotionError(
        "Cannot redefine live specificHeat on a population",
      );
    const addedThermal = !batch.settings && Boolean(settings);
    const removedThermal = Boolean(batch.settings) && !settings;
    if (removedThermal) this.exportBatchEnthalpy(batch, "retired");
    batch.settings = settings;
    if (addedThermal) {
      const initK = settings!.kelvin ?? this.ambient;
      batch.kelvin.fill(initK, 0, batch.count);
      this.rebuildBatchNodes(batch, true);
    } else if (removedThermal) {
      this.rebuildBatchNodes(batch, false);
    }
    return batch;
  }

  private rebuildBatchNodes(
    batch: PopulationBatch<K>,
    recordAdmission: boolean,
  ) {
    for (const node of batch.nodes) this.nodes.delete(node.id);
    batch.nodes = [];
    const { settings, properties } = batch;
    this.markTopologyChanged();
    if (!settings) return;
    const capacity = properties.mass * settings.specificHeat;
    const admitted = recordAdmission
      ? this.externalBoundary("admitted")
      : undefined;
    for (let i = 0; i < batch.count; i++) {
      const node = this.createSampleNode(batch, i, capacity);
      batch.nodes.push(node);
      if (admitted) this.recordTransfer(node, admitted, capacity * node.kelvin);
    }
  }

  private exportBatchEnthalpy(batch: PopulationBatch<K>, source: string) {
    if (!batch.settings || batch.count === 0) return;
    const retired = this.externalBoundary(source);
    const capacity = batch.properties.mass * batch.settings.specificHeat;
    for (const node of batch.nodes)
      this.recordTransfer(node, retired, -capacity * node.kelvin);
  }

  validateClaims(
    claims: ThermalClaimsView<K>,
    portions: ReadonlyArray<PortionThermalDescriptor<K>>,
  ): { readonly key: string; readonly message: string } | undefined {
    for (const p of portions) {
      const next = claims.thermals.get(p.key);
      const existing = this.bodyByAdmission
        .get(p.admission)
        ?.get(this.lookupSlotKey(p.key, p.interval));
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
    for (const [handle, next] of claims.populationThermals) {
      const batch = this.batches.get(handle);
      if (batch?.settings && batch.settings.specificHeat !== next.specificHeat)
        return {
          key: "population",
          message: "Cannot redefine live specificHeat on a population",
        };
    }
    return undefined;
  }

  // [LAW:single-enforcer] Reconcile thermal body portions (keyed by layout
  // admission + cut interval) and sample populations across configure, fit,
  // and discard, exporting retired enthalpy whenever any thermal node leaves.
  sync(
    claims: ThermalClaimsView<K>,
    portions: ReadonlyArray<PortionThermalDescriptor<K>>,
  ): boolean {
    const wasActive = this.isActive;
    const ambientChanged = this.ambient !== claims.ambient;
    this.ambient = claims.ambient;
    (this.convectionBoundary as { kelvin: number }).kelvin = this.ambient;
    (this.radiationBoundary as { kelvin: number }).kelvin = this.ambient;
    this.exchangeRules = claims.exchanges;

    let popChanged = false;
    for (const [handle, batch] of [...this.batches]) {
      if (!claims.populations.has(handle)) {
        this.exportBatchEnthalpy(batch, "retired");
        for (const node of batch.nodes) this.nodes.delete(node.id);
        this.batches.delete(handle);
        this.markTopologyChanged();
        popChanged = true;
      }
    }
    for (const [handle, props] of claims.populations) {
      const prevSettings = this.batches.get(handle)?.settings;
      const nextSettings = claims.populationThermals.get(handle);
      if (
        !this.batches.has(handle) ||
        prevSettings?.conductance !== nextSettings?.conductance ||
        prevSettings?.convection !== nextSettings?.convection ||
        prevSettings?.emissivity !== nextSettings?.emissivity ||
        Boolean(prevSettings) !== Boolean(nextSettings)
      )
        popChanged = true;
      this.createOrUpdateBatch(handle, props, nextSettings);
    }

    const bodyChanged = this.syncPortions(claims, portions);
    // [LAW:no-ambient-temporal-coupling] Notify when activity changes in either
    // direction so stopping a live thermal rule wakes presentation to publish idle.
    return (
      ambientChanged || popChanged || bodyChanged || wasActive !== this.isActive
    );
  }

  onPoseChanged() {
    this.updateEquilibriumAndActivity(false);
  }

  private lookupSlotKey(key: K, interval: Vec): string {
    return `${String(key)}:${interval[0]}:${interval[1]}`;
  }

  private syncPortions(
    claims: ThermalClaimsView<K>,
    portions: ReadonlyArray<PortionThermalDescriptor<K>>,
    savedKelvins?: ReadonlyMap<symbol, ReadonlyMap<string, number>>,
  ): boolean {
    let changed = false;
    const livePairs = new Map<symbol, Set<string>>();
    const nextOrder: Array<BodyNode<K>> = [];
    const nextKeyInterval = new Map<string, BodyNode<K>>();

    for (const p of portions) {
      const settings = claims.thermals.get(p.key);
      if (!settings) continue;
      const slotKey = this.lookupSlotKey(p.key, p.interval);

      let liveSlots = livePairs.get(p.admission);
      if (!liveSlots) {
        liveSlots = new Set();
        livePairs.set(p.admission, liveSlots);
      }
      liveSlots.add(slotKey);

      let bySlot = this.bodyByAdmission.get(p.admission);
      if (!bySlot) {
        bySlot = new Map();
        this.bodyByAdmission.set(p.admission, bySlot);
      }
      let node = bySlot.get(slotKey);
      if (!node) {
        const id = this.nextId++;
        const restoredK = savedKelvins?.get(p.admission)?.get(slotKey);
        const initialKelvin = restoredK ?? settings.kelvin ?? this.ambient;
        const capacity = p.mass * settings.specificHeat;
        const energy = capacity * initialKelvin;
        const participant: ThermalParticipant<K> = {
          kind: "body",
          key: p.key,
          interval: [...p.interval] as Vec,
        };
        node = {
          id,
          kind: "body",
          endpoint: createThermalEndpoint(this.scope, id),
          admission: p.admission,
          key: p.key,
          interval: [...p.interval] as Vec,
          participant,
          participantKey: participantKeyOf(participant),
          slot: -1,
          status: p.status,
          mass: p.mass,
          area: p.area,
          settings,
          capacity,
          kelvin: initialKelvin,
        };
        bySlot.set(slotKey, node);
        this.nodes.set(id, node);
        this.markTopologyChanged();
        // [LAW:dataflow-not-control-flow] Every new thermal portion imports its
        // initial enthalpy from boundary "admitted" symmetrically with "retired",
        // preserving First-Law energy balance across initial fit, refit, replace, and toggles.
        if (!savedKelvins) {
          this.recordTransfer(node, this.externalBoundary("admitted"), energy);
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
        node.status = p.status;
        node.area = p.area;
        node.settings = settings;
        if (node.mass !== p.mass) {
          node.mass = p.mass;
          node.capacity = p.mass * settings.specificHeat;
          changed = true;
        }
      }
      nextOrder.push(node);
      nextKeyInterval.set(slotKey, node);
    }

    for (const [adm, bySlot] of [...this.bodyByAdmission]) {
      const keep = livePairs.get(adm);
      for (const [slotKey, node] of [...bySlot]) {
        if (keep?.has(slotKey)) continue;
        this.recordTransfer(
          node,
          this.externalBoundary("retired"),
          -(node.capacity * node.kelvin),
        );
        bySlot.delete(slotKey);
        this.nodes.delete(node.id);
        this.markTopologyChanged();
        changed = true;
      }
      if (bySlot.size === 0) this.bodyByAdmission.delete(adm);
    }

    this.bodyOrder.length = 0;
    this.bodyOrder.push(...nextOrder);
    this.bodyByKeyInterval.clear();
    for (const [k, v] of nextKeyInterval) this.bodyByKeyInterval.set(k, v);

    this.updateEquilibriumAndActivity(false);
    return changed;
  }

  applyMassTransfer(
    priorAdmission: symbol,
    nextAdmission: symbol,
    key: K,
    interval: Vec,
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
    const slotKey = this.lookupSlotKey(key, interval);
    const bySlot = this.bodyByAdmission.get(priorAdmission);
    const node = bySlot?.get(slotKey);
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
    if (nextAdmission !== priorAdmission) {
      bySlot!.delete(slotKey);
      if (bySlot!.size === 0) this.bodyByAdmission.delete(priorAdmission);
      (node as { admission: symbol }).admission = nextAdmission;
      let nextMap = this.bodyByAdmission.get(nextAdmission);
      if (!nextMap) {
        nextMap = new Map();
        this.bodyByAdmission.set(nextAdmission, nextMap);
      }
      nextMap.set(slotKey, node);
    }
    this.updateEquilibriumAndActivity(false);
  }

  // [LAW:single-enforcer] Validate every cut portion's energy floor before
  // mutating any temperature or recording any boundary transfer.
  heat(key: K, edit: HeatEdit) {
    const targets = this.bodyOrder.filter(
      (n) => n.key === key && (n.status === "fitted" || n.status === "clipped"),
    );
    if (!targets.length)
      throw new MotionError(`No thermal material named ${String(key)}`);
    const totalCap = targets.reduce((sum, n) => sum + n.capacity, 0);
    const planned: Array<{
      node: BodyNode<K>;
      nextKelvin: number;
      delta: number;
    }> = [];
    if ("kelvin" in edit && edit.kelvin !== undefined) {
      for (const node of targets) {
        const currentEnergy = node.capacity * node.kelvin;
        const nextEnergy = node.capacity * edit.kelvin;
        planned.push({
          node,
          nextKelvin: edit.kelvin,
          delta: nextEnergy - currentEnergy,
        });
      }
    } else if ("joules" in edit && edit.joules !== undefined) {
      for (const node of targets) {
        const currentEnergy = node.capacity * node.kelvin;
        const delta = edit.joules * (node.capacity / totalCap);
        const nextEnergy = currentEnergy + delta;
        if (!(nextEnergy > 0 && Number.isFinite(nextEnergy)))
          throw new MotionError(
            `Heat withdrawal exceeds thermal energy of ${String(key)}`,
          );
        planned.push({
          node,
          nextKelvin: nextEnergy / node.capacity,
          delta,
        });
      }
    }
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
    const nextKelvin = new Float64Array(newCount);
    nextKelvin.set(batch.kelvin.subarray(0, oldCount));

    for (const [i, item] of samples.entries()) {
      const idx = oldCount + i;
      nextPos[2 * idx] = item.at[0];
      nextPos[2 * idx + 1] = item.at[1];
      nextKelvin[idx] = item.kelvin ?? batch.settings?.kelvin ?? this.ambient;
    }
    batch.count = newCount;
    batch.positions = nextPos;
    batch.kelvin = nextKelvin;

    if (batch.settings) {
      const capacity = batch.properties.mass * batch.settings.specificHeat;
      const source = this.externalBoundary(options.from);
      for (let idx = oldCount; idx < newCount; idx++) {
        const node = this.createSampleNode(batch, idx, capacity);
        batch.nodes.push(node);
        this.recordTransfer(node, source, capacity * nextKelvin[idx]!);
      }
    }
    this.markTopologyChanged();
    this.updateEquilibriumAndActivity(false);
  }

  convertDissipation(
    sourceName: "contact" | "deformation" | "damping",
    targets: ReadonlyArray<{ readonly key: K; readonly interval: Vec }>,
    budget: DissipationBudget,
  ) {
    const available = budget.claim();
    if (!(available > 0)) return;
    const matched: Array<BodyNode<K>> = [];
    for (const t of targets) {
      const node = this.bodyByKeyInterval.get(
        this.lookupSlotKey(t.key, t.interval),
      );
      if (node && !matched.includes(node)) matched.push(node);
    }
    if (!matched.length) {
      this.unconvertedMechanicalLoss += available;
      return;
    }
    const share = available / matched.length;
    const source = this.externalBoundary(sourceName);
    for (const node of matched) {
      node.kelvin = (node.capacity * node.kelvin + share) / node.capacity;
      this.recordTransfer(node, source, share);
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
    if (this.bodyByKeyInterval.size > 0) {
      this.solids.visitSolidTouches((a, b) => {
        const nodeA = this.bodyByKeyInterval.get(
          this.lookupSlotKey(a.key, a.interval),
        );
        const nodeB = this.bodyByKeyInterval.get(
          this.lookupSlotKey(b.key, b.interval),
        );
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
        if (!batch.settings || batch.count === 0) continue;
        const radius = batch.properties.radius;
        for (let i = 0; i < batch.count; i++) {
          querySamples.push({
            id: batch.nodes[i]!.id,
            x: batch.positions[2 * i]!,
            y: batch.positions[2 * i + 1]!,
            radius,
          });
        }
      }
      if (querySamples.length > 0) {
        this.solids.visitSampleTouches(querySamples, (solid, sampleNodeId) => {
          const solidNode = this.bodyByKeyInterval.get(
            this.lookupSlotKey(solid.key, solid.interval),
          );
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
    const touches = this.resolveTouches();
    for (const [idA, idB] of touches) {
      const first = this.nodes.get(idA);
      const second = this.nodes.get(idB);
      if (
        !first ||
        !second ||
        first.kind === "boundary" ||
        second.kind === "boundary"
      )
        continue;
      if (keys.length === 1) {
        const wanted = keys[0]!;
        const matchA = first.kind === "body" && String(first.key) === wanted;
        const matchB = second.kind === "body" && String(second.key) === wanted;
        if (!matchA && !matchB) continue;
        const [from, to] = matchA ? [first, second] : [second, first];
        visit(thermalPair(this.surfaceOf(from), this.surfaceOf(to)));
      } else if (keys.length === 2) {
        const [k0, k1] = [keys[0]!, keys[1]!];
        const aIs0 = first.kind === "body" && String(first.key) === k0;
        const bIs1 = second.kind === "body" && String(second.key) === k1;
        const aIs1 = first.kind === "body" && String(first.key) === k1;
        const bIs0 = second.kind === "body" && String(second.key) === k0;
        if (aIs0 && bIs1)
          visit(thermalPair(this.surfaceOf(first), this.surfaceOf(second)));
        else if (aIs1 && bIs0)
          visit(thermalPair(this.surfaceOf(second), this.surfaceOf(first)));
      } else {
        visit(thermalPair(this.surfaceOf(first), this.surfaceOf(second)));
      }
    }
  }

  private collectDirectSlotEdges(
    visit: (slotA: number, slotB: number, watts: number, slope: number) => void,
  ) {
    const ambientT = this.ambient;
    const ambientT4 = ambientT ** 4;
    const envSlot = this.convectionBoundary.slot;
    const radSlot = this.radiationBoundary.slot;

    const stageAmbient = (
      slot: number,
      kelvin: number,
      settings: ThermalSettings,
      area: number,
    ) => {
      if (area <= 0) return;
      if (settings.convection > 0) {
        const g = settings.convection * area;
        visit(slot, envSlot, g * (ambientT - kelvin), g);
      }
      if (settings.emissivity > 0) {
        const coef = settings.emissivity * stefanBoltzmann * area;
        const peak = kelvin >= ambientT ? kelvin : ambientT;
        visit(
          slot,
          radSlot,
          coef * (ambientT4 - kelvin ** 4),
          4 * coef * peak ** 3,
        );
      }
    };

    for (const node of this.bodyOrder)
      stageAmbient(node.slot, node.kelvin, node.settings, node.area);

    for (const batch of this.batches.values()) {
      const settings = batch.settings;
      if (!settings || batch.count === 0) continue;
      const area = batch.properties.area;
      const kelvins = batch.kelvin;
      const nodes = batch.nodes;
      for (let i = 0; i < batch.count; i++)
        stageAmbient(nodes[i]!.slot, kelvins[i]!, settings, area);
    }

    const touches = this.resolveTouches();
    for (let i = 0; i < touches.length; i++) {
      const [idA, idB] = touches[i]!;
      const a = this.nodes.get(idA);
      const b = this.nodes.get(idB);
      if (!a || !b || a.kind === "boundary" || b.kind === "boundary") continue;
      const gA =
        a.kind === "body"
          ? a.settings.conductance
          : (a.batch.settings?.conductance ?? 0);
      const gB =
        b.kind === "body"
          ? b.settings.conductance
          : (b.batch.settings?.conductance ?? 0);
      const g = seriesConductance(gA, gB);
      if (g <= 0) continue;
      visit(a.slot, b.slot, g * (b.kelvin - a.kelvin), g);
    }
  }

  private collectCustomProposals(
    visit: (proposal: CustomPairProposal) => void,
  ) {
    for (const { pairs, law } of this.exchangeRules) {
      pairs.sample((pair) => {
        visit({
          pair: pair as Pair<unknown, unknown, Heat>,
          rawRate: law(pair.a, pair.b),
        });
      }, this.scope);
    }
  }

  private hasFiniteNodes(): boolean {
    if (this.bodyOrder.length > 0) return true;
    for (const batch of this.batches.values())
      if (batch.settings && batch.count > 0) return true;
    return false;
  }

  step(duration: number) {
    if (!(duration > 0)) {
      this.updateEquilibriumAndActivity(false);
      return;
    }
    if (!this.hasFiniteNodes() && !this.exchangeRules.length) {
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
          if (node.kind === "body") node.kelvin = nextKelvin;
          else node.batch.kelvin[node.index] = nextKelvin;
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
    else node.batch.kelvin[node.index] = kelvin;
  }

  // [LAW:one-source-of-truth] One unified coupled-component pass determines
  // both per-island equilibrium snapping (independent of tau = C/G and other
  // islands) and solver activity at one post-step instant, sampling custom
  // exchange laws only when near steady state or outside an accepted step.
  private updateEquilibriumAndActivity(
    fromAcceptedStep: boolean,
    customOutcome?: CustomStepOutcome,
  ) {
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

    this.collectDirectSlotEdges((sA, sB, watts, slope) =>
      addEdge(sA, sB, watts, slope, false),
    );

    const customEntries: Array<{
      slotA: number;
      slotB: number;
      pair: Pair<unknown, unknown, Heat>;
      law: Response<unknown, unknown, unknown>;
      rate: Heat;
    }> = [];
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
          customEntries.push({
            slotA: sA,
            slotB: sB,
            pair: pair as Pair<unknown, unknown, Heat>,
            law,
            rate: checked,
          });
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
      componentSlots: ReadonlySet<number>,
      targetKelvin: number,
    ): {
      readonly canSnapIsothermal: boolean;
      readonly canSettleDriven: boolean;
    } => {
      let allSurfaceLawsVanish = true;
      let hasOpaquePayload = false;
      let opaqueNearZero = true;
      for (const entry of customEntries) {
        if (
          !componentSlots.has(entry.slotA) &&
          !componentSlots.has(entry.slotB)
        )
          continue;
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
    let anyActiveIsland = false;

    for (let rootSlot = 0; rootSlot < slotCount; rootSlot++) {
      const rootNode = activeSlots[rootSlot]!;
      if (rootNode.kind === "boundary" || visited[rootSlot]) continue;

      const componentSlots: number[] = [];
      const componentSet = new Set<number>();
      const queue: number[] = [rootSlot];
      visited[rootSlot] = 1;
      while (queue.length) {
        const cur = queue.shift()!;
        componentSlots.push(cur);
        componentSet.add(cur);
        for (const nb of adj[cur]!) {
          if (visited[nb]) continue;
          visited[nb] = 1;
          queue.push(nb);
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
        const n = activeSlots[s] as BodyNode<K> | SampleNode<K>;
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

      if (coupledToAmbient) {
        const withinAmb = componentSlots.every(
          (s) =>
            Math.abs(activeSlots[s]!.kelvin - this.ambient) <=
            equilibriumKelvinTolerance,
        );
        const customAmb = islandHasCustom
          ? inspectCustomIsothermal(componentSet, this.ambient)
          : undefined;
        if (withinAmb && (!customAmb || customAmb.canSnapIsothermal)) {
          if (fromAcceptedStep) {
            // Multi-source BFS rooted at all ambient-coupled nodes guarantees
            // every insulated member discharges its residual along parentSlot
            // to an ambient-coupled root without energy loss.
            const ambVisited = new Uint8Array(slotCount);
            const ambOrder: number[] = [];
            const parentSlot = new Int32Array(slotCount).fill(-1);
            for (const s of componentSlots) {
              if (envSlope[s]! + radSlope[s]! > 0) {
                ambVisited[s] = 1;
                ambOrder.push(s);
              }
            }
            for (let head = 0; head < ambOrder.length; head++) {
              const cur = ambOrder[head]!;
              for (const nb of adj[cur]!) {
                if (ambVisited[nb] || !componentSet.has(nb)) continue;
                ambVisited[nb] = 1;
                parentSlot[nb] = cur;
                ambOrder.push(nb);
              }
            }
            const residual = new Float64Array(slotCount);
            for (const s of componentSlots) {
              const n = activeSlots[s] as BodyNode<K> | SampleNode<K>;
              residual[s] = n.capacity * (this.ambient - n.kelvin);
            }
            for (let i = ambOrder.length - 1; i >= 0; i--) {
              const s = ambOrder[i]!;
              const n = activeSlots[s] as BodyNode<K> | SampleNode<K>;
              const gEnv = envSlope[s]!;
              const gRad = radSlope[s]!;
              const need = residual[s]!;
              if (gEnv + gRad > 0) {
                if (need !== 0) {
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
              } else {
                const pSlot = parentSlot[s]!;
                if (pSlot < 0)
                  throw new MotionError(
                    "Disconnected node in ambient thermal component",
                  );
                if (need !== 0) {
                  this.recordTransfer(n, activeSlots[pSlot]!, need);
                  residual[pSlot]! += need;
                }
              }
              this.setFiniteNodeKelvin(n, this.ambient);
            }
          } else {
            const anyOff = componentSlots.some(
              (s) => activeSlots[s]!.kelvin !== this.ambient,
            );
            if (anyOff) anyActiveIsland = true;
          }
          continue;
        }
        if (
          customAmb?.canSettleDriven &&
          isDrivenCustomSteadyState(
            componentSlots,
            componentNetWatts,
            componentExtSlope,
          )
        )
          continue;
        anyActiveIsland = true;
        continue;
      }

      if (componentSlots.length === 1) {
        const s = componentSlots[0]!;
        if (Math.abs(netWatts[s]!) > 0) anyActiveIsland = true;
        continue;
      }
      const eq = totalEnergy / totalCap;
      const withinEq = componentSlots.every(
        (s) =>
          Math.abs(activeSlots[s]!.kelvin - eq) <= equilibriumKelvinTolerance,
      );
      const customEq = islandHasCustom
        ? inspectCustomIsothermal(componentSet, eq)
        : undefined;
      if (withinEq && (!customEq || customEq.canSnapIsothermal)) {
        if (fromAcceptedStep) {
          const treeVisited = new Uint8Array(slotCount);
          const treeOrder: number[] = [componentSlots[0]!];
          const parentSlot = new Int32Array(slotCount).fill(-1);
          treeVisited[componentSlots[0]!] = 1;
          for (let head = 0; head < treeOrder.length; head++) {
            const cur = treeOrder[head]!;
            for (const nb of adj[cur]!) {
              if (treeVisited[nb] || !componentSet.has(nb)) continue;
              treeVisited[nb] = 1;
              parentSlot[nb] = cur;
              treeOrder.push(nb);
            }
          }
          const residual = new Float64Array(slotCount);
          for (const s of componentSlots) {
            const n = activeSlots[s] as BodyNode<K> | SampleNode<K>;
            residual[s] = n.capacity * (eq - n.kelvin);
          }
          for (let i = treeOrder.length - 1; i >= 1; i--) {
            const s = treeOrder[i]!;
            const n = activeSlots[s] as BodyNode<K> | SampleNode<K>;
            const pSlot = parentSlot[s]!;
            const need = residual[s]!;
            if (need !== 0) {
              this.recordTransfer(n, activeSlots[pSlot]!, need);
              residual[pSlot]! += need;
            }
            this.setFiniteNodeKelvin(n, eq);
          }
          this.setFiniteNodeKelvin(
            activeSlots[treeOrder[0]!] as BodyNode<K> | SampleNode<K>,
            eq,
          );
        } else {
          const anyDiff = componentSlots.some(
            (s) => activeSlots[s]!.kelvin !== eq,
          );
          if (anyDiff) anyActiveIsland = true;
        }
        continue;
      }
      if (
        customEq?.canSettleDriven &&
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
    const bodies: Array<ThermalBody<K>> = this.bodyOrder.map((node) => ({
      key: node.key,
      status: node.status,
      interval: [...node.interval] as Vec,
      area: node.area,
      capacity: node.capacity,
      kelvin: node.kelvin,
      energy: node.capacity * node.kelvin,
    }));

    // [LAW:nothing-unseen] Omit non-thermal populations from ThermalSummary so
    // ThermalSampleBatch always carries valid thermal capacity and kelvin data.
    const populations: ThermalSampleBatch[] = [];
    const ordinals = new Map<object, number>();
    const orderedBatches = Array.from(this.batches.values())
      .filter((batch) => Boolean(batch.settings))
      .sort((a, b) => a.ordinal - b.ordinal);
    for (const batch of orderedBatches) {
      const c = batch.properties.mass * batch.settings!.specificHeat;
      const kelvins = Array.from(batch.kelvin.subarray(0, batch.count));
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
