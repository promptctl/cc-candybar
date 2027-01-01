import {
  type Lifetime,
  type Local,
  type Receiving,
  type Reference,
} from "./access.js";
import { accepted } from "./input.js";
import type { Point } from "./description.js";
import { flightWithBursts, type Flight, type Launch } from "./flight.js";
import { captureBurst, type GrainBurst } from "./grain-burst.js";
import type { GrainEdit } from "./grains.js";
import type { createTimedWorld } from "./membership.js";
import type { Outcome } from "./outcome.js";
import type { Velocity } from "./placement.js";
import { ballistic, type FlightLaw } from "./trajectory.js";

type World<W extends symbol> = Pick<
  ReturnType<typeof createTimedWorld<W>>,
  "edit" | "read"
>;
/** The reading and admission route issued by the same flight. */
class IssuedFlight<W extends symbol, P extends symbol> {
  declare private readonly issued: void;
  constructor(
    readonly state: Reference<W, Flight<P>, GrainEdit<P, Launch>>,
    readonly launches: Receiving<W, Launch>,
    readonly bursts: Receiving<W, GrainBurst>,
  ) {}
}
export type FlightPopulation<W extends symbol, P extends symbol> = IssuedFlight<
  W,
  P
>;

export function flightPopulation<W extends symbol, const P extends symbol>(
  world: World<W>,
  scope: P,
  law: FlightLaw,
): Outcome<FlightPopulation<W, P>> {
  const installed = world.edit((d) => flightWithBursts(d, scope, law));
  if (!installed.accepted) return installed;
  const [state, launches, bursts] = installed.result;
  const grains = new IssuedFlight(state, launches, bursts);
  Object.freeze(grains);
  return {
    ...installed,
    result: grains,
  };
}

export interface Emitter<W extends symbol, P extends symbol> {
  readonly grains: FlightPopulation<W, P>;
  /** A nonempty burst can be withdrawn until its birth is published. */
  readonly emit: (
    at: Point<"world">,
    count: number,
    velocity?: Velocity,
  ) => Outcome<Lifetime<W> | undefined>;
}

export function emitter<W extends symbol>(
  world: World<W>,
): Outcome<Emitter<W, symbol>>;
export function emitter<W extends symbol, P extends symbol>(
  world: World<W>,
  grains: FlightPopulation<NoInfer<W>, P>,
): Outcome<Emitter<W, P>>;
export function emitter<W extends symbol, P extends symbol>(
  world: World<W>,
  grains?: FlightPopulation<W, P>,
): Outcome<Emitter<W, P> | Emitter<W, symbol>> {
  if (grains) {
    const reading = world.read(grains.state);
    return reading.accepted
      ? { ...reading, result: bindEmitter(world, grains) }
      : reading;
  }
  const installed = flightPopulation(
    world,
    Symbol("emitted grains"),
    ballistic({
      frame: "world",
      x: { unit: "m/s²", value: 0 },
      y: { unit: "m/s²", value: -10 },
    }),
  );
  return installed.accepted
    ? { ...installed, result: bindEmitter(world, installed.result) }
    : installed;
}

function bindEmitter<W extends symbol, P extends symbol>(
  world: World<W>,
  grains: FlightPopulation<W, P>,
): Emitter<W, P> {
  return Object.freeze({
    grains,
    emit(at: Point<"world">, count: number, velocity?: Velocity) {
      const installed = world.edit((d): Array<Local<Lifetime<W>>> => {
        const burst = captureBurst({ kind: "burst", at, count, velocity });
        if (!burst.count) return [];
        // [LAW:no-ambient-temporal-coupling] The contribution owns the pending
        // request. Withdrawal before an accepted solve cancels the whole burst.
        return [
          d.contribute(
            grains.bursts,
            { source: "Grain burst", decide: () => "once" },
            (value: GrainBurst) => value,
            ["flight"],
            { flight: accepted(grains.state, () => true) },
            () => burst,
            captureBurst,
          ),
        ];
      });
      return installed.accepted
        ? { ...installed, result: installed.result[0] }
        : installed;
    },
  });
}
