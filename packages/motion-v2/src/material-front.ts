import { compareRatios, fraction, ratio, type Ratio } from "./binary.js";
import type { RegionId } from "./bonds.js";
import { inUnit, type Quantity, type Step, type Tick } from "./description.js";
import { duration } from "./duration.js";
import { common } from "./planar.js";

export interface MeasuredBridge {
  readonly a: RegionId;
  readonly b: RegionId;
  readonly length: Quantity<"mm">;
}

const routeExtent = Symbol.for("@promptctl/candymotion/material-route");
export type MaterialRoute =
  | {
      readonly length: Quantity<"mm">;
      readonly [routeExtent]: Ratio;
    }
  | { readonly length: undefined; readonly [routeExtent]: undefined };

export interface MaterialFront {
  readonly progress: (at: Step) => Quantity<"mm">;
  readonly retime: (at: Step, rate: Quantity<"mm/s">) => MaterialFront;
  readonly due: (grid: Step) => Tick | undefined;
}

const zero = [0n, 1n] as const;
const disconnected: MaterialRoute = Object.freeze({
  length: undefined,
  [routeExtent]: undefined,
});

function sum([a, b]: Ratio, [c, d]: Ratio): Ratio {
  const scale = common(b, d);
  return [a * (scale / b) + c * (scale / d), scale];
}

function difference(a: Ratio, [b, c]: Ratio) {
  return sum(a, [-b, c]);
}

function millimetres(distance: Ratio): Quantity<"mm"> {
  const value = ratio(...distance);
  if (!Number.isFinite(value)) throw RangeError("unrepresentable route length");
  return Object.freeze({ unit: "mm", value });
}

interface Neighbor {
  readonly end: RegionId;
  readonly distance: Ratio;
}

/** Measure the shortest route along the supplied surviving material bridges. */
export function connectedRoute(
  from: RegionId,
  to: RegionId,
  bridges: Iterable<MeasuredBridge>,
): MaterialRoute {
  if (typeof from !== "symbol" || typeof to !== "symbol")
    throw TypeError("expected two region identities");
  const neighbors = new Map<RegionId, Neighbor[]>();
  function add(start: RegionId, end: RegionId, distance: Ratio) {
    const edge = { end, distance };
    const adjacent = neighbors.get(start);
    if (adjacent) adjacent.push(edge);
    else neighbors.set(start, [edge]);
  }
  for (const { a, b, length } of bridges) {
    if (typeof a !== "symbol" || typeof b !== "symbol" || a === b)
      throw RangeError("expected a bridge between distinct regions");
    const value = inUnit("mm", length);
    if (value <= 0) throw RangeError("expected a positive bridge length");
    const distance = fraction(value);
    add(a, b, distance);
    add(b, a, distance);
  }

  const distances = new Map<RegionId, Ratio>([[from, zero]]);
  const reached = new Set<RegionId>();
  while (distances.size) {
    let next = distances.entries().next().value!;
    for (const candidate of distances)
      if (compareRatios(candidate[1], next[1]) < 0) next = candidate;
    const [region, travelled] = next;
    if (region === to)
      return Object.freeze({
        length: millimetres(travelled),
        [routeExtent]: Object.freeze(travelled),
      });
    distances.delete(region);
    reached.add(region);
    for (const { end, distance } of neighbors.get(region) ?? []) {
      if (reached.has(end)) continue;
      const then = sum(travelled, distance);
      const previous = distances.get(end);
      if (!previous || compareRatios(then, previous) < 0)
        distances.set(end, then);
    }
  }
  return disconnected;
}

// Use the same decimal representation as the timed world's simulation grid.
function simulationTime(time: Step): Ratio {
  const { units, places } = duration(inUnit("simulation ms", time));
  return [units, 10n ** BigInt(places)];
}

function speed(rate: Quantity<"mm/s">) {
  const value = inUnit("mm/s", rate);
  if (value <= 0) throw RangeError("expected a positive front rate");
  return fraction(value);
}

function front(
  route: MaterialRoute,
  start: Ratio,
  travelled: Ratio,
  [rate, rateUnit]: Ratio,
): MaterialFront {
  const selected = route[routeExtent];
  const remaining = selected && difference(selected, travelled);
  const arrival =
    remaining &&
    sum(start, [remaining[0] * rateUnit * 1000n, remaining[1] * rate]);
  function elapsed(at: Step) {
    const time = simulationTime(at);
    if (compareRatios(time, start) < 0)
      throw RangeError("time before the current front rate");
    return time;
  }
  function progress(time: Ratio) {
    if (!selected || !arrival) return zero;
    if (compareRatios(time, arrival) >= 0) return selected;
    const [ms, units] = difference(time, start);
    return sum(travelled, [ms * rate, units * rateUnit * 1000n]);
  }

  const result: MaterialFront = Object.freeze({
    progress(at: Step) {
      return millimetres(progress(elapsed(at)));
    },
    retime(at: Step, rate: Quantity<"mm/s">) {
      const time = elapsed(at);
      const nextRate = speed(rate);
      if (arrival && compareRatios(time, arrival) >= 0) return result;
      return front(route, time, progress(time), nextRate);
    },
    due(grid: Step) {
      const [ms, unit] = simulationTime(grid);
      if (!ms) throw RangeError("expected a positive simulation step");
      if (!arrival) return undefined;
      const numerator = arrival[0] * unit;
      const denominator = arrival[1] * ms;
      const tick = Number((numerator + denominator - 1n) / denominator);
      if (!Number.isSafeInteger(tick))
        throw RangeError("unrepresentable front appointment");
      return Object.freeze({ unit: "simulation tick" as const, value: tick });
    },
  });
  return result;
}

/** Begin a prescribed front at an absolute simulation time. */
export function beginFront(
  route: MaterialRoute,
  start: Step,
  rate: Quantity<"mm/s">,
): MaterialFront {
  if (!(routeExtent in route)) throw TypeError("expected a measured route");
  return front(route, simulationTime(start), zero, speed(rate));
}
