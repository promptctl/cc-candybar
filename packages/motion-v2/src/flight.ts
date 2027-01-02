import {
  computedInput,
  externalInput,
  inputRoute,
  pairedInput,
  relatedInput,
  type Local,
  type Reference,
  type Receiving,
} from "./access.js";
import {
  inUnit,
  type Interval,
  type Quantity,
  type Receiver,
  type Tick,
} from "./description.js";
import {
  isJoint,
  throughViews,
  type Flow,
  type TransferEnd,
} from "./contribution.js";
import {
  captureGrainImpulse,
  checkSpringLoads,
  springAffected,
  springFlow,
  isSpringFlow,
  scopedSpringFlow,
  impelledNames,
  impelledVelocities,
  type GrainImpulse,
  type ImpelledVelocities,
} from "./grain-impulse.js";
import {
  captureInteraction,
  flightMass,
  flightNumber,
  flightChanges,
  type FlightChanges,
  flightPairs,
  flightPhysical,
  localPairs,
  localNeighbors,
  type GrainInteraction,
} from "./grain-interaction.js";
import {
  captureCohesion,
  springInteraction,
  type Cohesion,
  type CohesionOptions,
} from "./cohesion.js";
import { springFrame, type SpringFrame } from "./spring-network.js";
import {
  appliedLoads,
  exchange,
  type Exchange,
  type LoadDraft,
} from "./evolution.js";
import {
  appliedAccelerations,
  combineAccelerations,
  captureGrainAcceleration,
  type AppliedAccelerations,
  type GrainAcceleration,
} from "./grain-acceleration.js";
import type { TimedEdit } from "./edit.js";
import type { Outcome } from "./outcome.js";
import { useReceiver } from "./declaration.js";
import {
  allocateBursts,
  captureBurst,
  type BurstReservation,
  type GrainBurst,
} from "./grain-burst.js";
import type { Velocity } from "./placement.js";
import { total } from "./total.js";
import {
  captureWind,
  windLoad,
  type WindLoad,
  type WindOptions,
  type WindPolicy,
  type WindReceipt,
} from "./wind.js";
import {
  acceleratedTrajectory,
  trajectory,
  type AcceleratedFlightLaw,
  type FlightLaw,
  type Trajectory,
} from "./trajectory.js";
import {
  grainStore,
  initial,
  changes,
  checkEmission,
  grainKilograms,
  grainNumber,
  type Population,
  type GrainEdit,
  type Grains,
  type Emission,
  type GrainId,
} from "./grains.js";
import { PackedGrains, type GrainRows } from "./grain-rows.js";
import { wholeWithLoads } from "./output.js";
import type { createTimedWorld } from "./membership.js";
import {
  captureStockBirth,
  stockReading,
  type GrainStock,
  type StockBirth,
} from "./grain-stock.js";
import {
  editLives,
  emptyLives,
  lifeAt,
  commitLives,
  receiptReader,
  type GrainReceipt,
} from "./grain-life.js";
import type { GrainSource } from "./grain-source.js";
import type { Need } from "./needs.js";
import {
  afterEditNeeds,
  afterOutputs,
  submissionTarget,
} from "./contribution.js";
import {
  captureContact,
  captureDiscImpulse,
  discSites,
  moveDiscs,
  validateDiscs,
  type ContactPolicy,
  type DiscBody,
  type DiscContact,
  type DiscImpulse,
  type Witnesses,
} from "./disc-motion.js";

const flightDeadline = Symbol.for("@promptctl/candymotion/flight-deadline");
const flightContact = Symbol.for("@promptctl/candymotion/flight-contact");
export const flightReceipt = Symbol.for(
  "@promptctl/candymotion/flight-receipt",
);

export interface Launch extends Emission {
  readonly velocity: Velocity;
}
export function captureLaunch(grain: Launch): Launch {
  const { number } = grain;
  const { frame, x, y } = grain.at;
  const { frame: axes, xPerSecond, yPerSecond } = grain.velocity;
  checkEmission(number, frame, x, y);
  if (
    axes !== "world" ||
    !Number.isFinite(xPerSecond) ||
    !Number.isFinite(yPerSecond)
  )
    throw Error("invalid grain velocity");
  return {
    number,
    at: { frame, x, y },
    velocity: { frame: axes, xPerSecond, yPerSecond },
  };
}

export interface Flight<P extends symbol = symbol> extends Grains<P> {
  readonly velocity: (id: GrainId<P>) => Velocity | undefined;
  /** Last accepted wind measurement and force at the start of an interval. */
  readonly wind?: (id: GrainId<P>) => WindLoad | undefined;
  readonly needsFlight: boolean;
  readonly [stockReading]?: GrainStock<P>;
  readonly [flightDeadline]?: number;
  readonly [flightContact]?: ContactState;
  readonly [flightPhysical]?: symbol;
  readonly [flightReceipt]?: (source: GrainSource) => GrainReceipt;
  readonly [flightMass]?: (id: GrainId<P>) => Quantity<"kg"> | undefined;
  readonly [flightNumber]?: (id: GrainId<P>) => number | undefined;
  readonly [flightChanges]?: FlightChanges;
  readonly [springFrame]?: SpringFrame;
  readonly [flightPairs]?: {
    readonly has: (id: symbol) => boolean;
    readonly exchanges: ReadonlyArray<Exchange<symbol, symbol>>;
  };
}
export type GrainMass = Quantity<"kg"> | ((launch: Launch) => Quantity<"kg">);
function boundMass(mass: GrainMass, provider: object): GrainMass {
  return typeof mass === "function"
    ? (launch) => Reflect.apply(mass, provider, [launch])
    : mass;
}
interface FlightModel {
  readonly law: Trajectory;
  readonly mass?: number | ((launch: Launch) => number);
  readonly interaction?: GrainInteraction;
}
interface ContactState {
  readonly owner: symbol;
  readonly coupled?: true;
  readonly released?: true;
  readonly policy?: ContactPolicy;
  readonly base: { readonly x: number; readonly y: number };
  readonly witnesses: Witnesses;
  readonly witnessRadius?: number;
}
interface CohesionState {
  readonly owner: symbol;
  readonly rule?: GrainInteraction;
  // Undefined requests the initial full neighborhood evaluation.
  readonly seeds?: ReadonlySet<GrainId>;
  readonly activity?: ReadonlySet<GrainId>;
  readonly linked?: boolean;
}
interface WindState {
  readonly owner: symbol;
  readonly policy?: WindPolicy;
  readonly loads?: ReadonlyMap<GrainId, WindLoad>;
  readonly pending: boolean;
}
interface WindEvaluation {
  readonly loads: ReadonlyMap<GrainId, WindLoad>;
  readonly accelerated: AppliedAccelerations;
  readonly active: boolean;
}

function windDrafts(
  wind: WindEvaluation | undefined,
  output: number,
): LoadDraft[] {
  if (!wind) return [];
  const drafts: LoadDraft[] = [];
  for (const [grain, load] of wind.loads) {
    if (!load.force.x.value && !load.force.y.value) continue;
    const amount: WindReceipt = Object.freeze({ grain, ...load });
    drafts.push({ output, member: grain, source: "wind", amount });
  }
  return drafts;
}

