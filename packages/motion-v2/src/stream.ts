import type {
  Lifetime,
  Local,
  Location,
  Reference,
  Receiving,
} from "./access.js";
import { skipContribution } from "./contribution.js";
import {
  admitStamped,
  useReading,
  useTime,
  type TimedEdit,
} from "./declaration.js";
import {
  inUnit,
  type Point,
  type Quantity,
  type Step,
  type Tick,
} from "./description.js";
import { accumulate, duration, scaled, type Duration } from "./duration.js";
import { captureBurst, type GrainBurst } from "./grain-burst.js";
import { current } from "./input.js";
import type { createTimedWorld } from "./membership.js";
import type { Outcome } from "./outcome.js";
import { whole } from "./output.js";
import { ownedOutput } from "./owned-output.js";
import { captureWorldPoint } from "./physical-point.js";
import { worldSpray, type CapturedSpray, type Spray } from "./spray.js";

type World<W extends symbol> = Pick<
  ReturnType<typeof createTimedWorld<W>>,
  "edit" | "read"
>;
type Segment<W extends symbol> = readonly [
  Reference<W, Phase>,
  Lifetime<W>,
  Lifetime<W>,
];
interface Pulse {
  readonly tick: number;
  readonly count: number;
}
interface Phase {
  readonly tick: number;
  readonly rate: number;
  readonly credit: Duration;
  readonly pulse?: Pulse;
}

/** A stream owns future births; stopping it leaves already born grains alone. */
export interface GrainStream {
  readonly setRate: (rate: Quantity<"1/s">) => Outcome<undefined>;
  readonly stop: () => Outcome<undefined>;
}

function rateValue(rate: Quantity<"1/s">) {
  const value = inUnit("1/s", rate);
  if (value < 0) throw RangeError("expected a nonnegative emission rate");
  return value;
}
function perStep(step: Step, rate: number): Duration {
  const product = scaled(duration(step.value), duration(rate));
  return { units: product.units, places: product.places + 3 };
}
function settle(phase: Phase, tick: number, step: Step) {
  const elapsed = tick - phase.tick;
  if (!Number.isSafeInteger(elapsed) || elapsed < 0)
    throw RangeError("expected a forward simulation interval");
  const increment = perStep(step, phase.rate);
  const { steps: count, remainder } = accumulate(
    phase.credit,
    { units: increment.units * BigInt(elapsed), places: increment.places },
    duration(1),
  );
  if (!Number.isSafeInteger(count))
    throw RangeError("unrepresentable birth count");
  return { count, credit: Object.freeze(remainder) };
}
function nextNeed(phase: Phase, step: Step) {
  const increment = perStep(step, phase.rate);
  if (!increment.units) return [];
  // Align decimal places before ceiling division; binary rounding must not
  // move a birth to either side of an accepted simulation boundary.
  const places = Math.max(phase.credit.places, increment.places);
  const one = 10n ** BigInt(places);
  const credit =
    phase.credit.units * 10n ** BigInt(places - phase.credit.places);
  const per = increment.units * 10n ** BigInt(places - increment.places);
  const steps = (one - credit + per - 1n) / per;
  if ((credit + steps * per) / one > BigInt(Number.MAX_SAFE_INTEGER))
    throw RangeError("unrepresentable birth count");
  const due = BigInt(phase.tick) + steps;
  if (due > BigInt(Number.MAX_SAFE_INTEGER))
    throw RangeError("unrepresentable emission deadline");
  const tick: Tick = Object.freeze({
    unit: "simulation tick",
    value: Number(due),
  });
  return [{ kind: "ending" as const, tick, cause: "Next grain birth" }];
}
function phaseAt(
  tick: number,
  rate: number,
  credit = duration(0),
  pulse?: Pulse,
): Phase {
  return Object.freeze({ tick, rate, credit: Object.freeze(credit), pulse });
}

function segment<W extends symbol>(
  d: Pick<TimedEdit<W>, "admit" | "evolve" | "contributeOnChange">,
  bursts: Receiving<W, GrainBurst>,
  at: Point<"world">,
  spray: CapturedSpray<"world"> | undefined,
  step: Step,
  initial: Phase,
): readonly [
  Local<Reference<W, Phase>>,
  Local<Lifetime<W>>,
  Local<Lifetime<W>>,
] {
  let value = initial;
  const store = ownedOutput(() => value);
  const phase = d.admit<Phase>(() => ({
    read: store.read,
    retain: store.retain,
    prepare: store.prepare,
    retire() {},
  }));
  const evolution = d.evolve(
    [whole(phase, Object.is)],
    {
      initial,
      capture: (v) => v,
      initialNeeds: nextNeed(initial, step),
      evolve(prior, _input, interval) {
        const { count, credit } = settle(prior, interval.end.value, step);
        const pulse = count
          ? Object.freeze({ tick: interval.end.value, count })
          : undefined;
        const next = phaseAt(interval.end.value, prior.rate, credit, pulse);
        return {
          next,
          output: [
            store.stage(next, () => {
              value = next;
              return undefined;
            }),
          ],
          needs: nextNeed(next, step),
        };
      },
    },
    [],
    [],
    () => undefined,
  );
  const sender = d.contributeOnChange(
    bursts,
    { source: "Steady grain stream", decide: () => "once" },
    (burst: GrainBurst) => burst,
    ["pulse"],
    {
      pulse: current(
        phase,
        (v) => v.pulse,
        (a, b) => a?.tick === b?.tick,
      ),
    },
    (pulse) =>
      pulse
        ? { kind: "burst", at, count: pulse.count, ...(spray && { spray }) }
        : skipContribution,
    captureBurst,
  );
  return [phase, evolution, sender];
}

