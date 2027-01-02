import {
  receivingOwner,
  inputRoute,
  type Lifetime,
  type Local,
  type Receiving,
  type Reference,
} from "./access.js";
import { accepted } from "./input.js";
import type { Point, Quantity } from "./description.js";
import { useTime, type TimedEdit } from "./declaration.js";
import {
  flight,
  flightBursts,
  flightReceipt,
  setFlightLimit,
  type Flight,
  type Launch,
} from "./flight.js";
import { captureBurst, type GrainBurst } from "./grain-burst.js";
import type { GrainReceipt } from "./grain-life.js";
import type { GrainEdit } from "./grains.js";
import type { createTimedWorld } from "./membership.js";
import type { Outcome } from "./outcome.js";
import type { Velocity } from "./placement.js";
import { ballistic } from "./trajectory.js";
import { steadyStream, type GrainStream } from "./stream.js";
import { worldSpray, type Spray } from "./spray.js";
import { centredSampler, type PathSample, type StationPath } from "./path.js";
import { captureWorldPoint } from "./physical-point.js";
import {
  checkBirth,
  grainSource,
  limitValue,
  source,
  type EmitterOptions,
  type GrainSource,
} from "./grain-source.js";

type World<W extends symbol> = Pick<
  ReturnType<typeof createTimedWorld<W>>,
  "edit" | "read" | "inspect"
>;
type TimedWorld<W extends symbol> = World<W> &
  Pick<ReturnType<typeof createTimedWorld<W>>, "time">;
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

type WorldPath = StationPath<PathSample<"world">, "open">;

export interface ShapedEmitter<
  W extends symbol,
  P extends symbol,
> extends Emitter<W, P> {
  /** Queue a burst with an authored distribution of world directions. */
  readonly spray: (
    at: Point<"world">,
    count: number,
    pattern: Spray<"world">,
  ) => Outcome<Lifetime<W> | undefined>;
}

