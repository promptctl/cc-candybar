import type { Lifetime, Local, Reference, Receiving } from "./access.js";
import { skipContribution } from "./contribution.js";
import { useReading, type TimedEdit } from "./declaration.js";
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

type World<W extends symbol> = Pick<
  ReturnType<typeof createTimedWorld<W>>,
  "edit" | "read" | "time"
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
  d: Pick<TimedEdit<W>, "admit" | "evolve" | "contribute">,
  bursts: Receiving<W, GrainBurst>,
  at: Point<"world">,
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
  const sender = d.contribute(
    bursts,
    { source: "Steady grain stream", initial: "change", decide: () => "once" },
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
      pulse ? { kind: "burst", at, count: pulse.count } : skipContribution,
    captureBurst,
  );
  return [phase, evolution, sender];
}

export function steadyStream<W extends symbol>(
  world: World<W>,
  bursts: Receiving<W, GrainBurst>,
  at: Point<"world">,
  rate: Quantity<"1/s">,
): Outcome<GrainStream> {
  let position: Point<"world">;
  const installed = world.edit((d) => {
    position = captureWorldPoint(at);
    const speed = rateValue(rate);
    return segment(
      d,
      bursts,
      position,
      world.time.step,
      phaseAt(world.time.tick.value, speed),
    );
  });
  if (!installed.accepted) return installed;
  let bindings: Segment<W> = installed.result;
  let stopped = false;
  return {
    ...installed,
    result: Object.freeze({
      setRate(rate: Quantity<"1/s">) {
        if (stopped)
          return world.edit((d) => {
            d.withdraw(bindings[0]);
          });
        const updated = world.edit((d) => {
          const speed = rateValue(rate);
          const [phase] = bindings;
          d[useReading](phase);
          const reading = world.read(phase);
          if (!reading.accepted) throw Error("inactive stream");
          const now = world.time.tick.value;
          const { count, credit } = settle(
            reading.result,
            now,
            world.time.step,
          );
          if (count) throw Error("unsettled grain birth");
          for (const binding of bindings) d.withdraw(binding);
          return segment(
            d,
            bursts,
            position,
            world.time.step,
            phaseAt(now, speed, credit),
          );
        });
        if (!updated.accepted) return updated;
        bindings = updated.result;
        return { ...updated, result: undefined };
      },
      stop() {
        const result = world.edit((d) => {
          for (const binding of bindings) d.withdraw(binding);
        });
        if (result.accepted) stopped = true;
        return result;
      },
    }),
  };
}
