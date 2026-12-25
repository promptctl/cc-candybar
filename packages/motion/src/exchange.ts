import {
  MotionError,
  type ThermalSampleBatch,
  type ThermalSummary,
} from "./contract.js";

// [LAW:types-are-the-program] [LAW:parse-dont-validate] Opaque world-scoped
// endpoint tokens and enumerable pair links ensure every committed transfer
// comes from an exchange owner whose endpoints participated in trial bounding.
const scopeBrand = Symbol("exchange brand");
const pairBrand = Symbol("thermal pair");

export const internalScope = Symbol("exchange scope");
export const internalPairLink = Symbol("pair link");

export interface ExchangeScope {
  readonly [scopeBrand]: true;
}

export interface ThermalEndpoint {
  readonly [scopeBrand]: true;
}

export interface InternalScope extends ExchangeScope {
  readonly [internalScope]: symbol;
}

export interface InternalThermalEndpoint extends ThermalEndpoint {
  readonly [internalScope]: symbol;
  readonly id: number;
}

export interface Heat {
  /** Signed heat flow into the first surface in watts (J/s). */
  readonly watts: number;
  /** Nonnegative magnitude slope d|watts|/dK in W/K for coupled rate limiting. */
  readonly wattsPerKelvin: number;
}

export interface Surface {
  readonly endpoint: ThermalEndpoint;
  readonly kelvin: number;
  readonly area: number;
  readonly capacity: number;
}

export type Response<A, B, T> = (a: A, b: B) => T;

export interface Ledger {
  heat(
    a: ThermalEndpoint,
    b: ThermalEndpoint,
    heat: Heat,
    seconds: number,
  ): void;
}

export interface HeatPairLink {
  readonly kind: "heat";
  readonly a: InternalThermalEndpoint;
  readonly b: InternalThermalEndpoint;
}

export interface Pair<A, B, T> {
  readonly [pairBrand]: (rate: T) => T;
  readonly a: A;
  readonly b: B;
  maxSeconds(rate: T): number;
  commit(ledger: Ledger, rate: T, seconds: number): void;
}

export interface Pairs<K, A, B, T> {
  readonly keys: readonly K[];
  sample(visit: (pair: Pair<A, B, T>) => void, scope: ExchangeScope): void;
}

// [LAW:one-way-deps] [LAW:types-are-the-program] Keep discriminated exchange
// rule entries and WeakMap registries in exchange.ts so rules.ts stays strictly
// below thermal.ts and sameExchangeRule compares conductance by value rather
// than transient closure identity.
export type ExchangeRuleEntry =
  | {
      readonly kind: "exchange";
      readonly pairs: Pairs<string, unknown, unknown, unknown>;
      readonly law: Response<unknown, unknown, unknown>;
    }
  | {
      readonly kind: "conduction";
      readonly pairs: Pairs<string, unknown, unknown, unknown>;
      readonly conductance: number;
      readonly law: Response<unknown, unknown, unknown>;
    };

export function sameExchangeRule(
  left: ExchangeRuleEntry,
  right: ExchangeRuleEntry,
): boolean {
  if (left.kind !== right.kind || left.pairs !== right.pairs) return false;
  return left.kind === "conduction" && right.kind === "conduction"
    ? Object.is(left.conductance, right.conductance)
    : left.law === right.law;
}

export interface TouchSurfaceReader {
  visitContactPairs(
    keys: readonly string[],
    visit: (pair: Pair<Surface, Surface, Heat>) => void,
  ): void;
}

// [LAW:no-shared-mutable-globals] Scoped by each Dynamics instance's private
// ExchangeScope token and unregistered on dispose so disposed scopes fail loudly.
const scopeReaders = new WeakMap<ExchangeScope, TouchSurfaceReader>();
const summaryPopulations = new WeakMap<
  ThermalSummary<unknown>,
  ReadonlyMap<object, number>
>();

export function registerTouchReader(
  scope: ExchangeScope,
  reader: TouchSurfaceReader,
) {
  scopeReaders.set(scope, reader);
}

export function unregisterTouchReader(scope: ExchangeScope) {
  scopeReaders.delete(scope);
}

export function lookupTouchReader(scope: ExchangeScope): TouchSurfaceReader {
  const reader = scopeReaders.get(scope);
  if (!reader)
    throw new MotionError(
      "Contact pairs must be sampled inside an active motion world",
    );
  return reader;
}