/** The path command provided by an installed emitter. */
export interface AlongEmitter<W extends symbol> {
  /** Queue a burst at the centres of equal portions of a world path. */
  readonly along: (
    path: WorldPath | readonly WorldPath[],
    count: number,
    pattern?: Spray<"world">,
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

export interface ShapedStreamingEmitter<W extends symbol, P extends symbol>
  extends StreamingEmitter<W, P>, ShapedEmitter<W, P> {
  /** Start a stream with an authored distribution of world directions. */
  readonly sprayStream: (
    at: Point<"world">,
    rate: Quantity<"1/s">,
    pattern: Spray<"world">,
  ) => Outcome<GrainStream>;
}

export interface ControlledEmitterOptions extends EmitterOptions {
  readonly limit: number;
}
export interface ControlledEmitter<
  W extends symbol,
  P extends symbol,
> extends ShapedEmitter<W, P> {
  readonly setLimit: (limit: number) => Outcome<undefined>;
  /** Accepted live count and cumulative requests for this producer. */
  readonly read: () => Outcome<GrainReceipt>;
}
export interface ControlledStreamingEmitter<W extends symbol, P extends symbol>
  extends ControlledEmitter<W, P>, ShapedStreamingEmitter<W, P> {}

function flightPair<W extends symbol, P extends symbol>(
  world: World<W>,
  state: State<W, P>,
  launches: Receiving<W, Launch>,
) {
  const inspection = world.inspect();
  if (!inspection.accepted) return inspection;
  const owner = receivingOwner(launches);
  const route = inputRoute(launches);
  if (
    (route?.kind === "external" && route.output && route.output !== state) ||
    !inspection.result.work.some(
      (work) =>
        work.kind === "receiver" &&
        work.owner === owner &&
        work.outputs.some((output) => output.target === state),
    )
  )
    return {
      accepted: false as const,
      cause: "incompatible endpoint" as const,
      target: launches,
      role: "flight",
      revision: inspection.revision,
    };
  return { ...inspection, result: undefined };
}

export function emitter<W extends symbol>(
  world: TimedWorld<W>,
): Outcome<ShapedStreamingEmitter<W, symbol> & AlongEmitter<W>>;
export function emitter<W extends symbol, P extends symbol>(
  world: TimedWorld<W>,
  grains: FlightPopulation<NoInfer<W>, P>,
  options: ControlledEmitterOptions,
): Outcome<ControlledStreamingEmitter<W, P> & AlongEmitter<W>>;
export function emitter<W extends symbol, P extends symbol>(
  world: TimedWorld<W>,
  grains: FlightPopulation<NoInfer<W>, P>,
  options: EmitterOptions,
): Outcome<ShapedStreamingEmitter<W, P> & AlongEmitter<W>>;
export function emitter<W extends symbol, P extends symbol>(
  world: TimedWorld<W>,
  grains: FlightPopulation<NoInfer<W>, P>,
): Outcome<ShapedStreamingEmitter<W, P> & AlongEmitter<W>>;

export function emitter<W extends symbol>(
  world: World<W>,
): Outcome<ShapedEmitter<W, symbol> & AlongEmitter<W>>;
export function emitter<W extends symbol, P extends symbol>(
  world: World<W>,
  grains: FlightPopulation<NoInfer<W>, P>,
  options: ControlledEmitterOptions,
): Outcome<ControlledEmitter<W, P> & AlongEmitter<W>>;
export function emitter<W extends symbol, P extends symbol>(
  world: World<W>,
  grains: FlightPopulation<NoInfer<W>, P>,
  options: EmitterOptions,
): Outcome<ShapedEmitter<W, P> & AlongEmitter<W>>;
export function emitter<W extends symbol, P extends symbol>(
  world: World<W>,
  grains: FlightPopulation<NoInfer<W>, P>,
): Outcome<ShapedEmitter<W, P> & AlongEmitter<W>>;
export function emitter<W extends symbol, P extends symbol>(
  world: World<W>,
  grains?: FlightPopulation<W, P>,
  options?: EmitterOptions,
): Outcome<ShapedEmitter<W, P> | ShapedEmitter<W, symbol>> {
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
  let origin: GrainSource | undefined, failure: unknown;
  let limit: number | undefined;
  try {
    origin = source(options);
    if (options && "limit" in options)
      limit = limitValue((options as ControlledEmitterOptions).limit);
  } catch (error) {
    origin = undefined;
    failure = error;
  }
  // An authored getter can change or dispose the world, even when it throws.
  const reading = world.read(state);
  if (!reading.accepted) return reading;
  const inspection = flightPair(world, state, launches);
  if (!inspection.accepted) return inspection;
  if (!origin) {
    return {
      accepted: false,
      cause: "provider refused",
      target: options ?? world,
      error: failure,
      revision: inspection.revision,
    };
  }
  if (limit !== undefined)
    origin = Object.freeze({ ...origin, initialLimit: limit });
  const bursts = flightBursts(launches, origin);
  if (!bursts)
    return {
      accepted: false,
      cause: "incompatible endpoint",
      target: launches,
      role: "flight",
      revision: inspection.revision,
    };
  let control: Pick<ControlledEmitter<W, P>, "setLimit" | "read"> | undefined;
  if (limit !== undefined) {
    const producer = origin;
    const flightState = state,
      flightLaunches = launches;
    control = {
      setLimit(value) {
        return setFlightLimit(
          world,
          flightState,
          flightLaunches,
          producer,
          value,
        );
      },
      read() {
        const frame = world.read(flightState);
        if (!frame.accepted) return frame;
        const receipt = frame.result[flightReceipt]!(producer);
        // A forwarding reader may publish after returning its snapshot. The
        // ledger belongs to the live flight, so validate the sampled revision.
        const current = world.read(flightState);
        if (!current.accepted) return current;
        if (current.revision !== frame.revision)
          return {
            accepted: false as const,
            cause: "stale calculation" as const,
            target: flightState,
            revision: current.revision,
          };
        return { ...frame, result: receipt };
      },
    };
  }
  const bound = bindEmitter(world, state, launches, bursts, origin);
  return {
    ...reading,
    result: control ? Object.freeze({ ...bound, ...control }) : bound,
  };
}

function pendingBurst<W extends symbol, P extends symbol>(
  d: TimedEdit<W>,
  bursts: Receiving<W, GrainBurst>,
  state: State<W, P>,
  burst: GrainBurst,
) {
  // The sender owns the captured burst, without retaining the caller's
  // request builder or any views used to construct it.
  return d.contribute(
    bursts,
    { source: "Grain burst", decide: () => "finish" },
    (value: GrainBurst) => value,
    ["flight"],
    { flight: accepted(state, () => true) },
    () => burst,
    captureBurst,
  );
}

function bindEmitter<W extends symbol, P extends symbol>(
  world: World<W>,
  state: State<W, P>,
  launches: Receiving<W, Launch>,
  bursts: Receiving<W, GrainBurst>,
  origin: GrainSource,
): ShapedEmitter<W, P> & AlongEmitter<W> {
  function submit(
    makeBurst: () => GrainBurst,
  ): Outcome<Lifetime<W> | undefined> {
    const installed = world.edit((d): Array<Local<Lifetime<W>>> => {
      const burst = makeBurst();
      if (!burst.count) return [];
      const { tick, step } = d[useTime]();
      checkBirth(origin, tick.value + 1, step);
      // [LAW:no-ambient-temporal-coupling] The contribution owns the pending
      // request. Withdrawal before an accepted solve cancels the whole burst.
      return [pendingBurst(d, bursts, state, burst)];
    });
    return installed.accepted
      ? { ...installed, result: installed.result[0] }
      : installed;
  }
  return Object.freeze({
    grains: Object.freeze({
      state,
      launches,
      [grainSource]: Object.freeze({ state, launches, source: origin }),
    }),
    stream(at: Point<"world">, rate: Quantity<"1/s">) {
      return steadyStream(world, bursts, origin, at, rate);
    },
    sprayStream(
      at: Point<"world">,
      rate: Quantity<"1/s">,
      pattern: Spray<"world">,
    ) {
      return steadyStream(world, bursts, origin, at, rate, pattern);
    },
    emit(at: Point<"world">, count: number, velocity?: Velocity) {
      return submit(() => captureBurst({ kind: "burst", at, count, velocity }));
    },
    spray(at: Point<"world">, count: number, pattern: Spray<"world">) {
      return submit(() =>
        captureBurst({ kind: "burst", at, count, spray: worldSpray(pattern) }),
      );
    },
    along(
      path: WorldPath | readonly WorldPath[],
      count: number,
      pattern?: Spray<"world">,
    ) {
      return submit(() => {
        const paths: readonly WorldPath[] = Array.isArray(path)
          ? path
          : [path as WorldPath];
        const sample = centredSampler<PathSample<"world">>(paths, ({ at }) => {
          captureWorldPoint(at);
        });
        const locate = (ordinal: number, total: number) => {
          const {
            sample: point,
            path,
            linear,
            last,
          } = sample.locate(ordinal, total);
          return {
            at: captureWorldPoint(point.at),
            section: linear ? point.span : undefined,
            path,
            last,
          };
        };
        return captureBurst({
          kind: "burst",
          count,
          sites: {
            locate,
            sample: (ordinal, total) => ({ at: locate(ordinal, total).at }),
          },
          ...(pattern === undefined ? {} : { spray: worldSpray(pattern) }),
        });
      });
    },
  });
}
