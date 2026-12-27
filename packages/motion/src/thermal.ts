import type { AirGrid } from "./air.js";
import type { ParticleWorld } from "./particles.js";
import { Swarm, Drag, balance, type SavedParticle } from "./particles.js";
import type { Wind } from "./values.js";
import type { ContactLossTicket } from "./contacts.js";
import type { Radiation } from "./geometry.js";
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
  defaultAmbientKelvin,
  type DepositConfig,
  type DepositSample,
  type HeatEdit,
  type PopulationProperties,
  type ThermalSettings,
} from "./values.js";

// Stefan-Boltzmann constant in W / (m² · K⁴).
export const stefanBoltzmann = 5.670374419e-8;

const equilibriumKelvinTolerance = 1e-4;

// Population handles belong to the observation that sampled them, including
// after a rollback. The summary itself remains serializable.
const summaryPopulations = new WeakMap<
  ThermalSummary<unknown>,
  ReadonlyMap<object, number>
>();

export function lookupPopulationSamples(
  summary: ThermalSummary<unknown>,
  population: object,
): ThermalSampleBatch {
  const index = summaryPopulations.get(summary)?.get(population);
  if (index === undefined)
    throw new MotionError(
      "Population has no thermal state in this observation's world",
    );
  return summary.populations[index]!;
}

