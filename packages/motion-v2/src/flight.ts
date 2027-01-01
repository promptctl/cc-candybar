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
} from "./description.js";
import { throughViews, type Flow, type TransferEnd } from "./contribution.js";
import {
  impelledVelocities,
  type GrainImpulse,
  type ImpelledVelocities,
} from "./grain-impulse.js";
import {
  appliedAccelerations,
  captureGrainAcceleration,
  type AppliedAccelerations,
  type GrainAcceleration,
} from "./grain-acceleration.js";
import type { TimedEdit } from "./edit.js";
import { useReceiver } from "./declaration.js";
import {
  allocateBursts,
  captureBurst,
  type GrainBurst,
} from "./grain-burst.js";
import type { Velocity } from "./placement.js";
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
  type Population,
  type GrainEdit,
  type Grains,
  type Emission,
  type GrainId,
} from "./grains.js";
import { PackedGrains, type GrainRows } from "./grain-rows.js";
import { whole } from "./output.js";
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
import { afterEditNeeds } from "./contribution.js";

const flightDeadline = Symbol.for("@promptctl/candymotion/flight-deadline");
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
  readonly needsFlight: boolean;
  readonly [stockReading]?: GrainStock<P>;
  readonly [flightDeadline]?: number;
  readonly [flightReceipt]?: (source: GrainSource) => GrainReceipt;
}
function velocity(speeds: PackedGrains, n: number, vx: number, vy: number) {
  if (!Number.isFinite(vx) || !Number.isFinite(vy))
    throw Error("invalid grain velocity");
  if (vx || vy) speeds.put(n, vx, vy);
  else if (speeds.get(n)) speeds.remove(n);
}
function flying<P extends symbol>(
  positions: Population<P>,
  speeds: PackedGrains,
  accelerates: boolean,
  stock?: GrainStock<P>,
  lives = emptyLives<P>(),
) {
  const { members } = positions;
  const frame: Flight<P> = Object.freeze({
    ...positions.frame,
    [stockReading]: stock,
    [flightDeadline]: lives.ticks[0],
    [flightReceipt]: receiptReader(lives.ledger),
    needsFlight: speeds.size > 0 || (accelerates && members.size > 0),
    velocity(id: GrainId<P>) {
      const n = members.get(id);
      if (n === undefined) return undefined;
      const v = speeds.get(n);
      return Object.freeze({
        frame: "world" as const,
        xPerSecond: v?.x ?? 0,
        yPerSecond: v?.y ?? 0,
      });
    },
  });
  return { positions, speeds, frame, lives };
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
      readonly kind: "limit";
      readonly source: GrainSource;
      readonly limit: number;
    };