function evaluateWind<P extends symbol>(
  prior: Fliers<P>,
  when: Tick,
): WindEvaluation | undefined {
  const policy = prior.wind?.policy;
  if (!policy) return;
  const loads = new Map<GrainId, WindLoad>();
  const accelerated = new Map<number, { x: number; y: number }>();
  prior.positions.visit((number, x, y, id) => {
    const at = Object.freeze({ frame: "world" as const, x, y }),
      velocity = prior.frame.velocity(id),
      mass = prior.frame[flightMass]?.(id);
    if (!velocity || !mass) throw RangeError("expected a massive grain");
    const load = windLoad(policy, at, when, velocity, mass);
    if (!load) return;
    loads.set(id, load);
    const ax = load.force.x.value / mass.value,
      ay = load.force.y.value / mass.value;
    if (
      !Number.isFinite(ax) ||
      !Number.isFinite(ay) ||
      (!ax && !!load.force.x.value) ||
      (!ay && !!load.force.y.value)
    )
      throw RangeError("unrepresentable wind acceleration");
    if (ax || ay) accelerated.set(number, { x: ax, y: ay });
  });
  return {
    loads,
    accelerated,
    active:
      !!accelerated.size ||
      (policy.time === "varying" && !!prior.positions.members.size),
  };
}
function velocity(speeds: PackedGrains, n: number, vx: number, vy: number) {
  if (!Number.isFinite(vx) || !Number.isFinite(vy))
    throw Error("invalid grain velocity");
  if (vx || vy) speeds.put(n, vx, vy);
  else if (speeds.get(n)) speeds.remove(n);
}
// A public reading must not keep an installation (and its later index) alive.
function springReading<P extends symbol>(
  rule: WeakRef<GrainInteraction> | undefined,
  full: boolean,
  activity?: ReadonlySet<GrainId>,
  policy?: symbol,
  contact?: ContactPolicy,
): SpringFrame {
  return {
    full,
    activity,
    policy,
    contact,
    neighbors(frame, id) {
      const installed = rule?.deref();
      return installed ? localNeighbors(installed, frame as Flight<P>, id) : [];
    },
  };
}
interface FlightReading<P extends symbol> {
  readonly stock?: GrainStock<P>;
  readonly lives?: ReturnType<typeof emptyLives<P>>;
  readonly pairs?: ReadonlyArray<GrainImpulse | DiscImpulse>;
  readonly pending?: boolean;
  readonly physical?: symbol;
  readonly contact?: ContactState;
  readonly cohesion?: CohesionState;
  readonly delta?: FlightChanges;
  readonly activity?: ReadonlySet<GrainId>;
  readonly wind?: WindState;
}
function flying<P extends symbol>(
  positions: Population<P>,
  speeds: PackedGrains,
  model: FlightModel,
  reading: FlightReading<P> = {},
) {
  const {
    stock,
    lives = emptyLives<P>(),
    pairs = [],
    pending = false,
    physical = Symbol("flight reading"),
    contact,
    cohesion,
    delta,
    activity,
    wind,
  } = reading;
  const { members } = positions;
  // A saved reading owns the measurements, not the field or its installation.
  const windLoads = wind?.loads;
  const constantMass = typeof model.mass === "number" ? model.mass : undefined;
  const hasMass = model.mass !== undefined;
  const observed = pairs.filter((p) => p.x || p.y);
  const participants = observed.length ? new Set<symbol>() : undefined;
  const exchanges =
    participants &&
    observed.map((payment) => {
      participants.add(payment.from);
      participants.add(payment.to);
      if (
        "kind" in payment &&
        (payment.kind === "impact" || payment.kind === "support")
      )
        return exchange(
          payment.from,
          payment.to,
          `disc ${payment.kind}`,
          payment as DiscImpulse,
          captureDiscImpulse,
        );
      return exchange(
        payment.from,
        payment.to,
        "grain interaction",
        payment,
        captureGrainImpulse,
      );
    });
  const frame: Flight<P> = Object.freeze({
    ...positions.frame,
    [stockReading]: stock,
    [flightDeadline]: lives.ticks[0],
    [flightContact]: contact,
    [flightPhysical]: physical,
    [flightChanges]: delta,
    [springFrame]: springReading<P>(
      cohesion?.rule ? new WeakRef(cohesion.rule) : undefined,
      !!model.interaction ||
        !!contact?.policy ||
        model.law.accelerates ||
        (!!cohesion?.rule && (!cohesion.activity || !cohesion.seeds)),
      activity ?? cohesion?.activity,
      cohesion?.rule ? cohesion.owner : undefined,
      contact?.policy,
    ),
    [flightNumber]: (id: GrainId<P>) => {
      const member = members.get(id);
      return member === undefined ? undefined : grainNumber(member);
    },
    [flightReceipt]: receiptReader(lives.ledger),
    [flightMass]: !hasMass
      ? undefined
      : (id: GrainId<P>) => {
          const member = members.get(id);
          if (member === undefined) return undefined;
          const kilograms = constantMass ?? grainKilograms(member);
          return kilograms === undefined
            ? undefined
            : Object.freeze({ unit: "kg" as const, value: kilograms });
        },
    [flightPairs]:
      exchanges && participants
        ? Object.freeze({
            has: participants.has.bind(participants),
            exchanges: Object.freeze(exchanges),
          })
        : undefined,
    needsFlight:
      speeds.size > 0 ||
      (model.law.accelerates && members.size > 0) ||
      pending ||
      !!wind?.pending,
    wind(id: GrainId<P>) {
      return windLoads?.get(id);
    },
    velocity(id: GrainId<P>) {
      const n = members.get(id);
      if (n === undefined) return undefined;
      const v = speeds.get(grainNumber(n));
      return Object.freeze({
        frame: "world" as const,
        xPerSecond: v?.x ?? 0,
        yPerSecond: v?.y ?? 0,
      });
    },
  });
  return {
    positions,
    speeds,
    frame,
    lives,
    pairs,
    pending,
    contact,
    cohesion,
    wind,
  };
}
type Fliers<P extends symbol> = ReturnType<typeof flying<P>>;
function flightNeeds<P extends symbol>(
  flight: Flight<P>,
): ReadonlyArray<Need<never>> {
  if (flight.needsFlight) return [{ kind: "advance", cause: "flight" }];
  const deadline = flight[flightDeadline];
  return deadline === undefined
    ? []
    : [
        {
          kind: "ending",
          tick: { unit: "simulation tick", value: deadline },
          cause: "grain expiry",
        },
      ];
}
type FlightEdit<P extends symbol> =
  | GrainEdit<P, Launch>
  | {
      readonly kind: "wind";
      readonly owner: symbol;
      readonly action: "install" | "change";
      readonly policy: WindPolicy;
    }
  | {
      readonly kind: "wind";
      readonly owner: symbol;
      readonly action: "stop";
    }
  | {
      readonly kind: "cohesion";
      readonly owner: symbol;
      readonly action: "install" | "stop";
      readonly rule?: GrainInteraction;
    }
  | {
      readonly kind: "contact";
      readonly owner: symbol;
      readonly action: "install" | "change" | "stop";
      readonly policy?: ContactPolicy;
    }
  | {
      readonly kind: "limit";
      readonly source: GrainSource;
      readonly limit: number;
    };
function amend<P extends symbol>(
  prior: Fliers<P>,
  change: FlightEdit<P>,
  model: FlightModel,
) {
  switch (change.kind) {
    case "wind": {
      const current = prior.wind;
      if (
        change.action === "install"
          ? !!current?.policy
          : current?.owner !== change.owner || !current.policy
      )
        throw RangeError("inactive or conflicting wind");
      if (model.mass === undefined || !model.law.acceptsAcceleration)
        throw RangeError("wind requires a massive acceleration-aware flight");
      const wind =
        change.action === "stop"
          ? Object.freeze({
              owner: change.owner,
              loads: current?.loads,
              pending: false,
            })
          : Object.freeze({
              owner: change.owner,
              policy: change.policy,
              loads: current?.loads,
              pending: !!prior.positions.members.size,
            });
      return flying(prior.positions, prior.speeds, model, {
        stock: prior.frame[stockReading],
        lives: prior.lives,
        pending: prior.pending,
        physical: prior.frame[flightPhysical],
        contact: prior.contact,
        cohesion: prior.cohesion,
        wind,
      });
    }
    case "cohesion": {
      const current = prior.cohesion;
      if (
        change.action === "install"
          ? !!current?.rule
          : current?.owner !== change.owner || !current.rule
      )
        throw RangeError("inactive or conflicting cohesion");
      if (model.mass === undefined || prior.contact?.coupled)
        throw RangeError("cohesion requires a locally owned massive flight");
      const cohesion = Object.freeze({
        owner: change.owner,
        rule: change.rule,
      });
      return flying(prior.positions, prior.speeds, model, {
        stock: prior.frame[stockReading],
        lives: prior.lives,
        pending:
          (!!model.interaction || !!change.rule || !!current?.rule) &&
          prior.positions.members.size > 1,
        contact: prior.contact,
        cohesion,
        wind: prior.wind,
      });
    }
    case "contact": {
      const current = prior.contact;
      if (
        change.action === "install"
          ? !!current && !current.released
          : current?.owner !== change.owner || !!current.released
      )
        throw RangeError("inactive or conflicting disc contact");
      const base = current?.base ?? model.law.constantAcceleration?.();
      if (!base || model.mass === undefined)
        throw RangeError("disc contact requires a massive ballistic flight");
      const contact = Object.freeze({
        owner: change.owner,
        coupled: current?.coupled,
        released: change.action === "stop" ? (true as const) : undefined,
        base,
        policy: change.policy,
        witnesses:
          !change.policy || current?.witnessRadius === change.policy.radius
            ? (current?.witnesses ?? [])
            : [],
        witnessRadius: change.policy?.radius ?? current?.witnessRadius,
      });
      if (contact?.policy)
        validateDiscs(
          bodiesFor(prior, undefined, undefined, 0, base),
          contact.policy,
          contact.witnesses,
        );
      return flying(prior.positions, prior.speeds, model, {
        stock: prior.frame[stockReading],
        lives: prior.lives,
        pending:
          prior.pending ||
          (!!(model.interaction || prior.cohesion?.rule) &&
            prior.positions.members.size > 1),
        contact,
        cohesion:
          prior.cohesion &&
          Object.freeze({ ...prior.cohesion, seeds: undefined }),
        wind: prior.wind,
      });
    }
    case "limit": {
      const lives = editLives(prior.lives);
      lives.setLimit(change.source, change.limit);
      return { ...prior, lives: lives.finish() };
    }
    case "emit":
      return integrate(prior, model, 0, change.grains);
    case "retire": {
      const next = changes(prior.positions);
      const n = next.retire(change.id);
      const speeds = prior.speeds.copy();
      if (speeds.get(n)) speeds.remove(n);
      const lives = editLives(prior.lives);
      lives.retire(change.id);
      const positions = next.finish();
      let cohesion = prior.cohesion;
      if (cohesion?.rule && cohesion.seeds) {
        const seeds = new Set(cohesion.seeds);
        const activity = new Set(cohesion.activity);
        seeds.delete(change.id);
        activity.delete(change.id);
        for (const id of localNeighbors(
          cohesion.rule,
          prior.frame,
          change.id,
        )) {
          seeds.add(id);
          activity.add(id);
        }
        cohesion = Object.freeze({ ...cohesion, seeds, activity });
      }
      return flying(positions, speeds, model, {
        stock: prior.frame[stockReading],
        lives: lives.finish(),
        pending:
          (!!model.interaction || !!prior.cohesion?.rule) &&
          positions.members.size > 1,
        contact: prior.contact,
        cohesion,
        delta: {
          previous: new WeakRef(prior.frame),
          ids: new Set([change.id]),
        },
        wind: prior.wind
          ? Object.freeze({
              ...prior.wind,
              pending: !!positions.members.size && prior.wind.pending,
            })
          : prior.wind,
      });
    }
    default:
      throw Error("unknown flight edit");
  }
}