export function registerSummaryPopulations(
  summary: ThermalSummary<unknown>,
  ordinals: ReadonlyMap<object, number>,
) {
  summaryPopulations.set(summary, ordinals);
}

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

export function createExchangeScope(): InternalScope {
  const token = Symbol("thermal world");
  return Object.freeze({
    [scopeBrand]: true as const,
    [internalScope]: token,
  });
}

export function createThermalEndpoint(
  scope: InternalScope,
  id: number,
): InternalThermalEndpoint {
  return {
    [scopeBrand]: true as const,
    [internalScope]: scope[internalScope],
    id,
  };
}

function isInternalEndpoint(value: unknown): value is InternalThermalEndpoint {
  return (
    typeof value === "object" &&
    value !== null &&
    internalScope in value &&
    typeof (value as InternalThermalEndpoint)[internalScope] === "symbol" &&
    typeof (value as InternalThermalEndpoint).id === "number"
  );
}

export function isThermalSurface(value: unknown): value is Surface {
  return (
    typeof value === "object" &&
    value !== null &&
    "endpoint" in value &&
    isInternalEndpoint((value as Surface).endpoint)
  );
}

export function requireScopeEndpoint(
  scope: InternalScope,
  endpoint: ThermalEndpoint,
): InternalThermalEndpoint {
  if (
    !isInternalEndpoint(endpoint) ||
    endpoint[internalScope] !== scope[internalScope]
  )
    throw new MotionError("Expected a thermal endpoint from this world");
  return endpoint;
}

export function requireHeatLink(
  scope: InternalScope,
  pair: object,
): HeatPairLink {
  const link =
    typeof pair === "object" && pair !== null
      ? (pair as { readonly [internalPairLink]?: HeatPairLink })[
          internalPairLink
        ]
      : undefined;
  if (!link || link.kind !== "heat")
    throw new MotionError("Expected a thermal pair constructed by thermalPair");
  requireScopeEndpoint(scope, link.a);
  requireScopeEndpoint(scope, link.b);
  return link;
}

export function thermalPair(
  a: Surface,
  b: Surface,
  maxSeconds?: (rate: Heat) => number,
): Pair<Surface, Surface, Heat>;
export function thermalPair<A, B>(
  aEndpoint: ThermalEndpoint,
  a: A,
  bEndpoint: ThermalEndpoint,
  b: B,
  maxSeconds?: (rate: Heat) => number,
): Pair<A, B, Heat>;
export function thermalPair<A, B>(
  first: Surface | ThermalEndpoint,
  second: Surface | A,
  third?: ((rate: Heat) => number) | ThermalEndpoint,
  fourth?: B,
  fifth?: (rate: Heat) => number,
): Pair<A, B, Heat> | Pair<Surface, Surface, Heat> {
  // [LAW:parse-dont-validate] Distinguish the two overloads by the internal
  // endpoint brand rather than duck-typing user payloads with an `endpoint` key.
  if (!isInternalEndpoint(first)) {
    if (!isThermalSurface(first) || !isThermalSurface(second))
      throw new MotionError(
        "thermalPair expects two Surfaces or (endpointA, a, endpointB, b)",
      );
    const limit = third as ((rate: Heat) => number) | undefined;
    return buildThermalPair(
      first.endpoint,
      first,
      second.endpoint,
      second,
      limit,
    );
  }
  return buildThermalPair(
    first,
    second as A,
    third as ThermalEndpoint,
    fourth as B,
    fifth,
  );
}

function buildThermalPair<A, B>(
  aEndpoint: ThermalEndpoint,
  a: A,
  bEndpoint: ThermalEndpoint,
  b: B,
  maxSeconds: (rate: Heat) => number = () => Infinity,
): Pair<A, B, Heat> {
  if (
    !isInternalEndpoint(aEndpoint) ||
    !isInternalEndpoint(bEndpoint) ||
    aEndpoint[internalScope] !== bEndpoint[internalScope]
  )
    throw new MotionError(
      "thermalPair requires two thermal endpoints from the same world",
    );
  if (typeof maxSeconds !== "function")
    throw new MotionError("thermalPair maxSeconds must be a function");
  const link: HeatPairLink = {
    kind: "heat",
    a: aEndpoint,
    b: bEndpoint,
  };
  // [LAW:one-source-of-truth] Keep internalPairLink enumerable so spreading a
  // pair in tests ({ ...thermalPair(a, b), commit }) retains endpoint identity.
  return {
    [pairBrand]: (rate: Heat) => rate,
    [internalPairLink]: link,
    a,
    b,
    maxSeconds,
    commit(ledger, rate, seconds) {
      ledger.heat(aEndpoint, bEndpoint, rate, seconds);
    },
  } as Pair<A, B, Heat>;
}