function amend<P extends symbol>(
  prior: Fliers<P>,
  change: FlightEdit<P>,
  law: Trajectory,
) {
  switch (change.kind) {
    case "limit": {
      const lives = editLives(prior.lives);
      lives.setLimit(change.source, change.limit);
      return { ...prior, lives: lives.finish() };
    }
    case "emit":
      return integrate(prior, law, 0, change.grains);
    case "retire": {
      const next = changes(prior.positions);
      const n = next.retire(change.id);
      const speeds = prior.speeds.copy();
      if (speeds.get(n)) speeds.remove(n);
      const lives = editLives(prior.lives);
      lives.retire(change.id);
      return flying(
        next.finish(),
        speeds,
        law.accelerates,
        prior.frame[stockReading],
        lives.finish(),
      );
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

function integrate<P extends symbol>(
  prior: Fliers<P>,
  law: Trajectory,
  seconds: number,
  births: Iterable<Launch>,
  effects: Effects = {},
  distribution?: {
    readonly births: readonly StockBirth[];
    readonly interval: Interval;
  },
  arrivals?: {
    readonly bursts?: readonly BurstArrival[];
    readonly interval: Interval;
  },
) {
  const { impelled, accelerated } = effects;
  const next = changes(prior.positions);
  const lives = editLives(prior.lives);
  let speeds: PackedGrains | undefined;
  const writable = () => (speeds ??= prior.speeds.copy());
  if (
    seconds &&
    (prior.frame.needsFlight || impelled?.size || accelerated?.size)
  ) {
    const target = writable();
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
        next.put(name, px, py);
        velocity(target, name, ux, uy);
      },
    );
  }
  // [LAW:no-ambient-temporal-coupling] The accepted end owns expiry, including
  // when a stationary flight wakes solely for its earliest deadline.
  if (arrivals) {
    let due = lives.expiring(arrivals.interval.end.value);
    while (due.length) {
      for (const id of due) {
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
    const { number } = grain;
    const id = next.emit(number, grain.at);
    const { frame, xPerSecond, yPerSecond } = grain.velocity;
    if (frame !== "world") throw Error("expected world velocity");
    velocity(writable(), number, xPerSecond, yPerSecond);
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
    for (const { grain, source } of allocateBursts(
      next.finish(),
      arrivals.bursts,
      (source, count) => lives.accept(source, count),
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
  if (
    !speeds &&
    positions === prior.positions &&
    stock === prior.frame[stockReading]
  )
    return remaining === prior.lives ? prior : { ...prior, lives: remaining };
  return flying(
    positions,
    speeds ?? prior.speeds,
    law.accelerates,
    stock,
    remaining,
  );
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
interface Arrivals extends Effects {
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

// [LAW:one-source-of-truth] A burst view addresses the same inbox as the
// numbered launches. No second flight or allocation policy is installed.
export function flightBursts<W extends symbol>(
  launches: Receiving<W, Launch>,
  source: GrainSource,
) {
  const route = inputRoute(launches);
  if (route?.kind !== "external" || route.purpose !== flightLaunch)
    return undefined;
  return relatedInput(
    launches,
    (burst: GrainBurst): FlightInput<symbol> => ({
      kind: "burst",
      burst: captureBurst(burst),
      source,
    }),
  );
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
): readonly [...Driven<W, P>, Local<TransferEnd<W, GrainImpulse>>];
export function acceleratedFlight<W extends symbol, const P extends symbol>(
  d: Pick<TimedEdit<W>, "admit" | "receive">,
  scope: P,
  policy: AcceleratedFlightLaw,
  template?: GrainRows,
  mass?: Quantity<"kg">,
):
  | Driven<W, P>
  | readonly [...Driven<W, P>, Local<TransferEnd<W, GrainImpulse>>] {
  const [state, owner] = installFlight(
    d,
    scope,
    () => acceleratedTrajectory(policy),
    template,
    mass,
  );
  const birth = birthInput(owner);
  const drive = externalInput(owner, (field: GrainAcceleration<P>) => ({
    kind: "accelerate" as const,
    field: captureGrainAcceleration(field),
  }));
  return mass === undefined
    ? ([state, birth, drive] as const)
    : ([
        state,
        birth,
        drive,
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

function installFlight<W extends symbol, P extends symbol>(
  d: Pick<TimedEdit<W>, "admit" | "receive">,
  scope: P,
  policy: () => Trajectory,
  template?: GrainRows,
  mass?: Quantity<"kg">,
  receivesStock = false,
) {
  let kg: number | undefined;
  let law: Trajectory;
  const store = grainStore<P, Launch, Fliers<P>, FlightEdit<P>>(
    (prior, command) => amend(prior, command, law),
    (state) => commitLives(state.lives),
  );
  const state = d.admit(() =>
    store.allocate(scope, () => {
      law = policy();
      if (mass !== undefined) {
        kg = inUnit("kg", mass);
        if (kg <= 0) throw RangeError("expected positive grain mass");
      }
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
      return flying(
        initial<P>(template),
        new PackedGrains(),
        law.accelerates,
        stock,
      );
    }),
  );
  const incoming: Receiver<FlightInput<P>, Arrivals, readonly [Flight<P>]> = {
    submissionKey(value) {
      if (!("kind" in value)) return undefined;
      if (value.kind === "burst") return undefined;
      if (value.kind === "stock") return value.birth.grain.number;
      return value.kind === "launch" ? value.grain.number : value.field.id;
    },
    validateSubmission: {
      output: 0,
      check(value, frame) {
        if (!("kind" in value)) return;
        if (value.kind === "burst") return;
        if (value.kind === "accelerate") {
          if (!frame.get(value.field.id))
            throw Error("inactive acceleration target");
        } else {
          const grain =
            value.kind === "stock" ? value.birth.grain : value.grain;
          if (frame.member(grain.number)) throw Error("occupied grain number");
        }
      },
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
      if (pulses && kg === undefined) throw Error("missing grain mass");
      const {
        positions: { members },
        speeds,
      } = store.current;
      return {
        births,
        stock,
        bursts,
        accelerated:
          forces && appliedAccelerations(forces, (id) => members.require(id)),
        impelled:
          pulses && kg !== undefined
            ? impelledVelocities(
                pulses,
                kg,
                (id) => members.require(id),
                (name) => speeds.get(name),
              )
            : undefined,
      };
    },
  };
  const receiver = Object.assign(throughViews(incoming), {
    [afterEditNeeds]: (frame: Flight<P>) => flightNeeds(frame),
  });
  const owner = d.receive([whole(state, () => true)], receiver, {
    initial: undefined,
    // The empty flight has no motion to integrate. Its inbox wakes it on
    // the first arrival, including a burst at an interval end.
    initialNeeds: [],
    supports: (step) => step.value / 1000 > 0,
    evolve(prior, additions, interval) {
      const next = integrate(
        store.current,
        law,
        interval.step.value / 1000,
        additions?.births ?? noBirths,
        additions,
        additions?.stock && { births: additions.stock, interval },
        { bursts: additions?.bursts, interval },
      );
      return {
        next: prior,
        output: [store.stage(next)],
        needs: flightNeeds(next.frame),
      };
    },
  });
  return [state, owner] as const;
}