const noBirths: readonly Launch[] = [];
interface Effects {
  readonly impelled?: ImpelledVelocities;
  readonly accelerated?: AppliedAccelerations;
}
interface Inputs {
  readonly impulses?: ReadonlyArray<Flow<GrainImpulse>>;
  readonly accelerated?: AppliedAccelerations;
  readonly wind?: WindEvaluation;
  readonly resolved?: ReturnType<typeof moveDiscs> & {
    readonly bodies: readonly DiscBody[];
  };
  readonly keepEvidence?: boolean;
  readonly reservations?: ReadonlyMap<BurstArrival, BurstReservation>;
}

// Reserve against the ledger that will publish the births and expirations.
// A fixed site admits at most one disc; a path keeps each admitted ordinal.
function reserveBurst(
  lives: Pick<ReturnType<typeof editLives<symbol>>, "capacity" | "accept">,
  sites: ReturnType<typeof discSites> | undefined,
  { source, burst }: BurstArrival,
): BurstReservation {
  const { count } = burst;
  const allowed = lives.capacity(source, count);
  if (!sites) {
    lives.accept(source, count, allowed);
    return allowed;
  }
  if (!burst.sites) {
    const { at } = burst;
    const served = Number(allowed > 0 && !sites.blocked(at.x, at.y));
    lives.accept(source, count, served);
    if (served) sites.add(at.x, at.y);
    return served;
  }
  const ordinals: number[] = [];
  for (
    let ordinal = 0;
    ordinal < count && ordinals.length < allowed;
    ordinal++
  ) {
    const location = burst.sites.locate(ordinal, count);
    const { at } = location;
    const blocker = sites.blocker(at.x, at.y);
    if (blocker) {
      // Skip only a range inside this one disc and this one straight span.
      // A path can repeat or jump to another span, so both identities matter.
      if (location.section && location.last - ordinal > 32) {
        let left = ordinal,
          right = location.last;
        while (left < right) {
          const middle = left + Math.ceil((right - left) / 2);
          let next: ReturnType<typeof burst.sites.locate> | undefined;
          try {
            next = burst.sites.locate(middle, count);
          } catch {
            // A speculative sample may be unavailable. Retry it normally if
            // its ordinal is actually needed, so its failure remains visible.
          }
          if (
            next &&
            next.path === location.path &&
            next.section === location.section &&
            sites.covers(blocker, at, next.at)
          )
            left = middle;
          else right = middle - 1;
        }
        ordinal = left;
      }
      continue;
    }
    sites.add(at.x, at.y);
    ordinals.push(ordinal);
  }
  lives.accept(source, count, ordinals.length);
  return ordinals;
}

function bodiesFor<P extends symbol>(
  prior: Fliers<P>,
  accelerated: AppliedAccelerations | undefined,
  impelled: ImpelledVelocities | undefined,
  side: 0 | 1,
  base: { x: number; y: number },
): DiscBody[] {
  const bodies: DiscBody[] = [];
  prior.positions.visit((number, x, y, id) => {
    const mass = prior.frame[flightMass]?.(id);
    if (!mass) throw RangeError("disc contact requires a massive flight");
    const v = impelled?.get(number) ?? prior.speeds.get(number);
    const a = accelerated?.get(number);
    bodies.push({
      id,
      side,
      number,
      mass: mass.value,
      x,
      y,
      vx: v?.x ?? 0,
      vy: v?.y ?? 0,
      ax: total([base.x, ...(a?.terms?.map((term) => term.x) ?? [a?.x ?? 0])]),
      ay: total([base.y, ...(a?.terms?.map((term) => term.y) ?? [a?.y ?? 0])]),
    });
  });
  return bodies;
}

