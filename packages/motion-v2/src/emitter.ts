import {
  receivingOwner,
  type Lifetime,
  type Local,
  type Receiving,
  type Reference,
} from "./access.js";
import { accepted } from "./input.js";
import type { Point, Quantity } from "./description.js";
import { flight, flightBursts, type Flight, type Launch } from "./flight.js";
import { captureBurst, type GrainBurst } from "./grain-burst.js";
import type { GrainEdit } from "./grains.js";
import type { createTimedWorld } from "./membership.js";
import type { Outcome } from "./outcome.js";
import type { Velocity } from "./placement.js";
import { ballistic } from "./trajectory.js";
import { steadyStream, type GrainStream } from "./stream.js";

type World<W extends symbol> = Pick<
  ReturnType<typeof createTimedWorld<W>>,
  "edit" | "read" | "inspect"
>;
type TimedWorld<W extends symbol> = World<W> &
  Pick<ReturnType<typeof createTimedWorld<W>>, "time">;
type AvailableWorld<W extends symbol> = World<W> & Partial<TimedWorld<W>>;

function timed<W extends symbol>(
  world: AvailableWorld<W>,
): world is TimedWorld<W> {
  return world.time !== undefined;
}
type State<W extends symbol, P extends symbol> = Reference<
  W,
  Flight<P>,
  GrainEdit<P, Launch>
>;

/** The first two results of a flight installation, including driven flights. */
export type FlightPopulation<W extends symbol, P extends symbol> = readonly [
  State<W, P>,
  Receiving<W, Launch>,
  ...unknown[],
];

export interface Emitter<W extends symbol, P extends symbol> {
  readonly grains: {
    readonly state: State<W, P>;
    readonly launches: Receiving<W, Launch>;
  };
  /** A nonempty burst can be withdrawn until its birth is published. */
  readonly emit: (
    at: Point<"world">,
    count: number,
    velocity?: Velocity,
  ) => Outcome<Lifetime<W> | undefined>;
}

export interface StreamingEmitter<
  W extends symbol,
  P extends symbol,
> extends Emitter<W, P> {
  /** Start an independent stream on the simulation clock. */
  readonly stream: (
    at: Point<"world">,
    rate: Quantity<"1/s">,
  ) => Outcome<GrainStream>;
}

export function emitter<W extends symbol>(
  world: TimedWorld<W>,
): Outcome<StreamingEmitter<W, symbol>>;
export function emitter<W extends symbol, P extends symbol>(
  world: TimedWorld<W>,
  grains: FlightPopulation<NoInfer<W>, P>,
): Outcome<StreamingEmitter<W, P>>;

export function emitter<W extends symbol>(
  world: World<W>,
): Outcome<Emitter<W, symbol>>;
export function emitter<W extends symbol, P extends symbol>(
  world: World<W>,
  grains: FlightPopulation<NoInfer<W>, P>,
): Outcome<Emitter<W, P>>;
export function emitter<W extends symbol, P extends symbol>(
  world: AvailableWorld<W>,
  grains?: FlightPopulation<W, P>,
): Outcome<Emitter<W, P> | Emitter<W, symbol>> {
  if (arguments.length === 1) {
    const installed = world.edit((d) =>
      flight(
        d,
        Symbol("emitted grains"),
        ballistic({
          frame: "world",
          x: { unit: "m/s²", value: 0 },
          y: { unit: "m/s²", value: -10 },
        }),
      ),
    );
    return installed.accepted ? emitter(world, installed.result) : installed;
  }

  // [LAW:types-are-the-program] The creation overload is selected by arity.
  // Capture each entry once before inspecting the live world: a tuple getter
  // can withdraw the receiver while the pair is being read.
  const [state, launches] = Array.isArray(grains)
    ? [grains[0], grains[1]]
    : [undefined, undefined];
  if (
    !state ||
    typeof state !== "object" ||
    !launches ||
    typeof launches !== "object"
  ) {
    const inspection = world.inspect();
    if (!inspection.accepted) return inspection;
    return {
      accepted: false,
      cause: "incompatible endpoint",
      target: grains && typeof grains === "object" ? grains : world,
      role: "flight",
      revision: inspection.revision,
    };
  }
  const reading = world.read(state);
  if (!reading.accepted) return reading;
  const inspection = world.inspect();
  if (!inspection.accepted) return inspection;
  const owner = receivingOwner(launches);
  const paired = inspection.result.work.some(
    (work) =>
      work.kind === "receiver" &&
      work.owner === owner &&
      work.outputs.some((output) => output.target === state),
  );
  const bursts = paired && flightBursts(launches);
  if (!bursts)
    return {
      accepted: false,
      cause: "incompatible endpoint",
      target: launches,
      role: "flight",
      revision: inspection.revision,
    };
  return {
    ...reading,
    result: bindEmitter(world, state, launches, bursts),
  };
}

function bindEmitter<W extends symbol, P extends symbol>(
  world: AvailableWorld<W>,
  state: State<W, P>,
  launches: Receiving<W, Launch>,
  bursts: Receiving<W, GrainBurst>,
): Emitter<W, P> {
  return Object.freeze({
    grains: Object.freeze({ state, launches }),
    ...(timed(world) && {
      stream(at: Point<"world">, rate: Quantity<"1/s">) {
        return steadyStream(world, bursts, at, rate);
      },
    }),
    emit(at: Point<"world">, count: number, velocity?: Velocity) {
      const installed = world.edit((d): Array<Local<Lifetime<W>>> => {
        const burst = captureBurst({ kind: "burst", at, count, velocity });
        if (!burst.count) return [];
        // [LAW:no-ambient-temporal-coupling] The contribution owns the pending
        // request. Withdrawal before an accepted solve cancels the whole burst.
        return [
          d.contribute(
            bursts,
            { source: "Grain burst", decide: () => "finish" },
            (value: GrainBurst) => value,
            ["flight"],
            { flight: accepted(state, () => true) },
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
