import type { Local, Receiving, Reference } from "./access.js";
import { joint, type TransferEnd } from "./contribution.js";
import { inUnit, type Point, type Quantity, type Step } from "./description.js";
import type { TimedEdit } from "./edit.js";
import type { Flight, Launch } from "./flight.js";
import { captureGrainImpulse, type GrainImpulse } from "./grain-impulse.js";
import type { GrainEdit, GrainId } from "./grains.js";
import { accepted } from "./input.js";
import { neighbors } from "./neighbors.js";
import type { Velocity } from "./placement.js";
import type { Positions } from "./positions.js";
import type { GrainAcceleration } from "./grain-acceleration.js";
import { unitBearing } from "./source.js";

export const flightMass = Symbol.for("@promptctl/candymotion/flight-mass");
export const flightPairs = Symbol.for("@promptctl/candymotion/flight-pairs");
export const flightPhysical = Symbol.for(
  "@promptctl/candymotion/flight-physical",
);

export interface GrainSample<P extends symbol = symbol> {
  readonly id: GrainId<P>;
  readonly at: Point<"world">;
  readonly velocity: Velocity;
  readonly mass: Quantity<"kg">;
}
export interface PairImpulse {
  readonly frame: "world";
  readonly unit: "N s";
  readonly x: number;
  readonly y: number;
}
// The result is the impulse on the second grain; the first receives its
// negative. A rule depends only on these samples and the fixed step duration.
export interface GrainInteraction {
  readonly range: Quantity<"m">;
  readonly impulse: (
    first: GrainSample,
    second: GrainSample,
    step: Step,
  ) => PairImpulse | undefined;
}

export function captureInteraction(rule: GrainInteraction): GrainInteraction {
  if (!rule || (typeof rule !== "object" && typeof rule !== "function"))
    throw TypeError("expected a grain interaction");
  const range = inUnit("m", rule.range);
  if (range < 0) throw RangeError("negative interaction range");
  const impulse = rule.impulse;
  if (typeof impulse !== "function") throw TypeError("expected a pair impulse");
  return Object.freeze({
    range: Object.freeze({ unit: "m" as const, value: range }),
    impulse: (...args: Parameters<GrainInteraction["impulse"]>) =>
      Reflect.apply(impulse, rule, args),
  });
}

// Coincident grains have no line of centres and receive no radial impulse.
export function separation(
  range: Quantity<"m">,
  impulse: Quantity<"N s">,
): GrainInteraction {
  const magnitude = inUnit("N s", impulse);
  if (magnitude < 0) throw RangeError("negative separation impulse");
  return captureInteraction({
    range,
    impulse(first, second) {
      const x = second.at.x - first.at.x,
        y = second.at.y - first.at.y;
      if ((!x && !y) || !magnitude) return undefined;
      const [u, v] = unitBearing([x, y]);
      return {
        frame: "world",
        unit: "N s",
        x: u * magnitude,
        y: v * magnitude,
      };
    },
  });
}

function sample<P extends symbol>(
  frame: Flight<P>,
  id: GrainId<P>,
): GrainSample<P> {
  const at = frame.get(id),
    velocity = frame.velocity(id),
    mass = frame[flightMass]?.(id);
  if (!at || !velocity || !mass)
    throw RangeError("expected a live massive grain");
  return Object.freeze({ id, at, velocity, mass });
}

// Evidence and wake flags can change without changing a pair's inputs.
function samePhysical<P extends symbol>(a: Flight<P>, b: Flight<P>) {
  const token = a[flightPhysical];
  return token === undefined ? Object.is(a, b) : token === b[flightPhysical];
}

function pair<P extends symbol, Q extends symbol>(
  rule: GrainInteraction,
  a: Flight<P>,
  from: GrainId<P>,
  b: Flight<Q>,
  to: GrainId<Q>,
  step: Step,
): GrainImpulse | undefined {
  const value = rule.impulse(sample(a, from), sample(b, to), step);
  if (value === undefined) return undefined;
  if (!value || (typeof value !== "object" && typeof value !== "function"))
    throw TypeError("expected a pair impulse");
  const { frame, unit, x, y } = value;
  const payment = captureGrainImpulse({ from, to, frame, unit, x, y });
  return payment.x || payment.y ? payment : undefined;
}

function collectPairs<P extends symbol, Q extends symbol>(
  first: Flight<P>,
  second: Flight<Q>,
  rule: GrainInteraction,
  step: Step,
  visit: (take: (a: GrainId<P>, b: GrainId<Q>) => void) => void,
) {
  const pairs: GrainImpulse[] = [];
  const duration = Object.freeze({
    unit: "simulation ms" as const,
    value: step.value,
  });
  visit((a, b) => {
    const impulse = pair(rule, first, a, second, b, duration);
    if (impulse) pairs.push(impulse);
  });
  return pairs;
}

export function localPairs<P extends symbol>(
  frame: Flight<P>,
  positions: Positions<GrainId<P>>,
  rule: GrainInteraction,
  step: Step,
) {
  return collectPairs(frame, frame, rule, step, (take) =>
    neighbors(positions).within(rule.range, take),
  );
}

type Endpoint<T> = T | Local<T>;
export type InteractionFlight<W extends symbol, P extends symbol> = readonly [
  Endpoint<Reference<W, Flight<P>, GrainEdit<P, Launch>>>,
  Endpoint<Receiving<W, Launch>>,
  Endpoint<Receiving<W, GrainAcceleration<P>>>,
  Endpoint<TransferEnd<W, GrainImpulse>>,
];

// The same rule runs between independently owned populations. The paired
// route is the only path into their motion owners.
export function interact<W extends symbol, A extends symbol, B extends symbol>(
  draft: Pick<TimedEdit<W>, "transferEach">,
  from: InteractionFlight<W, A>,
  to: InteractionFlight<W, B>,
  interaction: GrainInteraction,
) {
  const rule = captureInteraction(interaction);
  const [a] = from,
    [b] = to;
  const fromPort = from[3],
    toPort = to[3];
  function between({ a, b, step }: { a: Flight<A>; b: Flight<B>; step: Step }) {
    return collectPairs(a, b, rule, step, (take) =>
      neighbors(b).between(a, rule.range, take),
    );
  }
  return draft.transferEach(
    { from: fromPort, to: toPort },
    { source: "grain interaction", decide: () => "once", [joint]: ["a", "b"] },
    between,
    ["a", "b"],
    {
      a: accepted(a, (f) => f, samePhysical),
      b: accepted(b, (f) => f, samePhysical),
    },
    (a, b, interval) => ({ a, b, step: interval.step }),
    captureGrainImpulse,
  );
}