interface Live<W extends symbol> {
  readonly kind: "live";
  readonly world: World<W>;
  readonly bursts: Receiving<W, GrainBurst>;
  readonly at: Point<"world">;
  readonly spray?: CapturedSpray<"world">;
  readonly anchor: Reference<W, undefined>;
  bindings: Segment<W>;
}
interface Connection<W extends symbol> {
  readonly token: object;
  state:
    | { readonly kind: "opening" }
    | Live<W>
    | { readonly kind: "closed"; readonly revision: number };
}
const nothing = () => undefined;

// The anchor survives rate changes and is retired on stop or world disposal.
// Controls retain only the connection, which releases the world when closed.
function anchorLocation(): Location<undefined> {
  return {
    read: nothing,
    retain: () => nothing,
    prepare: () => ({ read: nothing, publish: nothing }),
    retire: nothing,
  };
}
function closeConnection<W extends symbol>(connection: Connection<W>) {
  return (revision: number) => {
    connection.state = { kind: "closed", revision };
  };
}
function inactive<W extends symbol>(connection: Connection<W>) {
  return {
    accepted: false as const,
    cause: "inactive reference" as const,
    target: connection.token,
    revision:
      connection.state.kind === "closed" ? connection.state.revision : 0,
  };
}
function controls<W extends symbol>(connection: Connection<W>): GrainStream {
  return Object.freeze({
    setRate(rate: Quantity<"1/s">): Outcome<undefined> {
      const current = connection.state;
      if (current.kind !== "live") return inactive(connection);
      let speed: number;
      try {
        speed = rateValue(rate);
      } catch (error) {
        return current.world.edit(() => {
          throw error;
        });
      }
      // Reading an authored rate may itself have changed or stopped the stream.
      const live = connection.state;
      if (live.kind !== "live") return inactive(connection);
      const reading = live.world.read(live.bindings[0]);
      if (!reading.accepted) return reading;
      if (reading.result.rate === speed)
        return {
          accepted: true,
          revision: reading.revision,
          result: undefined,
        };
      const updated = live.world.edit((d) => {
        const [phase] = live.bindings;
        d[useReading](phase);
        const prior = live.world.read(phase);
        if (!prior.accepted) throw Error("inactive stream");
        const { tick, step } = d[useTime]();
        const { count, credit } = settle(prior.result, tick.value, step);
        if (count) throw Error("unsettled grain birth");
        for (const binding of live.bindings) d.withdraw(binding);
        return segment(
          d,
          live.bursts,
          live.at,
          live.spray,
          step,
          phaseAt(tick.value, speed, credit),
        );
      });
      if (!updated.accepted) return updated;
      if (connection.state === live) {
        live.bindings = updated.result;
      }
      return { ...updated, result: undefined };
    },
    stop(): Outcome<undefined> {
      const live = connection.state;
      if (live.kind !== "live") return inactive(connection);
      const stopped = live.world.edit((d) => {
        d.withdraw(live.anchor);
        for (const binding of live.bindings) d.withdraw(binding);
      });
      if (stopped.accepted)
        connection.state = { kind: "closed", revision: stopped.revision };
      return stopped;
    },
  });
}

export function steadyStream<W extends symbol>(
  world: World<W>,
  bursts: Receiving<W, GrainBurst>,
  at: Point<"world">,
  rate: Quantity<"1/s">,
  ...spray: [] | [Spray<"world">]
): Outcome<GrainStream> {
  const connection: Connection<W> = {
    token: Object.freeze({}),
    state: { kind: "opening" },
  };
  let position!: Point<"world">;
  let pattern: CapturedSpray<"world"> | undefined;
  const installed = world.edit((d) => {
    position = captureWorldPoint(at);
    pattern = spray.length ? worldSpray(spray[0]) : undefined;
    const speed = rateValue(rate);
    const { tick, step } = d[useTime]();
    const anchor = d[admitStamped](anchorLocation, closeConnection(connection));
    return [
      anchor,
      ...segment(
        d,
        bursts,
        position,
        pattern,
        step,
        phaseAt(tick.value, speed),
      ),
    ] as const;
  });
  if (!installed.accepted) return installed;
  const [anchor, ...bindings] = installed.result;
  // A response may have disposed the world immediately after publication.
  if (connection.state.kind === "opening")
    connection.state = {
      kind: "live",
      world,
      bursts,
      at: position,
      spray: pattern,
      anchor,
      bindings,
    };
  return { ...installed, result: controls(connection) };
}