// [LAW:single-enforcer] Validate Heat law outputs once at the exchange boundary.
export function validateHeat(rate: unknown): Heat {
  const candidate = rate as Partial<Heat> | null | undefined;
  if (
    typeof candidate?.watts !== "number" ||
    !Number.isFinite(candidate.watts) ||
    typeof candidate?.wattsPerKelvin !== "number" ||
    !Number.isFinite(candidate.wattsPerKelvin) ||
    candidate.wattsPerKelvin < 0
  )
    throw new MotionError(
      "Heat law must return finite watts and nonnegative wattsPerKelvin",
    );
  return {
    watts: candidate.watts,
    wattsPerKelvin: candidate.wattsPerKelvin,
  };
}

export interface ActiveSlotView {
  readonly id: number;
  /** Positive heat capacity in J/K, or Infinity for boundary reservoirs. */
  readonly capacity: number;
  readonly kelvin: number;
}

export interface CustomPairProposal {
  readonly pair: Pair<unknown, unknown, Heat>;
  readonly rawRate: unknown;
}

interface StagedCustomPair {
  readonly pair: Pair<unknown, unknown, Heat>;
  readonly link: HeatPairLink;
  readonly slotA: number;
  readonly slotB: number;
  readonly rate: Heat;
}

export interface CustomStepOutcome {
  readonly edges: ReadonlyArray<readonly [number, number]>;
  readonly nearSteadyState: boolean;
}

export class ExchangeScratch {
  slopeBySlot = new Float64Array(16);
  netWattsBySlot = new Float64Array(16);
  isFiniteSlot = new Uint8Array(16);
  parentSlot = new Int32Array(16);
  compActive = new Uint8Array(16);
  inbox: number[][] = Array.from({ length: 16 }, () => []);
  touchedSlots: number[] = [];
  directSlotA: number[] = [];
  directSlotB: number[] = [];
  directWatts: number[] = [];
  stepSlotA: number[] = [];
  stepSlotB: number[] = [];
  stepJoules: number[] = [];

  ensureCapacity(slotCount: number) {
    if (slotCount <= this.slopeBySlot.length) return;
    let next = this.slopeBySlot.length;
    while (next < slotCount) next *= 2;
    this.slopeBySlot = new Float64Array(next);
    this.netWattsBySlot = new Float64Array(next);
    this.isFiniteSlot = new Uint8Array(next);
    this.parentSlot = new Int32Array(next);
    this.compActive = new Uint8Array(next);
    while (this.inbox.length < next) this.inbox.push([]);
  }
}

// Safety factor < 0.5 guarantees every Gershgorin eigenvalue multiplier
// (1 - dt * mu) >= 0.1 > 0 and strictly convex row-stochastic updates.
const stabilitySafety = 0.45;
const maxSubsteps = 16_384;
const stepFloor = 1e-15;