function integrate<P extends symbol>(
  prior: Fliers<P>,
  model: FlightModel,
  seconds: number,
  births: Iterable<Launch>,
  inputs: Inputs = {},
  distribution?: {
    readonly births: readonly StockBirth[];
    readonly interval: Interval;
  },
  arrivals?: {
    readonly bursts?: readonly BurstArrival[];
    readonly interval: Interval;
  },
  lives = editLives(prior.lives),
) {
  const { law, interaction } = model;
  const incoming = inputs.impulses;
  const localRules = [interaction, prior.cohesion?.rule].filter(
    (rule): rule is GrainInteraction => !!rule,
  );
  let interactions: GrainImpulse[] = [];
  let springPayments: GrainImpulse[] = [];
  if (seconds && arrivals && prior.positions.members.size > 1) {
    const step = arrivals.interval.step;
    if (interaction)
      interactions = localPairs(
        prior.frame,
        prior.positions,
        interaction,
        step,
      );
    const spring = prior.cohesion?.rule;
    if (spring) {
      const priorSeeds = prior.cohesion?.seeds;
      const scoped = !!incoming && scopedSpringFlow(incoming);
      // A removed link can expose a previously balanced local force. A full
      // delivery or the disappearance of the last link rechecks this flight.
      const recheck =
        !scoped && (prior.cohesion?.linked || incoming?.some(isSpringFlow));
      const seeds =
        recheck || !priorSeeds ? undefined : new Set(scoped ? [] : priorSeeds);
      if (seeds) {
        for (const id of springAffected(incoming ?? [])) seeds.add(id);
      }
      springPayments = localPairs(
        prior.frame,
        prior.positions,
        spring,
        step,
        seeds,
      );
    }
  }
  const local: Array<Flow<GrainImpulse>> = [];
  for (const amount of interactions) {
    local.push({ direction: "debit", amount }, { direction: "credit", amount });
  }
  for (const amount of springPayments) {
    local.push(springFlow("debit", amount), springFlow("credit", amount));
  }
  const payments = local.length ? [...(incoming ?? []), ...local] : incoming;
  function mass(id: GrainId) {
    const mass = prior.frame[flightMass]?.(id as GrainId<P>);
    if (!mass) throw Error("missing grain mass");
    return mass.value;
  }
  function resolve(id: GrainId) {
    return grainNumber(prior.positions.members.require(id));
  }
  if (seconds && payments && arrivals)
    checkSpringLoads(payments, mass, arrivals.interval.step.value);
  const impelled =
    payments &&
    impelledVelocities(payments, mass, resolve, (name) =>
      prior.speeds.get(name),
    );
  const wind =
    inputs.wind ??
    (seconds && arrivals
      ? evaluateWind(prior, arrivals.interval.start)
      : undefined);
  const accelerated = combineAccelerations(
    inputs.accelerated,
    wind?.accelerated,
  );
  const contact = prior.contact;
  let resolved = inputs.resolved;
  if (!resolved && seconds && contact?.policy) {
    const bodies = bodiesFor(prior, accelerated, impelled, 0, contact.base);
    resolved = {
      bodies,
      ...moveDiscs(bodies, seconds, contact.policy, contact.witnesses),
    };
  }
  const ownIds = resolved && new Set(bodiesForIds(prior));
  const contactPairs =
    resolved?.payments.filter((p) => ownIds?.has(p.from) && ownIds.has(p.to)) ??
    [];
  const pairs = [
    ...(inputs.keepEvidence ? prior.pairs : []),
    ...interactions,
    ...springPayments,
    ...contactPairs,
  ];
  const effects = { impelled, accelerated };
  const next = changes(prior.positions);
  let membershipChanged = false;
  let speeds: PackedGrains | undefined;
  const changedSpeeds = new Set<number>();
  const writable = () => (speeds ??= prior.speeds.copy());
  function setVelocity(name: number, x: number, y: number) {
    changedSpeeds.add(name);
    velocity(writable(), name, x, y);
  }
  if (resolved) {
    for (const body of resolved.bodies) {
      if (!ownIds?.has(body.id)) continue;
      const point = prior.frame.get(body.id as GrainId<P>)!;
      const v = prior.speeds.get(body.number);
      if (body.x !== point.x || body.y !== point.y)
        next.put(body.number, body.x, body.y);
      if (body.vx !== (v?.x ?? 0) || body.vy !== (v?.y ?? 0))
        setVelocity(body.number, body.vx, body.vy);
    }
  } else if (
    seconds &&
    (prior.frame.needsFlight || impelled?.size || accelerated?.size)
  ) {
    visitFlight(
      prior.positions,
      prior.speeds,
      law.accelerates,
      effects,
      (name, x, y, vx, vy) => {
        const updated = impelled?.get(name);
        const ax = accelerated?.get(name);
        const u = updated?.x ?? vx,
          v = updated?.y ?? vy;
        const {
          x: px,
          y: py,
          vx: ux,
          vy: uy,
        } = law.sample(seconds, x, y, u, v, ax);
        if (!Object.is(px, x) || !Object.is(py, y)) next.put(name, px, py);
        if (!Object.is(ux, vx) || !Object.is(uy, vy)) setVelocity(name, ux, uy);
      },
    );
  }
  // [LAW:no-ambient-temporal-coupling] The accepted end owns expiry, including
  // when a stationary flight wakes solely for its earliest deadline.
  if (arrivals) {
    let due = lives.expiring(arrivals.interval.end.value);
    while (due.length) {
      for (const id of due) {
        membershipChanged = true;
        const number = next.retire(id);
        if ((speeds ?? prior.speeds).get(number)) {
          const target = writable();
          if (target.get(number)) target.remove(number);
        }
        lives.retire(id);
      }
      due = lives.expiring(arrivals.interval.end.value);
    }
  }
  // The newborn starts at the boundary, after all existing flights.
  function launch(grain: Launch) {
    const captured = captureLaunch(grain);
    const { number } = captured;
    const kilograms =
      typeof model.mass === "function" ? model.mass(captured) : undefined;
    const id = next.emit(number, captured.at, kilograms);
    membershipChanged = true;
    const { frame, xPerSecond, yPerSecond } = captured.velocity;
    if (frame !== "world") throw Error("expected world velocity");
    setVelocity(number, xPerSecond, yPerSecond);
    return id;
  }
  for (const grain of births) launch(grain);
  let stock = prior.frame[stockReading];
  if (distribution) {
    if (!stock) throw RangeError("expected a stock flight");
    const { recipient } = stock;
    const admitted = new Map<StockBirth, GrainId<P>>();
    for (const birth of distribution.births) {
      if (
        birth.interval !== distribution.interval ||
        birth.recipient !== recipient
      )
        throw RangeError(
          "stock birth belongs to another interval or population",
        );
      admitted.set(birth, launch(birth.grain));
    }
    stock = Object.freeze({ recipient, admitted: admitted.get.bind(admitted) });
  }
  if (arrivals?.bursts) {
    const born = new Map<GrainSource, ReturnType<typeof lifeAt>>();
    const sites =
      !inputs.reservations &&
      contact?.policy &&
      discSites(2 * contact.policy.radius);
    if (sites) next.finish().visit((_, x, y) => sites.add(x, y));
    for (const { grain, source } of allocateBursts(
      next.finish(),
      arrivals.bursts,
      (request) => {
        if (!inputs.reservations)
          return reserveBurst(lives, sites || undefined, request);
        const reserved = inputs.reservations.get(request);
        if (reserved === undefined) throw Error("missing burst reservation");
        return reserved;
      },
    )) {
      let life = born.get(source);
      if (!life) {
        life = lifeAt(
          source,
          arrivals.interval.end.value,
          arrivals.interval.step,
        );
        born.set(source, life);
      }
      const id = launch(grain);
      lives.born(id, life);
    }
  }
  const positions = next.finish(),
    remaining = lives.finish();
  const nextContact =
    contact && resolved
      ? Object.freeze({
          ...contact,
          witnesses: resolved.witnesses,
          witnessRadius: contact.policy?.radius,
        })
      : contact;
  // A one shot input can cancel a continuing interaction for this step.
  // If the result rests, wake once more when the continuing terms can move it.
  const continuing =
    seconds && (local.length || incoming?.some(isJoint))
      ? [
          ...local,
          ...(incoming?.filter(isJoint) ?? []),
          ...contactPairs
            .filter((p) => {
              if (p.kind === "support") return true;
              // A kick into a touching pair may be classified as an impact
              // even when both grains began and ended at rest.
              const resting = (id: GrainId) => {
                const name = resolve(id);
                return (
                  !prior.speeds.get(name) && !(speeds ?? prior.speeds).get(name)
                );
              };
              return resting(p.from) && resting(p.to);
            })
            .flatMap((amount) => [
              { direction: "debit" as const, amount },
              { direction: "credit" as const, amount },
            ]),
        ]
      : undefined;
  const continuingNames = continuing?.length
    ? impelledNames(continuing, mass, resolve)
    : undefined;
  const continuingMotion = !!(
    !membershipChanged &&
    !(speeds ?? prior.speeds).size &&
    !law.accelerates &&
    continuingNames?.size
  );
  // Motion can enter the interaction range on the very step it stops.
  // Evaluate that final accepted instant once even if no pair was in range.
  const stopped = !!(
    seconds &&
    localRules.length &&
    positions.members.size > 1 &&
    !membershipChanged &&
    !law.accelerates &&
    (positions !== prior.positions || speeds) &&
    !(speeds ?? prior.speeds).size
  );
  const pending =
    (!seconds && prior.pending) ||
    (!!localRules.length && positions.members.size > 1 && membershipChanged) ||
    (!membershipChanged && continuingMotion) ||
    stopped;
  let nextWind = prior.wind;
  if (nextWind && (wind || membershipChanged)) {
    const loads = wind?.loads ?? nextWind.loads;
    // A life that stopped at a new position can enter a steady field on the
    // following interval. Newborns first sample after their birth boundary.
    const movedToRest =
      !!seconds &&
      [...next.changed(), ...changedSpeeds].some(
        (number) =>
          positions.members.member(number) !== undefined &&
          !(speeds ?? prior.speeds).get(number),
      );
    nextWind = Object.freeze({
      ...nextWind,
      loads,
      pending:
        !!nextWind.policy &&
        !!positions.members.size &&
        (membershipChanged ||
          movedToRest ||
          !!wind?.active ||
          (!wind && nextWind.pending)),
    });
  }
  let nextCohesion = prior.cohesion;
  if (seconds && nextCohesion && !nextCohesion.rule && nextCohesion.activity)
    nextCohesion = Object.freeze({ ...nextCohesion, activity: undefined });
  if ((seconds || membershipChanged) && nextCohesion?.rule) {
    const seeds =
      !seconds && nextCohesion.seeds
        ? new Set(nextCohesion.seeds)
        : new Set<GrainId>();
    const initial = !seconds && !nextCohesion.seeds;
    for (const number of [...next.changed(), ...changedSpeeds]) {
      const id = positions.members.member(number);
      if (id) seeds.add(id);
      const old = prior.positions.members.member(number);
      if (old) {
        if (old !== id) seeds.delete(old);
        // A changed edge can release a force between former neighbours,
        // even when they remain within the new reach.
        for (const neighbor of localNeighbors(
          nextCohesion.rule,
          prior.frame,
          old,
        ))
          if (positions.members.has(neighbor)) seeds.add(neighbor);
      }
    }
    for (const number of continuingNames ?? []) {
      const id = positions.members.member(number);
      if (id) seeds.add(id);
    }
    const activity = new Set(seeds);
    // Preserve a local resultant balanced by another route. Withdrawing that
    // route can make the local force visible without changing any positions.
    if (seconds && springPayments.length) {
      const localForces = springPayments.flatMap((amount) => [
        { direction: "debit" as const, amount },
        { direction: "credit" as const, amount },
      ]);
      for (const number of impelledNames(localForces, mass, resolve)) {
        const id = prior.positions.members.member(number);
        if (id && positions.members.has(id)) seeds.add(id);
      }
    }
    nextCohesion = Object.freeze({
      ...nextCohesion,
      seeds: initial ? undefined : seeds,
      activity: initial ? undefined : activity,
      linked: seconds ? incoming?.some(isSpringFlow) : nextCohesion.linked,
    });
  }
  // A drive or a one-shot payment can cancel a continuing spring without
  // moving its recipient. Wake that life even when the physical reading is
  // unchanged; the connected spring component will supply its other terms.
  const springActivity = new Set(nextCohesion?.activity);
  for (const number of [
    ...(accelerated?.keys() ?? []),
    ...(continuingNames ?? []),
  ]) {
    const id = positions.members.member(number);
    if (id) springActivity.add(id);
  }
  for (const flow of incoming ?? []) {
    if (isSpringFlow(flow)) continue;
    const id = flow.direction === "credit" ? flow.amount.to : flow.amount.from;
    if (positions.members.has(id)) springActivity.add(id);
  }
  if (
    !speeds &&
    positions === prior.positions &&
    stock === prior.frame[stockReading] &&
    !pairs.length &&
    !resolved &&
    (!seconds || !prior.pairs.length) &&
    pending === prior.pending &&
    nextCohesion?.linked === prior.cohesion?.linked &&
    nextWind === prior.wind &&
    !springActivity.size &&
    !prior.frame[springFrame]?.activity?.size
  )
    return remaining === prior.lives ? prior : { ...prior, lives: remaining };
  const result = flying(positions, speeds ?? prior.speeds, model, {
    stock,
    lives: remaining,
    pairs,
    pending,
    physical:
      positions === prior.positions && !speeds
        ? prior.frame[flightPhysical]
        : undefined,
    contact: nextContact,
    cohesion: nextCohesion,
    delta: {
      previous: new WeakRef(prior.frame),
      ids: new Set(
        [...next.changed(), ...changedSpeeds].flatMap((number) =>
          [
            prior.positions.members.member(number),
            positions.members.member(number),
          ].filter((id): id is GrainId<P> => id !== undefined),
        ),
      ),
    },
    activity: springActivity,
    wind: nextWind,
  });
  if (nextContact?.policy)
    validateDiscs(
      bodiesFor(result, undefined, undefined, 0, nextContact.base),
      nextContact.policy,
      nextContact.witnesses,
    );
  return result;
}

function bodiesForIds<P extends symbol>(prior: Fliers<P>) {
  const ids: GrainId[] = [];
  prior.positions.visit((_, _x, _y, id) => ids.push(id));
  return ids;
}