export type SavedPopulationBatch = {
  readonly particles: SavedParticle[] | undefined;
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
  readonly gas: ReturnType<typeof balance>;
  readonly nextBatchOrdinal: number;
  readonly temperatures: ReadonlyMap<number, number>;
  readonly populations: readonly SavedPopulationBatch[];
  readonly transfers: ReadonlyArray<readonly [string, ThermalTransfer<K>]>;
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

interface BodyNode<K> {
  departure?: symbol | undefined;
  readonly partId: number;
  readonly key: K;
  interval: Vec;
  status: Piece<K>["status"];
  mass: number;
  area: number;
  settings: ThermalSettings;
  capacity: number;
  kelvin: number;
}

interface EquippedPopulationThermal {
  readonly kind: "equipped";
  settings: ThermalSettings;
  kelvin: Float64Array;
}

type PopulationThermalState =
  | { readonly kind: "unequipped" }
  | EquippedPopulationThermal;

// [LAW:single-enforcer] Only the backing store has spare capacity. Every
// consumer, including sleep and retirement, sees exactly the live samples.
function extend(values: Float64Array, length: number) {
  const capacity = values.buffer.byteLength / Float64Array.BYTES_PER_ELEMENT;
  if (length <= capacity) return new Float64Array(values.buffer, 0, length);
  const storage = new Float64Array(Math.max(length, capacity * 2));
  storage.set(values);
  return storage.subarray(0, length);
}

interface PopulationBatch {
  readonly swarm: Swarm | undefined;
  readonly handle: object;
  readonly ordinal: number;
  readonly properties: PopulationProperties;
  count: number;
  positions: Float64Array;
  thermal: PopulationThermalState;
}

function canCool(settings: ThermalSettings) {
  return settings.convection > 0 || settings.emissivity > 0;
}

// [LAW:types-are-the-program] Only unclaimed debris carries frozenSettings.
// An approaching piece is detached for input but already has a live owner.
export type PortionThermalDescriptor<K> = {
  readonly partId: number;
  readonly key: K;
  readonly interval: Vec;
  readonly mass: number;
  readonly area: number;
} & (
  | { readonly status: Piece<K>["status"] }
  | {
      readonly status: "detached" | "retiring";
      readonly departure?: symbol | undefined;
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
}

export class Thermal<K> {
  // [LAW:one-source-of-truth] Index live body nodes in deterministic host order
  // by unique portion partId so 2D fragments sharing horizontal intervals and
  // coexisting detached/fitted generations of the same key never alias.
  private bodyByPart = new Map<number, BodyNode<K>>();
  private readonly hotDepartures = new Set<symbol>();

  // [LAW:one-source-of-truth] Rebuild membership during the thermal
  // traversal that already sees each change, including ambient and reheating.
  private track(node: BodyNode<K>) {
    if (node.departure && node.kelvin > this.ambient)
      this.hotDepartures.add(node.departure);
  }

  hot(departure: symbol) {
    return this.hotDepartures.has(departure);
  }
  private readonly batches = new Map<object, PopulationBatch>();
  private nextBatchOrdinal = 0;

  private ambient = defaultAmbientKelvin;
  private readonly pendingTransfers = new Map<string, ThermalTransfer<K>>();
  private environmentJoules = 0;
  private emittedJoules = 0;
  private convertedJoules = 0;
  private unconvertedMechanicalLoss = 0;

  private gas = balance();
  private readonly drag = new Drag();
  constructor(
    private readonly world: ParticleWorld<K>,
    saved?: SavedThermalState<K>,
  ) {
    if (saved) {
      this.gas = { ...saved.gas };
      this.nextBatchOrdinal = saved.nextBatchOrdinal;
      for (const [key, transfer] of saved.transfers)
        this.pendingTransfers.set(key, transfer);
      this.environmentJoules = saved.environmentJoules;
      this.emittedJoules = saved.emittedJoules;
      this.convertedJoules = saved.convertedJoules;
      this.unconvertedMechanicalLoss = saved.unconvertedMechanicalLoss;
    }
  }

  dispose() {
    this.bodyByPart.clear();
    this.batches.clear();
    this.pendingTransfers.clear();
  }

  get active(): boolean {
    for (const node of this.bodyByPart.values())
      if (canCool(node.settings) && node.kelvin !== this.ambient) return true;
    for (const { thermal } of this.batches.values())
      if (
        thermal.kind === "equipped" &&
        canCool(thermal.settings) &&
        thermal.kelvin.some((t) => t !== this.ambient)
      )
        return true;
    return false;
  }

  get byteLength(): number {
    let bytes = 0;
    for (const batch of this.batches.values())
      bytes += batch.count * (batch.thermal.kind === "equipped" ? 24 : 16);
    return bytes;
  }

  capture(): SavedThermalState<K> {
    return {
      gas: { ...this.gas },
      nextBatchOrdinal: this.nextBatchOrdinal,
      temperatures: new Map(
        Array.from(this.bodyByPart, ([id, node]) => [id, node.kelvin] as const),
      ),
      populations: Array.from(this.batches.values(), (batch) => ({
        particles: batch.swarm?.capture(),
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
      transfers: Array.from(this.pendingTransfers),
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
    for (const savedBatch of saved.populations) {
      const settings = claims.populations.get(savedBatch.handle)?.thermal;
      const batch: PopulationBatch = {
        swarm: savedBatch.properties.flight
          ? new Swarm(savedBatch.properties.flight)
          : undefined,
        handle: savedBatch.handle,
        ordinal: savedBatch.ordinal,
        properties: savedBatch.properties,
        count: savedBatch.count,
        positions: savedBatch.positions.slice(),
        thermal: { kind: "unequipped" },
      };
      if (batch.swarm)
        for (const item of savedBatch.particles!)
          batch.swarm.items.push(
            this.world.attach(
              batch.swarm.flight,
              this.world.solver.getRigidBody(item.handle),
              item.id,
              item.solid,
            ),
          );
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
      }
    }
    this.syncPortions(claims, portions, saved.temperatures);
  }

  // Discrete events are grouped by portion or batch. Ambient cooling has
  // its own totals and never creates a transfer per particle per tick.
  private recordTransfer(
    node: BodyNode<K> | PopulationBatch,
    source: string,
    joules: number,
  ) {
    if (joules === 0) return;
    const key =
      "partId" in node
        ? `body:${node.partId}:${source}`
        : `population:${node.ordinal}:${source}`;
    const prior = this.pendingTransfers.get(key);
    const target: ThermalParticipant<K> =
      prior?.target ??
      ("partId" in node
        ? { kind: "body", key: node.key, interval: node.interval }
        : { kind: "population", population: node.ordinal });
    this.pendingTransfers.set(key, {
      target,
      source,
      joules: (prior?.joules ?? 0) + joules,
    });
  }

  private equipBatch(
    batch: PopulationBatch,
    settings: ThermalSettings,
    savedKelvin?: Float64Array,
  ) {
    const initK = settings.kelvin ?? this.ambient;
    const kelvin = savedKelvin
      ? savedKelvin.slice()
      : new Float64Array(batch.count).fill(initK);
    batch.thermal = { kind: "equipped", settings, kelvin };
    if (!savedKelvin) {
      const capacity = batch.properties.mass * settings.specificHeat;
      this.recordTransfer(batch, "admitted", capacity * initK * batch.count);
    }
  }

  private unequipBatch(batch: PopulationBatch) {
    if (batch.thermal.kind !== "equipped") return;
    const capacity =
      batch.properties.mass * batch.thermal.settings.specificHeat;
    let energy = 0;
    for (const t of batch.thermal.kelvin) energy += capacity * t;
    this.recordTransfer(batch, "retired", -energy);
    batch.thermal = { kind: "unequipped" };
  }

  private createOrUpdateBatch(
    handle: object,
    properties: PopulationProperties,
    settings: ThermalSettings | undefined,
  ): PopulationBatch {
    let batch = this.batches.get(handle);
    if (!batch) {
      batch = {
        handle,
        swarm: properties.flight ? new Swarm(properties.flight) : undefined,
        ordinal: this.nextBatchOrdinal++,
        properties,
        count: 0,
        positions: new Float64Array(0),
        thermal: { kind: "unequipped" },
      };
      this.batches.set(handle, batch);
      if (settings) this.equipBatch(batch, settings);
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
      if ("frozenSettings" in p) continue;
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
    const wasActive = this.active;
    const ambientChanged = this.ambient !== claims.ambient;
    this.ambient = claims.ambient;

    let popChanged = false;
    for (const [handle, batch] of [...this.batches]) {
      if (!claims.populations.has(handle)) {
        this.unequipBatch(batch);
        if (batch.swarm)
          for (const item of batch.swarm.items)
            batch.swarm.remove(this.world.solver, item, this.gas);
        this.batches.delete(handle);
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
      ambientChanged || popChanged || bodyChanged || wasActive !== this.active
    );
  }

  private createBodyNode(
    partId: number,
    key: K,
    status: Piece<K>["status"],
    rawInterval: Vec,
    mass: number,
    area: number,
    settings: ThermalSettings,
    kelvin: number,
  ): BodyNode<K> {
    const interval: Vec = [...rawInterval];
    return {
      partId,
      key,
      interval,
      status,
      mass,
      area,
      settings,
      capacity: mass * settings.specificHeat,
      kelvin,
    };
  }

  private syncPortions(
    claims: ThermalClaimsView<K>,
    portions: ReadonlyArray<PortionThermalDescriptor<K>>,
    savedTemperatures?: ReadonlyMap<number, number>,
  ): boolean {
    let changed = false;
    const nextByPart = new Map<number, BodyNode<K>>();
    this.hotDepartures.clear();

    for (const p of portions) {
      // [LAW:composability] Severed detached debris carries its own frozen
      // thermal properties independent of subsequent unmounts or remounts of key.
      const settings =
        "frozenSettings" in p ? p.frozenSettings : claims.thermals.get(p.key);
      if (!settings) continue;

      let node = this.bodyByPart.get(p.partId);
      if (!node) {
        const initialKelvin =
          savedTemperatures?.get(p.partId) ?? settings.kelvin ?? this.ambient;
        node = this.createBodyNode(
          p.partId,
          p.key,
          p.status,
          p.interval,
          p.mass,
          p.area,
          settings,
          initialKelvin,
        );
        // [LAW:dataflow-not-control-flow] Every new thermal portion imports its
        // initial enthalpy from boundary "admitted" symmetrically with "retired",
        // preserving First-Law energy balance across initial fit, refit, replace, and toggles.
        if (!savedTemperatures) {
          this.recordTransfer(node, "admitted", node.capacity * initialKelvin);
        }
        changed = true;
      } else {
        if (node.settings.specificHeat !== settings.specificHeat)
          throw new MotionError(
            `Cannot redefine live specificHeat on ${String(p.key)}`,
          );
        if (
          node.settings.convection !== settings.convection ||
          node.settings.emissivity !== settings.emissivity ||
          node.area !== p.area
        )
          changed = true;
        node.status = p.status;
        if (
          node.interval[0] !== p.interval[0] ||
          node.interval[1] !== p.interval[1]
        ) {
          node.interval = [...p.interval];
        }
        node.area = p.area;
        node.settings = settings;
        if (node.mass !== p.mass) {
          node.mass = p.mass;
          node.capacity = p.mass * settings.specificHeat;
          changed = true;
        }
      }
      node.departure = "frozenSettings" in p ? p.departure : undefined;
      this.track(node);
      nextByPart.set(p.partId, node);
    }

    for (const [partId, node] of this.bodyByPart) {
      if (nextByPart.has(partId)) continue;
      this.recordTransfer(node, "retired", -(node.capacity * node.kelvin));
      changed = true;
    }

    this.bodyByPart = nextByPart;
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
    const { key, settings, kelvin: parentKelvin } = parent;
    const c = settings.specificHeat;
    let totalWeight = 0;
    for (const child of children) {
      if (child.heatWeight > 0) totalWeight += child.heatWeight;
    }
    const totalMass = children.reduce((sum, ch) => sum + ch.mass, 0);
    // [LAW:no-ambient-temporal-coupling] Replace thermal identities here.
    // syncPortions orders them after all sibling splits have completed.
    this.bodyByPart.delete(parentPartId);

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
        key,
        child.status,
        child.interval,
        child.mass,
        child.area,
        settings,
        childKelvin,
      );
      this.bodyByPart.set(child.partId, node);
      this.recordTransfer(node, "fracture", share);
    }

    if (fractureHeat > 0) this.convertedJoules += fractureHeat;
  }

  applyMassTransfer(
    partId: number,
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
      this.recordTransfer(node, removedTo, -qOut);
    }
    if (addedMass > 0 && addedFrom) {
      const tIn = addedKelvin ?? this.ambient;
      const qIn = addedMass * c * tIn;
      energy += qIn;
      this.recordTransfer(node, addedFrom, qIn);
    }
    const converted = budget.claim();
    if (converted > 0) {
      energy += converted;
      this.convertedJoules += converted;
      this.recordTransfer(node, "mixing", converted);
    }
    node.mass = afterMass;
    node.capacity = afterMass * c;
    node.kelvin = energy / node.capacity;
    if (!(node.kelvin > 0 && Number.isFinite(node.kelvin)))
      throw new MotionError(
        `Transfer left invalid temperature on ${String(key)}`,
      );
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
    for (const { node, nextKelvin, delta } of planned) {
      node.kelvin = nextKelvin;
      this.recordTransfer(node, edit.from, delta);
    }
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
    const nextPos = extend(batch.positions, newCount * 2);
    for (const [i, item] of samples.entries()) {
      const idx = oldCount + i;
      if (batch.swarm)
        batch.swarm.items.push(
          this.world.launch(batch.swarm.flight, batch.properties.mass, item),
        );
      nextPos[2 * idx] = item.at[0];
      nextPos[2 * idx + 1] = item.at[1];
    }
    batch.count = newCount;
    batch.positions = nextPos;

    if (batch.thermal.kind === "equipped") {
      const equipped = batch.thermal;
      const nextKelvin = extend(equipped.kelvin, newCount);
      for (const [i, item] of samples.entries()) {
        nextKelvin[oldCount + i] =
          item.kelvin ?? equipped.settings.kelvin ?? this.ambient;
      }
      equipped.kelvin = nextKelvin;
      const capacity = batch.properties.mass * equipped.settings.specificHeat;
      let energy = 0;
      for (let idx = oldCount; idx < newCount; idx++)
        energy += capacity * nextKelvin[idx]!;
      this.recordTransfer(batch, options.from, energy);
    }
  }

  get moving() {
    for (const batch of this.batches.values())
      if (batch.swarm?.moving) return true;
    return false;
  }
  wakeParticles() {
    for (const batch of this.batches.values()) batch.swarm?.wake();
  }
  advanceParticles(
    dt: number,
    wind: Wind = { density: 1.2, x: 0, y: 0 },
    air?: AirGrid,
  ) {
    for (const batch of this.batches.values()) {
      if (!batch.swarm) continue;
      let loss = 0;
      for (let i = 0; i < batch.count; i++) {
        const heat = batch.swarm.drag(
          i,
          this.drag,
          wind,
          batch.properties.area,
          dt,
          this.gas,
          air,
        );
        loss += heat;
        if (batch.thermal.kind === "equipped") this.warm(batch, i, heat);
      }
      if (batch.thermal.kind === "equipped") {
        this.convertedJoules += loss;
        this.recordTransfer(batch, "drag", loss);
      } else this.unconvertedMechanicalLoss += loss;
    }
  }
  private warm(batch: PopulationBatch, i: number, heat: number) {
    const t = batch.thermal;
    if (t.kind === "equipped")
      t.kelvin[i] =
        t.kelvin[i]! + heat / (batch.properties.mass * t.settings.specificHeat);
  }
  collectParticles() {
    for (const batch of this.batches.values()) {
      if (!batch.swarm) continue;
      const t = batch.thermal;
      const retired = batch.swarm.collect(
        this.world.solver,
        this.gas,
        batch.positions,
        t.kind === "equipped" ? t.kelvin : undefined,
      );
      if (batch.count === batch.swarm.items.length) continue;
      batch.count = batch.swarm.items.length;
      batch.positions = batch.positions.subarray(0, batch.count * 2);
      if (t.kind === "equipped") {
        t.kelvin = t.kelvin.subarray(0, batch.count);
        this.recordTransfer(
          batch,
          "export",
          -retired * batch.properties.mass * t.settings.specificHeat,
        );
      }
    }
  }
  takeParticles() {
    const particles = [];
    for (const batch of this.batches.values())
      if (batch.swarm)
        particles.push(batch.swarm.sample(batch.ordinal, batch.positions));
    const gas = this.gas;
    this.gas = balance();
    return { particles, gas };
  }

  // [LAW:one-source-of-truth] Sum each original side's remaining work before
  // expanding its children. A slab struck at many points can split into many
  // chips in the same tick. Visit each contact and each child only once.
  convertContacts(
    contacts: readonly ContactLossTicket[],
    replacements: ReadonlyMap<number, readonly number[]>,
  ) {
    if (!contacts.length) return;
    const shares = new Map<number, number>();
    const replaced = new Set<number>();
    for (const [parent, children] of replacements)
      if (children.some((id) => this.bodyByPart.has(id))) replaced.add(parent);
    const incident = new Set<number>();
    for (const { partA, partB } of contacts) {
      incident.add(partA);
      incident.add(partB);
    }
    const grains = new Map<number, { batch: PopulationBatch; index: number }>();
    for (const batch of this.batches.values())
      if (batch.thermal.kind === "equipped" && batch.swarm)
        batch.swarm.items.forEach(
          ({ id }, index) =>
            incident.has(id) && grains.set(id, { batch, index }),
        );
    const equipped = (id: number) =>
      grains.has(id) || this.bodyByPart.has(id) || replaced.has(id);
    for (const { partA, partB, budget } of contacts) {
      const loss = budget.claim();
      if (!loss) continue;
      const a = equipped(partA),
        b = equipped(partB);
      if (!a && !b) {
        this.unconvertedMechanicalLoss += loss;
        continue;
      }
      const share = a && b ? loss / 2 : loss;
      if (a) shares.set(partA, (shares.get(partA) ?? 0) + share);
      if (b) shares.set(partB, (shares.get(partB) ?? 0) + share);
    }
    for (const [id, heat] of shares) {
      const grain = grains.get(id);
      if (grain) {
        this.warm(grain.batch, grain.index, heat);
        this.recordTransfer(grain.batch, "contact", heat);
        this.convertedJoules += heat;
        continue;
      }
      const children = replacements.get(id);
      if (children) this.distribute("contact", [children], heat);
      else {
        this.depositHeat(this.bodyByPart.get(id)!, "contact", heat);
        this.convertedJoules += heat;
      }
    }
  }

  private depositHeat(node: BodyNode<K>, source: string, share: number) {
    node.kelvin = (node.capacity * node.kelvin + share) / node.capacity;
    this.recordTransfer(node, source, share);
  }

  convertDissipation(
    source: "deformation" | "damping",
    participantGroups: ReadonlyArray<readonly number[]>,
    budget: DissipationBudget,
  ) {
    this.distribute(source, participantGroups, budget.claim());
  }

  // [LAW:one-source-of-truth] Partition dissipated mechanical energy equally
  // across thermally equipped participating sides, and by heat capacity within
  // each side so fracturing one colliding body into N fragments never dilutes
  // the unfractured partner's share or overheats tiny slivers.
  private distribute(
    source: "contact" | "deformation" | "damping",
    participantGroups: ReadonlyArray<readonly number[]>,
    available: number,
  ) {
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
        if (node && !seenIds.has(partId)) {
          seenIds.add(partId);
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
    for (const side of equippedSides) {
      for (const node of side.nodes) {
        const weight =
          side.totalCapacity > 0
            ? node.capacity / side.totalCapacity
            : 1 / side.nodes.length;
        const share = sideShare * weight;
        if (!(share > 0)) continue;
        this.depositHeat(node, source, share);
      }
    }
    this.convertedJoules += available;
  }

  // Both fluxes share the same ambient temperature. Factor the difference
  // of fourth powers to get the radiative coefficient at this temperature.
  // Hold that coefficient for one tick and integrate the resulting exponential
  // exactly. A tiny spark can reach ambient in one step without overshooting.
  private cool(
    kelvin: number,
    capacity: number,
    area: number,
    settings: ThermalSettings,
    seconds: number,
  ) {
    const air = this.ambient;
    if (kelvin === air || !canCool(settings)) return kelvin;
    const convection = settings.convection;
    const radiation =
      settings.emissivity *
      stefanBoltzmann *
      (kelvin + air) *
      (kelvin * kelvin + air * air);
    const combined = convection + radiation;
    const fraction = -Math.expm1((-seconds * area * combined) / capacity);
    const cooled = kelvin * (1 - fraction) + air * fraction;
    const next =
      Math.abs(cooled - air) <= equilibriumKelvinTolerance ? air : cooled;
    if (!(next > 0 && Number.isFinite(next)))
      throw new MotionError("Invalid temperature after cooling");
    const joules = (next - kelvin) * capacity;
    const convected = joules * (convection / combined);
    this.environmentJoules += convected;
    this.emittedJoules += convected - joules;
    return next;
  }

  step(seconds: number) {
    if (!(seconds > 0)) return;
    this.hotDepartures.clear();
    for (const node of this.bodyByPart.values()) {
      node.kelvin = this.cool(
        node.kelvin,
        node.capacity,
        node.area,
        node.settings,
        seconds,
      );
      this.track(node);
    }
    for (const { properties, thermal } of this.batches.values()) {
      if (thermal.kind !== "equipped") continue;
      const { kelvin, settings } = thermal;
      const capacity = properties.mass * settings.specificHeat;
      for (let i = 0; i < kelvin.length; i++)
        kelvin[i] = this.cool(
          kelvin[i]!,
          capacity,
          properties.area,
          settings,
          seconds,
        );
    }
  }

  // [LAW:one-source-of-truth] A camera can revisit this sample after a
  // later edit. Copy the radiating state, never the mutable node or ledger.
  radiation(partId: number): Radiation | undefined {
    const node = this.bodyByPart.get(partId);
    if (!node?.settings.emissivity) return;
    return {
      kelvin: node.kelvin,
      emissivity: node.settings.emissivity,
      area: node.area,
    };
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
        ): batch is PopulationBatch & {
          readonly thermal: EquippedPopulationThermal;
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

    const transfers = Array.from(this.pendingTransfers.values()).filter(
      (t) => t.joules !== 0,
    );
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
    summaryPopulations.set(summary, ordinals);
    return summary;
  }
}