// [LAW:single-enforcer] [LAW:no-ambient-temporal-coupling] Combine all active
// endpoint slopes and net drainage rates over dense active slots [0..N-1] on
// frozen state before accepting each sub-step, verify every custom Pair.commit
// records its transfer once, and reduce endpoint joules in sorted numerical order.
export function integrateThermalStep(
  scope: InternalScope,
  duration: number,
  slots: readonly ActiveSlotView[],
  slotOfNodeId: ReadonlyMap<number, number>,
  scratch: ExchangeScratch,
  collectDirectEdges: (
    visit: (slotA: number, slotB: number, watts: number, slope: number) => void,
  ) => void,
  collectCustomPairs: (visit: (proposal: CustomPairProposal) => void) => void,
  applyAccepted: (
    touchedSlots: readonly number[],
    energyDeltasBySlot: Float64Array,
    transferSlotA: readonly number[],
    transferSlotB: readonly number[],
    transferJoules: readonly number[],
    elapsed: number,
  ) => void,
): CustomStepOutcome | undefined {
  const count = slots.length;
  scratch.ensureCapacity(count);
  const {
    slopeBySlot,
    netWattsBySlot,
    isFiniteSlot,
    parentSlot,
    compActive,
    inbox,
    touchedSlots,
    directSlotA,
    directSlotB,
    directWatts,
    stepSlotA,
    stepSlotB,
    stepJoules,
  } = scratch;

  for (let s = 0; s < count; s++) {
    isFiniteSlot[s] = Number.isFinite(slots[s]!.capacity) ? 1 : 0;
  }
  const deltaBySlot = new Float64Array(count);

  let remaining = duration;
  let substeps = 0;
  let lastCustomOutcome: CustomStepOutcome | undefined;

  while (remaining > stepFloor) {
    if (++substeps > maxSubsteps)
      throw new MotionError(
        "Coupled exchange rate exceeds explicit step limit",
      );
    slopeBySlot.fill(0, 0, count);
    netWattsBySlot.fill(0, 0, count);
    for (let s = 0; s < count; s++) {
      parentSlot[s] = s;
      compActive[s] = 0;
    }
    directSlotA.length = 0;
    directSlotB.length = 0;
    directWatts.length = 0;
    stepSlotA.length = 0;
    stepSlotB.length = 0;
    stepJoules.length = 0;

    const findRoot = (s: number): number => {
      let cur = s;
      while (parentSlot[cur]! !== cur) {
        parentSlot[cur] = parentSlot[parentSlot[cur]!]!;
        cur = parentSlot[cur]!;
      }
      return cur;
    };
    const recordComponentEdge = (
      slotA: number,
      slotB: number,
      watts: number,
      slope: number,
    ) => {
      if (
        isFiniteSlot[slotA] &&
        isFiniteSlot[slotB] &&
        (watts !== 0 || slope > 0)
      ) {
        const rA = findRoot(slotA);
        const rB = findRoot(slotB);
        if (rA !== rB) parentSlot[rB] = rA;
      }
      if (watts !== 0) {
        if (isFiniteSlot[slotA]) compActive[slotA] = 1;
        if (isFiniteSlot[slotB]) compActive[slotB] = 1;
      }
    };

    const stagedCustom: StagedCustomPair[] = [];
    let maxRate = 0;
    let pairCap = remaining;
    let hasNonZeroWatts = false;

    collectDirectEdges((slotA, slotB, watts, slope) => {
      if (slotA === slotB || (watts === 0 && slope === 0)) return;
      if (watts !== 0) hasNonZeroWatts = true;
      recordComponentEdge(slotA, slotB, watts, slope);
      directSlotA.push(slotA);
      directSlotB.push(slotB);
      directWatts.push(watts);
      slopeBySlot[slotA]! += slope;
      slopeBySlot[slotB]! += slope;
      netWattsBySlot[slotA]! += watts;
      netWattsBySlot[slotB]! -= watts;
    });

    collectCustomPairs(({ pair, rawRate }) => {
      const checked = validateHeat(rawRate);
      const link = requireHeatLink(scope, pair);
      const slotA = slotOfNodeId.get(link.a.id);
      const slotB = slotOfNodeId.get(link.b.id);
      if (slotA === undefined || slotB === undefined)
        throw new MotionError(
          "Thermal pair references an retired or unregistered endpoint",
        );
      const limit = pair.maxSeconds(checked);
      if (!((Number.isFinite(limit) && limit > 0) || limit === Infinity))
        throw new MotionError(
          "Pair.maxSeconds must return a positive duration or Infinity",
        );
      if (limit < pairCap) pairCap = limit;
      stagedCustom.push({ pair, link, slotA, slotB, rate: checked });
      if (slotA === slotB) return;
      if (checked.watts !== 0) hasNonZeroWatts = true;
      recordComponentEdge(slotA, slotB, checked.watts, checked.wattsPerKelvin);
      slopeBySlot[slotA]! += checked.wattsPerKelvin;
      slopeBySlot[slotB]! += checked.wattsPerKelvin;
      netWattsBySlot[slotA]! += checked.watts;
      netWattsBySlot[slotB]! -= checked.watts;
    });

    if (stagedCustom.length > 0) {
      const slotResidual = (s: number) =>
        !isFiniteSlot[s]
          ? 0
          : slopeBySlot[s]! > 0
            ? Math.abs(netWattsBySlot[s]!) / slopeBySlot[s]!
            : Math.abs(netWattsBySlot[s]!) === 0
              ? 0
              : Infinity;
      let nearSteadyState = false;
      const edges: Array<readonly [number, number]> = [];
      for (const item of stagedCustom) {
        edges.push([item.slotA, item.slotB]);
        if (
          Math.max(slotResidual(item.slotA), slotResidual(item.slotB)) <= 1e-2
        )
          nearSteadyState = true;
      }
      lastCustomOutcome = { edges, nearSteadyState };
    } else {
      lastCustomOutcome = undefined;
    }

    if (!hasNonZeroWatts && !stagedCustom.length) break;

    for (let s = 0; s < count; s++) {
      if (compActive[s]) compActive[findRoot(s)] = 1;
    }

    // [LAW:composability] Bound explicit step duration strictly over finite
    // connected components with nonzero heat flux so an already-equilibrated
    // stiff contact island never subdivides an unrelated cooling island's step.
    for (let s = 0; s < count; s++) {
      if (!isFiniteSlot[s]) continue;
      const node = slots[s]!;
      if (!(node.capacity > 0 && node.kelvin > 0))
        throw new MotionError(
          "Thermal endpoint requires positive capacity and kelvin",
        );
      if (!compActive[findRoot(s)]) continue;
      const invCap = 1 / node.capacity;
      const condRate = slopeBySlot[s]! * invCap;
      const drainRate =
        (Math.max(0, -netWattsBySlot[s]!) * invCap) / node.kelvin;
      const localRate = condRate >= drainRate ? condRate : drainRate;
      if (localRate > maxRate) maxRate = localRate;
    }

    const stabilityCap = maxRate > 0 ? stabilitySafety / maxRate : remaining;
    const elapsed = Math.min(remaining, pairCap, stabilityCap);
    if (!(elapsed > 0 && Number.isFinite(elapsed)))
      throw new MotionError("Exchange sub-step collapsed to zero duration");

    touchedSlots.length = 0;
    const pushTerm = (slot: number, joules: number) => {
      if (!isFiniteSlot[slot]) return;
      const list = inbox[slot]!;
      if (list.length === 0) touchedSlots.push(slot);
      list.push(joules);
    };

    for (let i = 0; i < directSlotA.length; i++) {
      const watts = directWatts[i]!;
      const joules = watts * elapsed;
      if (joules === 0) continue;
      const sA = directSlotA[i]!,
        sB = directSlotB[i]!;
      pushTerm(sA, joules);
      pushTerm(sB, -joules);
      stepSlotA.push(sA);
      stepSlotB.push(sB);
      stepJoules.push(joules);
    }

    for (const { pair, link, slotA, slotB, rate } of stagedCustom) {
      let called = false;
      const ledger: Ledger = {
        heat(a, b, committedRate, seconds) {
          if (called)
            throw new MotionError(
              "Pair.commit must record at most one transfer per accepted step",
            );
          const epA = requireScopeEndpoint(scope, a);
          const epB = requireScopeEndpoint(scope, b);
          if (
            epA.id !== link.a.id ||
            epB.id !== link.b.id ||
            !Object.is(committedRate.watts, rate.watts) ||
            !Object.is(committedRate.wattsPerKelvin, rate.wattsPerKelvin) ||
            !Object.is(seconds, elapsed)
          )
            throw new MotionError(
              "Pair.commit arguments diverged from the rate-bounded trial",
            );
          called = true;
          if (slotA === slotB) return;
          const joules = rate.watts * elapsed;
          if (joules === 0) return;
          pushTerm(slotA, joules);
          pushTerm(slotB, -joules);
          stepSlotA.push(slotA);
          stepSlotB.push(slotB);
          stepJoules.push(joules);
        },
      };
      pair.commit(ledger, rate, elapsed);
      // [LAW:no-silent-failure] Refuse a custom Pair.commit that drops its transfer.
      if (!called)
        throw new MotionError(
          "Pair.commit must invoke ledger.heat once on the accepted step",
        );
    }

    for (let i = 0; i < touchedSlots.length; i++) {
      const slot = touchedSlots[i]!;
      const terms = inbox[slot]!;
      if (terms.length > 1) terms.sort((x, y) => x - y);
      let sum = 0;
      for (let j = 0; j < terms.length; j++) sum += terms[j]!;
      terms.length = 0;
      deltaBySlot[slot] = sum;
    }
    applyAccepted(
      touchedSlots,
      deltaBySlot,
      stepSlotA,
      stepSlotB,
      stepJoules,
      elapsed,
    );
    remaining -= elapsed;
  }
  return lastCustomOutcome;
}