function visitFlight<P extends symbol>(
  { rows, visit }: Population<P>,
  speeds: PackedGrains,
  accelerates: boolean,
  { impelled, accelerated }: Effects,
  apply: (name: number, x: number, y: number, vx: number, vy: number) => void,
) {
  const pair = { x: 0, y: 0 };
  // Only gravity or another rule that acts at rest needs all positions.
  if (!accelerates) {
    function moving(name: number, vx: number, vy: number) {
      const position = rows.get(name, pair);
      if (!position) throw Error("missing grain position");
      apply(name, position.x, position.y, vx, vy);
    }
    speeds.visit(moving);
    if (impelled)
      for (const name of impelled.keys())
        if (!speeds.get(name, pair)) moving(name, 0, 0);
    if (accelerated)
      for (const name of accelerated.keys())
        if (!impelled?.has(name) && !speeds.get(name, pair)) moving(name, 0, 0);
    return;
  }
  visit((name, x, y) => {
    const v = speeds.get(name, pair);
    apply(name, x, y, v?.x ?? 0, v?.y ?? 0);
  });
}

type FlightInput<P extends symbol> =
  | { readonly kind: "launch"; readonly grain: Launch }
  | ({ readonly kind: "burst" } & BurstArrival)
  | Flow<GrainImpulse>
  | { readonly kind: "stock"; readonly birth: StockBirth }
  | { readonly kind: "accelerate"; readonly field: GrainAcceleration<P> };
interface Arrivals extends Inputs {
  readonly births: readonly Launch[];
  readonly stock?: readonly StockBirth[];
  readonly bursts?: readonly BurstArrival[];
}
interface BurstArrival {
  readonly burst: GrainBurst;
  readonly source: GrainSource;
}
type Flying<W extends symbol, P extends symbol> = readonly [
  Local<Reference<W, Flight<P>, GrainEdit<P, Launch>>>,
  Local<Receiving<W, Launch>>,
];

const flightLaunch = Symbol.for("@promptctl/candymotion/flight-launch");
const flightDrive = Symbol.for("@promptctl/candymotion/flight-drive");
const discLaunch = [
  Symbol.for("@promptctl/candymotion/disc-launch-0"),
  Symbol.for("@promptctl/candymotion/disc-launch-1"),
] as const;
const discDrive = [
  Symbol.for("@promptctl/candymotion/disc-drive-0"),
  Symbol.for("@promptctl/candymotion/disc-drive-1"),
] as const;

function launchSide<W extends symbol>(launches: Receiving<W, Launch>) {
  const route = inputRoute(launches);
  if (route?.kind !== "external") return undefined;
  if (route.purpose === flightLaunch) return "local" as const;
  if (route.purpose === discLaunch[0]) return 0 as const;
  if (route.purpose === discLaunch[1]) return 1 as const;
  return undefined;
}

function driveSide<W extends symbol, P extends symbol>(
  drive: Receiving<W, GrainAcceleration<P>>,
) {
  const route = inputRoute(drive);
  if (route?.kind !== "external") return undefined;
  if (route.purpose === flightDrive) return "local" as const;
  if (route.purpose === discDrive[0]) return 0 as const;
  if (route.purpose === discDrive[1]) return 1 as const;
  return undefined;
}

// [LAW:one-source-of-truth] A burst view addresses the same inbox as the
// numbered launches. No second flight or allocation policy is installed.
export function flightBursts<W extends symbol>(
  launches: Receiving<W, Launch>,
  source: GrainSource,
) {
  const side = launchSide(launches);
  if (side === undefined) return undefined;
  return relatedInput(launches, (burst: GrainBurst) => {
    const input: FlightInput<symbol> = {
      kind: "burst",
      burst: captureBurst(burst),
      source,
    };
    return side === "local" ? input : { side, input };
  });
}
// The extra command is issued only through the bound flight. Its ordinary
// public reference continues to accept the existing grain edits.
export function setFlightLimit<W extends symbol, P extends symbol>(
  world: Pick<ReturnType<typeof createTimedWorld<W>>, "edit">,
  state: Reference<W, Flight<P>, GrainEdit<P, Launch>>,
  launches: Receiving<W, Launch>,
  source: GrainSource,
  limit: number,
) {
  return world.edit((d) => {
    d[useReceiver](state, launches);
    d.set(state as unknown as Reference<W, Flight<P>, FlightEdit<P>>, {
      kind: "limit",
      source,
      limit,
    });
  });
}
export function flight<W extends symbol, const P extends symbol>(
  d: Pick<TimedEdit<W>, "admit" | "receive">,
  scope: P,
  policy: FlightLaw,
  template?: GrainRows,
): Flying<W, P>;
export function flight<W extends symbol, const P extends symbol>(
  d: Pick<TimedEdit<W>, "admit" | "receive">,
  scope: P,
  policy: FlightLaw,
  template: GrainRows | undefined,
  mass: Quantity<"kg">,
): readonly [...Flying<W, P>, Local<TransferEnd<W, GrainImpulse>>];
export function flight<W extends symbol, const P extends symbol>(
  d: Pick<TimedEdit<W>, "admit" | "receive">,
  scope: P,
  policy: FlightLaw,
  template?: GrainRows,
  mass?: Quantity<"kg">,
):
  | Flying<W, P>
  | readonly [...Flying<W, P>, Local<TransferEnd<W, GrainImpulse>>] {
  const [state, owner] = installFlight(
    d,
    scope,
    () => trajectory(policy),
    template,
    mass,
  );
  const birth = birthInput(owner);
  return mass === undefined
    ? ([state, birth] as const)
    : ([state, birth, pairedInput<W, Flow<GrainImpulse>>(owner)] as const);
}

type Driven<W extends symbol, P extends symbol> = readonly [
  ...Flying<W, P>,
  Local<Receiving<W, GrainAcceleration<P>>>,
];

// Only constructors that install mass issue this capability. The first three
// ports of a massless accelerated flight otherwise have the same shape.
declare const massiveFlight: unique symbol;
export interface MassCapability {
  readonly [massiveFlight]: true;
}
type Massive<T extends readonly unknown[]> = T extends readonly [
  infer State,
  ...infer Rest,
]
  ? readonly [
      State extends Local<infer R>
        ? Local<R & MassCapability>
        : State & MassCapability,
      ...Rest,
    ]
  : never;
function withMass<T extends readonly unknown[]>(ports: T): Massive<T> {
  return ports as unknown as Massive<T>;
}

export function acceleratedFlight<W extends symbol, const P extends symbol>(
  d: Pick<TimedEdit<W>, "admit" | "receive">,
  scope: P,
  policy: AcceleratedFlightLaw,
  template?: GrainRows,
): Driven<W, P>;
export function acceleratedFlight<W extends symbol, const P extends symbol>(
  d: Pick<TimedEdit<W>, "admit" | "receive">,
  scope: P,
  policy: AcceleratedFlightLaw,
  template: GrainRows | undefined,
  mass: Quantity<"kg">,
): Massive<readonly [...Driven<W, P>, Local<TransferEnd<W, GrainImpulse>>]>;
export function acceleratedFlight<W extends symbol, const P extends symbol>(
  d: Pick<TimedEdit<W>, "admit" | "receive">,
  scope: P,
  policy: AcceleratedFlightLaw,
  template?: GrainRows,
  mass?: Quantity<"kg">,
):
  | Driven<W, P>
  | Massive<readonly [...Driven<W, P>, Local<TransferEnd<W, GrainImpulse>>]> {
  const [state, owner] = installFlight(
    d,
    scope,
    () => acceleratedTrajectory(policy),
    template,
    mass,
  );
  const birth = birthInput(owner);
  const drive = accelerationInput(owner);
  return mass === undefined
    ? ([state, birth, drive] as const)
    : withMass([
        state,
        birth,
        drive,
        pairedInput<W, Flow<GrainImpulse>>(owner),
      ] as const);
}

/** A flight with one mass source, an acceleration inlet and paired impulses.
 * A local interaction is optional; a cross-only flight needs no dummy rule. */
export function interactingFlight<W extends symbol, const P extends symbol>(
  d: Pick<TimedEdit<W>, "admit" | "receive">,
  scope: P,
  policy: AcceleratedFlightLaw,
  options: {
    readonly mass: GrainMass;
    readonly interaction?: GrainInteraction;
  },
  template?: GrainRows,
): Massive<readonly [...Driven<W, P>, Local<TransferEnd<W, GrainImpulse>>]> {
  const { mass, interaction } = options;
  if (mass === undefined) throw TypeError("expected a grain mass");
  const [state, owner] = installFlight(
    d,
    scope,
    () => acceleratedTrajectory(policy),
    template,
    boundMass(mass, options),
    false,
    interaction,
  );
  return withMass([
    state,
    birthInput(owner),
    accelerationInput(owner),
    pairedInput<W, Flow<GrainImpulse>>(owner),
  ] as const);
}

/** The same flight owns ordinary births, pair impulses and awarded stock. */
export function stockedFlight<W extends symbol, const P extends symbol>(
  d: Pick<TimedEdit<W>, "admit" | "receive">,
  scope: P,
  policy: FlightLaw,
  template: GrainRows | undefined,
  mass: Quantity<"kg">,
) {
  const [state, owner] = installFlight(
    d,
    scope,
    () => trajectory(policy),
    template,
    mass,
    true,
  );
  return [
    state,
    birthInput(owner),
    pairedInput<W, Flow<GrainImpulse>>(owner),
    computedInput(owner, state, (birth: StockBirth) => ({
      kind: "stock" as const,
      birth: captureStockBirth(birth),
    })),
  ] as const;
}

function birthInput<W extends symbol, P extends symbol>(
  owner: Local<Receiving<W, FlightInput<P>>>,
) {
  return externalInput(
    owner,
    (grain: Launch): FlightInput<P> => ({
      kind: "launch",
      grain: captureLaunch(grain),
    }),
    flightLaunch,
  );
}

function accelerationInput<W extends symbol, P extends symbol>(
  owner: Local<Receiving<W, FlightInput<P>>>,
) {
  return externalInput(
    owner,
    (field: GrainAcceleration<P>) => ({
      kind: "accelerate" as const,
      field: captureGrainAcceleration(field),
    }),
    flightDrive,
  );
}

function allocateFlight<W extends symbol, P extends symbol>(
  d: Pick<TimedEdit<W>, "admit">,
  scope: P,
  policy: () => Trajectory,
  template?: GrainRows,
  mass?: GrainMass,
  receivesStock = false,
  interaction?: GrainInteraction,
  initialContact?: {
    readonly owner: symbol;
    readonly policy: ContactPolicy;
    readonly coupled: true;
  },
) {
  let model: FlightModel;
  function kilograms(value: Quantity<"kg">) {
    const kg = inUnit("kg", value);
    if (kg <= 0) throw RangeError("expected positive grain mass");
    return kg;
  }
  const store = grainStore<P, Launch, Fliers<P>, FlightEdit<P>>(
    (prior, command) => amend(prior, command, model),
    (state) => commitLives(state.lives),
  );
  const state = d.admit(() =>
    store.allocate(scope, () => {
      const law = policy();
      model = {
        law,
        mass:
          typeof mass === "function"
            ? (launch) => {
                const captured = captureLaunch(launch);
                Object.freeze(captured.at);
                Object.freeze(captured.velocity);
                return kilograms(mass(Object.freeze(captured)));
              }
            : mass === undefined
              ? undefined
              : kilograms(mass),
        interaction:
          interaction === undefined
            ? undefined
            : captureInteraction(interaction),
      };
      const kg = typeof model.mass === "number" ? model.mass : undefined;
      let stock: GrainStock<P> | undefined;
      if (receivesStock) {
        if (kg === undefined) throw RangeError("expected a stock grain mass");
        stock = Object.freeze({
          recipient: Object.freeze({
            kilograms: kg,
          }),
          admitted: () => undefined,
        });
      }
      let contact: ContactState | undefined;
      if (initialContact) {
        const base = law.constantAcceleration?.();
        if (!base || model.mass === undefined)
          throw RangeError("disc contact requires a massive ballistic flight");
        contact = Object.freeze({
          ...initialContact,
          base,
          witnesses: [],
          witnessRadius: initialContact.policy.radius,
        });
      }
      return flying(initial<P>(template), new PackedGrains(), model, {
        stock,
        contact,
      });
    }),
  );
  return { state, store, model: () => model };
}
type FlightStore<P extends symbol> = ReturnType<
  typeof grainStore<P, Launch, Fliers<P>, FlightEdit<P>>
>;
function validateFlight<P extends symbol>(
  value: FlightInput<P>,
  frame: Flight<P>,
): undefined {
  if (!("kind" in value) || value.kind === "burst") return;
  if (value.kind === "accelerate") {
    if (!frame.get(value.field.id)) throw Error("inactive acceleration target");
  } else {
    const grain = value.kind === "stock" ? value.birth.grain : value.grain;
    if (frame.member(grain.number)) throw Error("occupied grain number");
    const policy = frame[flightContact]?.policy;
    if (policy && occupied(frame, grain.at, 2 * policy.radius))
      throw RangeError("overlapping discs");
  }
}
function occupied<P extends symbol>(
  frame: Flight<P>,
  at: Launch["at"],
  diameter: number,
) {
  let blocked = false;
  frame.visit((_, x, y) => {
    if (Math.hypot(at.x - x, at.y - y) < diameter) blocked = true;
  });
  return blocked;
}
function flightReceiver<P extends symbol>(
  store: FlightStore<P>,
  model: () => FlightModel,
): Receiver<FlightInput<P>, Arrivals, readonly [Flight<P>]> {
  return {
    submissionKey(value) {
      if (!("kind" in value)) return undefined;
      if (value.kind === "burst") return undefined;
      if (value.kind === "stock") return value.birth.grain.number;
      return value.kind === "launch" ? value.grain.number : value.field.id;
    },
    validateSubmission: {
      output: 0,
      check: validateFlight,
    },
    receive(batch) {
      const births: Launch[] = [];
      let bursts: BurstArrival[] | undefined;
      let stock: StockBirth[] | undefined;
      let pulses: Array<Flow<GrainImpulse>> | undefined;
      let forces: Array<GrainAcceleration<P>> | undefined;
      for (const input of batch) {
        if (!("kind" in input)) (pulses ??= []).push(input);
        else if (input.kind === "launch") births.push(input.grain);
        else if (input.kind === "burst") (bursts ??= []).push(input);
        else if (input.kind === "stock") (stock ??= []).push(input.birth);
        else (forces ??= []).push(input.field);
      }
      if (!pulses && !forces) return { births, stock, bursts };
      if (pulses && model().mass === undefined)
        throw Error("missing grain mass");
      return {
        births,
        stock,
        bursts,
        accelerated:
          forces &&
          appliedAccelerations(forces, (id) =>
            grainNumber(store.current.positions.members.require(id)),
          ),
        impulses: pulses,
      };
    },
  };
}
function installFlight<W extends symbol, P extends symbol>(
  d: Pick<TimedEdit<W>, "admit" | "receive">,
  scope: P,
  policy: () => Trajectory,
  template?: GrainRows,
  mass?: GrainMass,
  receivesStock = false,
  interaction?: GrainInteraction,
) {
  const {
    state,
    store,
    model: getModel,
  } = allocateFlight(
    d,
    scope,
    policy,
    template,
    mass,
    receivesStock,
    interaction,
  );
  const incoming = flightReceiver(store, getModel);
  const receiver = Object.assign(throughViews(incoming), {
    [afterEditNeeds]: (frame: Flight<P>) => flightNeeds(frame),
  });
  const output = wholeWithLoads(state, () => true, {
    has: (frame, id) =>
      !!frame.get(id as GrainId<P>) || !!frame[flightPairs]?.has(id),
    exchanges: (frame) => frame[flightPairs]?.exchanges ?? [],
  });
  const owner = d.receive([output], receiver, {
    initial: undefined,
    // The empty flight has no motion to integrate. Its inbox wakes it on
    // the first arrival, including a burst at an interval end.
    initialNeeds: [],
    supports: (step) => step.value / 1000 > 0,
    evolve(prior, additions, interval) {
      const wind = evaluateWind(store.current, interval.start);
      const next = integrate(
        store.current,
        getModel(),
        interval.step.value / 1000,
        additions?.births ?? noBirths,
        { ...additions, wind },
        additions?.stock && { births: additions.stock, interval },
        { bursts: additions?.bursts, interval },
      );
      return {
        next: prior,
        output: [store.stage(next)],
        needs: flightNeeds(next.frame),
        [appliedLoads]: windDrafts(wind, 0),
      };
    },
  });
  return [state, owner] as const;
}

type FlightWorld<W extends symbol> = Pick<
  ReturnType<typeof createTimedWorld<W>>,
  "edit"
>;
type ContactFlight<W extends symbol, P extends symbol> = readonly [
  Reference<W, Flight<P>, GrainEdit<P, Launch>>,
  Receiving<W, Launch>,
  ...unknown[],
];

type PairedFlightPort<W extends symbol> =
  | TransferEnd<W, GrainImpulse>
  | Local<TransferEnd<W, GrainImpulse>>;
// Massive flights issue a paired port, either immediately after launches or
// after the acceleration input. Local cohesion only uses the first two ports.
type CohesionFlight<W extends symbol, P extends symbol> =
  | readonly [
      Reference<W, Flight<P>, GrainEdit<P, Launch>>,
      Receiving<W, Launch>,
      PairedFlightPort<W>,
      ...unknown[],
    ]
  | readonly [
      Reference<W, Flight<P>, GrainEdit<P, Launch>>,
      Receiving<W, Launch>,
      (
        | Receiving<W, GrainAcceleration<P>>
        | Local<Receiving<W, GrainAcceleration<P>>>
      ),
      PairedFlightPort<W>,
      ...unknown[],
    ];

/** A supplied spring rule for a link, or a removable local installation. */
export function cohesion(options?: CohesionOptions): Cohesion;
export function cohesion<W extends symbol, P extends symbol>(
  world: FlightWorld<W>,
  flight: CohesionFlight<W, P>,
  options?: CohesionOptions,
): ReturnType<typeof installCohesion<W, P>>;
export function cohesion<W extends symbol, P extends symbol>(
  worldOrOptions?: FlightWorld<W> | CohesionOptions,
  flight?: CohesionFlight<W, P>,
  options: CohesionOptions = {},
) {
  return arguments.length > 1
    ? installCohesion(worldOrOptions as FlightWorld<W>, flight, options)
    : captureCohesion(
        (worldOrOptions === undefined ? {} : worldOrOptions) as CohesionOptions,
      );
}

/** Bind a prescribed wind to a massive, acceleration-aware flight. */
export function wind<W extends symbol, P extends symbol>(
  world: FlightWorld<W>,
  flight: Massive<
    readonly [
      Reference<W, Flight<P>, GrainEdit<P, Launch>>,
      Receiving<W, Launch>,
      Receiving<W, GrainAcceleration<P>>,
      ...unknown[],
    ]
  >,
  options: WindOptions,
) {
  const owner = Symbol("wind");
  const [state, launches, drive] = flight;
  function change(action: "install" | "change" | "stop", next?: WindOptions) {
    return world.edit((d) => {
      if (action !== "stop") {
        const side = launchSide(launches);
        if (side === undefined || driveSide(drive) !== side)
          throw RangeError(
            "expected the matching flight launch and drive ports",
          );
        d[useReceiver](state, launches);
        d[useReceiver](state, drive);
      }
      const command: FlightEdit<P> =
        action === "stop"
          ? { kind: "wind", owner, action }
          : { kind: "wind", owner, action, policy: captureWind(next!) };
      d.set(
        state as unknown as Reference<W, Flight<P>, FlightEdit<P>>,
        command,
      );
    });
  }
  const installed = change("install", options);
  if (!installed.accepted) return installed;
  return {
    ...installed,
    result: {
      set: (next: WindOptions | undefined) =>
        change(next === undefined ? "stop" : "change", next),
    },
  };
}

function installCohesion<W extends symbol, P extends symbol>(
  world: FlightWorld<W>,
  flight: CohesionFlight<W, P> | undefined,
  options: CohesionOptions,
) {
  const owner = Symbol("cohesion");
  const endpoints: {
    pair?: readonly [CohesionFlight<W, P>[0], CohesionFlight<W, P>[1]];
  } = {};
  const installed = world.edit((d) => {
    if (!flight) throw RangeError("expected a local massive flight");
    const [state, launches] = flight;
    endpoints.pair = [state, launches];
    if (launchSide(launches) !== "local")
      throw RangeError("expected a local flight launch port");
    d[useReceiver](state, launches);
    d.set(state as unknown as Reference<W, Flight<P>, FlightEdit<P>>, {
      kind: "cohesion",
      owner,
      action: "install",
      rule: springInteraction(captureCohesion(options)),
    });
  });
  if (!installed.accepted) return installed;
  const [state, launches] = endpoints.pair!;
  return {
    ...installed,
    result: { stop: stopCohesion(world, state, launches, owner) },
  };
}

function stopCohesion<W extends symbol, P extends symbol>(
  world: FlightWorld<W>,
  state: CohesionFlight<W, P>[0],
  launches: CohesionFlight<W, P>[1],
  owner: symbol,
) {
  return () =>
    world.edit((d) => {
      d[useReceiver](state, launches);
      d.set(state as unknown as Reference<W, Flight<P>, FlightEdit<P>>, {
        kind: "cohesion",
        owner,
        action: "stop",
      });
    });
}

/** Activate hard disc contact on a massive ballistic flight. */
export function discs<W extends symbol, P extends symbol>(
  world: FlightWorld<W>,
  flight: ContactFlight<W, P>,
  options: DiscContact,
) {
  const owner = Symbol("disc contact");
  const [state, launches] = flight;
  function useLaunches(d: Pick<TimedEdit<W>, typeof useReceiver>) {
    if (launchSide(launches) === undefined)
      throw RangeError("expected a flight launch port");
    d[useReceiver](state, launches);
  }
  function change(action: "install" | "stop", policy?: ContactPolicy) {
    return world.edit((d) => {
      useLaunches(d);
      d.set(state as unknown as Reference<W, Flight<P>, FlightEdit<P>>, {
        kind: "contact",
        owner,
        action,
        policy,
      });
    });
  }
  const installed = world.edit((d) => {
    useLaunches(d);
    d.set(state as unknown as Reference<W, Flight<P>, FlightEdit<P>>, {
      kind: "contact",
      owner,
      action: "install",
      policy: captureContact(options),
    });
  });
  if (!installed.accepted) return installed;
  return { ...installed, result: { stop: () => change("stop") } };
}

export interface DiscFlight<P extends symbol> {
  readonly scope: P;
  readonly law: AcceleratedFlightLaw;
  readonly mass: GrainMass;
  readonly rows?: GrainRows;
}
type DiscPorts<W extends symbol, P extends symbol> = Massive<
  readonly [
    Local<Reference<W, Flight<P>, GrainEdit<P, Launch>>>,
    Local<Receiving<W, Launch>>,
    Local<Receiving<W, GrainAcceleration<P>>>,
  ]
>;
type PairedInput<P extends symbol, Q extends symbol> =
  | { readonly side: 0; readonly input: FlightInput<P> }
  | { readonly side: 1; readonly input: FlightInput<Q> };

function frameBodies<P extends symbol>(
  frame: Flight<P>,
  side: 0 | 1,
): DiscBody[] {
  const base = frame[flightContact]?.base;
  if (!base) throw RangeError("missing disc contact");
  const bodies: DiscBody[] = [];
  frame.visit((id, x, y) => {
    const mass = frame[flightMass]?.(id),
      v = frame.velocity(id);
    if (!mass || !v) throw RangeError("disc contact requires a massive flight");
    bodies.push({
      id,
      side,
      number: bodies.length,
      mass: mass.value,
      x,
      y,
      vx: v.xPerSecond,
      vy: v.yPerSecond,
      ax: base.x,
      ay: base.y,
    });
  });
  return bodies;
}
function pairedNeeds<P extends symbol, Q extends symbol>(
  a: Flight<P>,
  b: Flight<Q>,
) {
  const x = a[flightContact],
    y = b[flightContact];
  if (!x || !y || x.owner !== y.owner || x.policy !== y.policy)
    throw RangeError("inconsistent disc contact");
  if (x.policy)
    validateDiscs(
      [...frameBodies(a, 0), ...frameBodies(b, 1)],
      x.policy,
      x.witnesses,
    );
  return [...flightNeeds(a), ...flightNeeds(b)];
}

/** Two independent populations with one atomic contact calculation. */
function installDiscFlights<
  W extends symbol,
  const P extends symbol,
  const Q extends symbol,
>(
  d: Pick<TimedEdit<W>, "admit" | "receive">,
  first: DiscFlight<P>,
  second: DiscFlight<Q>,
  options: DiscContact,
) {
  const aSpec = {
    scope: first.scope,
    law: first.law,
    mass: boundMass(first.mass, first),
    rows: first.rows,
  };
  const bSpec = {
    scope: second.scope,
    law: second.law,
    mass: boundMass(second.mass, second),
    rows: second.rows,
  };
  if (aSpec.scope === (bSpec.scope as symbol))
    throw RangeError("disc flights require distinct scopes");
  const owner = Symbol("coupled disc contact");
  const policy = captureContact(options);
  const initialContact = { owner, policy, coupled: true as const };
  const a = allocateFlight(
    d,
    aSpec.scope,
    () => acceleratedTrajectory(aSpec.law),
    aSpec.rows,
    aSpec.mass,
    false,
    undefined,
    initialContact,
  );
  const b = allocateFlight(
    d,
    bSpec.scope,
    () => acceleratedTrajectory(bSpec.law),
    bSpec.rows,
    bSpec.mass,
    false,
    undefined,
    initialContact,
  );
  const ra = flightReceiver(a.store, a.model),
    rb = flightReceiver(b.store, b.model);
  function checkAll(value: PairedInput<P, Q>, frames: readonly unknown[]) {
    const own = frames[value.side] as Flight<P> | Flight<Q>;
    const peer = frames[1 - value.side] as Flight<P> | Flight<Q>;
    if (value.side === 0) validateFlight(value.input, own as Flight<P>);
    else validateFlight(value.input, own as Flight<Q>);
    const input = value.input;
    const policy = own[flightContact]?.policy;
    if (
      policy &&
      "kind" in input &&
      (input.kind === "launch" || input.kind === "stock")
    ) {
      const at =
        input.kind === "launch" ? input.grain.at : input.birth.grain.at;
      const blocked =
        value.side === 0
          ? occupied(peer as Flight<Q>, at, 2 * policy.radius)
          : occupied(peer as Flight<P>, at, 2 * policy.radius);
      if (blocked) throw RangeError("overlapping discs");
    }
  }
  const receiver = Object.assign(
    throughViews({
      submissionKey(value: PairedInput<P, Q>) {
        const input = value.input;
        if (!("kind" in input) || input.kind === "burst") return undefined;
        if (input.kind === "accelerate") return input.field.id;
        return `${value.side}:${input.kind === "stock" ? input.birth.grain.number : input.grain.number}`;
      },
      receive(
        batch: readonly [PairedInput<P, Q>, ...Array<PairedInput<P, Q>>],
      ) {
        const left: Array<FlightInput<P>> = [],
          right: Array<FlightInput<Q>> = [];
        const bursts: Array<{ side: 0 | 1; request: BurstArrival }> = [];
        for (const item of batch) {
          if (item.side === 0) left.push(item.input);
          else right.push(item.input);
          if ("kind" in item.input && item.input.kind === "burst")
            bursts.push({ side: item.side, request: item.input });
        }
        return {
          a: left.length
            ? ra.receive(left as [FlightInput<P>, ...Array<FlightInput<P>>])
            : undefined,
          b: right.length
            ? rb.receive(right as [FlightInput<Q>, ...Array<FlightInput<Q>>])
            : undefined,
          bursts,
        };
      },
    }),
    {
      [submissionTarget]: {
        depends({ side, input }: PairedInput<P, Q>) {
          return "kind" in input &&
            (input.kind === "launch" || input.kind === "stock")
            ? [0, 1]
            : [side];
        },
        checkAll,
      },
      [afterOutputs]: (values: readonly unknown[]) =>
        pairedNeeds(values[0] as Flight<P>, values[1] as Flight<Q>),
    },
  );
  const output = <R extends symbol>(frame: Flight<R>, id: symbol) =>
    !!frame.get(id as GrainId<R>) || !!frame[flightPairs]?.has(id);
  const port = d.receive(
    [
      wholeWithLoads(a.state, () => true, {
        has: output,
        exchanges: (f) => f[flightPairs]?.exchanges ?? [],
      }),
      wholeWithLoads(b.state, () => true, {
        has: output,
        exchanges: (f) => f[flightPairs]?.exchanges ?? [],
      }),
    ],
    receiver,
    {
      initial: undefined,
      initialNeeds: [],
      supports: (step) => step.value / 1000 > 0,
      evolve(prior, additions, interval) {
        const ac = a.store.current,
          bc = b.store.current;
        const contact = ac.contact;
        if (
          !contact ||
          !bc.contact ||
          contact.owner !== bc.contact.owner ||
          contact.policy !== bc.contact.policy
        )
          throw RangeError("inconsistent disc contact");
        const seconds = interval.step.value / 1000;
        const aw = evaluateWind(ac, interval.start),
          bw = evaluateWind(bc, interval.start);
        let resolved: Inputs["resolved"];
        let cross: DiscImpulse[] = [];
        const sideOf = new Map<GrainId, 0 | 1>();
        if (contact.policy) {
          const bodies = [
            ...bodiesFor(
              ac,
              combineAccelerations(additions?.a?.accelerated, aw?.accelerated),
              undefined,
              0,
              contact.base,
            ),
            ...bodiesFor(
              bc,
              combineAccelerations(additions?.b?.accelerated, bw?.accelerated),
              undefined,
              1,
              bc.contact.base,
            ),
          ];
          resolved = {
            bodies,
            ...moveDiscs(bodies, seconds, contact.policy, contact.witnesses),
          };
          for (const body of bodies) sideOf.set(body.id, body.side);
          cross = resolved.payments.filter(
            (p) => sideOf.get(p.from) !== sideOf.get(p.to),
          );
        }
        const ledgers = [editLives(ac.lives), editLives(bc.lives)] as const;
        let an = integrate(
          ac,
          a.model(),
          seconds,
          additions?.a?.births ?? noBirths,
          { ...additions?.a, resolved, wind: aw },
          undefined,
          { interval },
          ledgers[0],
        );
        let bn = integrate(
          bc,
          b.model(),
          seconds,
          additions?.b?.births ?? noBirths,
          { ...additions?.b, resolved, wind: bw },
          undefined,
          { interval },
          ledgers[1],
        );
        pairedNeeds(an.frame, bn.frame);
        const p = contact.policy;
        // Reserve sites in inbox order after both stores have expired and
        // admitted numbered births. Share occupancy across both populations.
        const reservations = new Map<BurstArrival, BurstReservation>();
        const sites =
          p && additions?.bursts.length ? discSites(2 * p.radius) : undefined;
        if (sites) {
          an.frame.visit((_, x, y) => sites.add(x, y));
          bn.frame.visit((_, x, y) => sites.add(x, y));
        }
        for (const { side, request } of additions?.bursts ?? []) {
          reservations.set(
            request,
            reserveBurst(ledgers[side], sites || undefined, request),
          );
        }
        if (additions?.a?.bursts)
          an = integrate(
            an,
            a.model(),
            0,
            noBirths,
            { keepEvidence: true, reservations },
            undefined,
            { bursts: additions.a.bursts, interval },
            ledgers[0],
          );
        if (additions?.b?.bursts)
          bn = integrate(
            bn,
            b.model(),
            0,
            noBirths,
            { keepEvidence: true, reservations },
            undefined,
            { bursts: additions.b.bursts, interval },
            ledgers[1],
          );
        const needs = pairedNeeds(an.frame, bn.frame);
        const exchanges = cross.map((payment) =>
          sideOf.get(payment.from) === 0
            ? exchange(
                0,
                1,
                `disc ${payment.kind}`,
                payment,
                captureDiscImpulse,
              )
            : exchange(
                1,
                0,
                `disc ${payment.kind}`,
                payment,
                captureDiscImpulse,
              ),
        );
        return {
          next: prior,
          output: [a.store.stage(an), b.store.stage(bn)] as const,
          needs,
          exchanges,
          [appliedLoads]: [...windDrafts(aw, 0), ...windDrafts(bw, 1)],
        };
      },
    },
  );
  function ports<R extends symbol>(
    side: 0 | 1,
    state: Local<Reference<W, Flight<R>, GrainEdit<R, Launch>>>,
  ): DiscPorts<W, R> {
    const launch = externalInput(
      port,
      (grain: Launch) =>
        ({
          side,
          input: { kind: "launch" as const, grain: captureLaunch(grain) },
        }) as PairedInput<P, Q>,
      discLaunch[side],
      state,
    );
    const drive = externalInput(
      port,
      (field: GrainAcceleration<R>) =>
        ({
          side,
          input: {
            kind: "accelerate" as const,
            field: captureGrainAcceleration(field),
          },
        }) as unknown as PairedInput<P, Q>,
      discDrive[side],
      state,
    );
    return withMass([state, launch, drive] as const);
  }
  const left = ports(0, a.state),
    right = ports(1, b.state);
  return [...left, ...right] as const;
}

type DiscWorld<W extends symbol> = FlightWorld<W> &
  Pick<ReturnType<typeof createTimedWorld<W>>, "read">;
type IssuedDiscFlight<W extends symbol, P extends symbol> = Massive<
  readonly [
    Reference<W, Flight<P>, GrainEdit<P, Launch>>,
    Receiving<W, Launch>,
    Receiving<W, GrainAcceleration<P>>,
  ]
>;
export interface DiscPair<
  W extends symbol,
  P extends symbol,
  Q extends symbol,
> {
  readonly first: IssuedDiscFlight<W, P>;
  readonly second: IssuedDiscFlight<W, Q>;
  readonly set: (options: DiscContact | undefined) => Outcome<undefined>;
}
export function discFlights<
  W extends symbol,
  const P extends symbol,
  const Q extends symbol,
>(
  world: DiscWorld<W>,
  first: DiscFlight<P>,
  second: DiscFlight<Q>,
  options: DiscContact,
): Outcome<DiscPair<W, P, Q>>;
export function discFlights<
  W extends symbol,
  const P extends symbol,
  const Q extends symbol,
>(
  draft: Pick<TimedEdit<W>, "admit" | "receive">,
  first: DiscFlight<P>,
  second: DiscFlight<Q>,
  options: DiscContact,
): ReturnType<typeof installDiscFlights<W, P, Q>>;
export function discFlights<
  W extends symbol,
  P extends symbol,
  Q extends symbol,
>(
  target: DiscWorld<W> | Pick<TimedEdit<W>, "admit" | "receive">,
  first: DiscFlight<P>,
  second: DiscFlight<Q>,
  options: DiscContact,
) {
  if (!("edit" in target))
    return installDiscFlights(target, first, second, options);
  const installed = target.edit((draft) =>
    installDiscFlights(draft, first, second, options),
  );
  if (!installed.accepted) return installed;
  const [as, al, ad, bs, bl, bd] = installed.result;
  const a = withMass([as, al, ad] as const),
    b = withMass([bs, bl, bd] as const);
  return {
    ...installed,
    result: {
      first: a,
      second: b,
      set: (policy: DiscContact | undefined) =>
        setDiscContact(target, a, b, policy),
    },
  };
}

/** Replace or disable the shared policy without withdrawing either flight. */
export function setDiscContact<
  W extends symbol,
  P extends symbol,
  Q extends symbol,
>(
  world: FlightWorld<W> & Pick<ReturnType<typeof createTimedWorld<W>>, "read">,
  left: ContactFlight<W, P>,
  right: ContactFlight<W, Q>,
  options: DiscContact | undefined,
) {
  const reading = world.read(left[0]);
  if (!reading.accepted) return reading;
  const current = reading.result[flightContact];
  return world.edit((draft) => {
    if (launchSide(left[1]) === undefined || launchSide(right[1]) === undefined)
      throw RangeError("expected flight launch ports");
    draft[useReceiver](left[0], left[1]);
    draft[useReceiver](right[0], right[1]);
    if (!current?.coupled) throw RangeError("expected coupled disc contact");
    const policy = options === undefined ? undefined : captureContact(options);
    const command = {
      kind: "contact" as const,
      owner: current.owner,
      action: "change" as const,
      policy,
    };
    draft.set(
      left[0] as unknown as Reference<W, Flight<P>, FlightEdit<P>>,
      command,
    );
    draft.set(
      right[0] as unknown as Reference<W, Flight<Q>, FlightEdit<Q>>,
      command,
    );
  });
}
