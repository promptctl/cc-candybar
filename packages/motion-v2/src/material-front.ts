import {
  addRatios,
  compareRatios,
  fraction,
  ratio,
  subtractRatios,
  type Ratio,
} from "./binary.js";
import type { RegionId } from "./bonds.js";
import {
  inUnit,
  tickValue,
  type Quantity,
  type Step,
  type Tick,
} from "./description.js";
import { duration } from "./duration.js";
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

export type FrontTime =
  | { readonly kind: "time"; readonly at: Step }
  | {
      readonly kind: "tick";
      readonly tick: Tick;
      readonly step: Step;
    };

export interface MaterialFront {
  readonly progress: (at: FrontTime) => Quantity<"mm">;
  readonly retime: (at: FrontTime, rate: Quantity<"mm/s">) => MaterialFront;
  readonly due: (grid: Step) => Tick | undefined;
}

const zero = [0n, 1n] as const;
const disconnected: MaterialRoute = Object.freeze({
  length: undefined,
  [routeExtent]: undefined,
});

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
      const then = addRatios(travelled, distance);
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

function intervalTime(step: Step) {
  const grid = simulationTime(step);
  if (!grid[0]) throw RangeError("expected a positive simulation step");
  return grid;
}

function absoluteTime(at: FrontTime): Ratio {
  switch (at.kind) {
    case "time":
      return simulationTime(at.at);
    case "tick": {
      const tick = tickValue(at.tick);
      const [ms, unit] = intervalTime(at.step);
      return [BigInt(tick) * ms, unit];
    }
    default:
      throw TypeError("expected a declared front time");
  }
}

function speed(rate: Quantity<"mm/s">) {
  const value = inUnit("mm/s", rate);
  if (value <= 0) throw RangeError("expected a positive front rate");
  return fraction(value);
}

function front(
  extent: Ratio | undefined,
  start: Ratio,
  travelled: Ratio,
  rate: Ratio,
): MaterialFront {
  const [perSecond, rateUnit] = rate;
  const remaining = extent && subtractRatios(extent, travelled);
  const arrival =
    remaining &&
    addRatios(start, [
      remaining[0] * rateUnit * 1000n,
      remaining[1] * perSecond,
    ]);
  function currentTime(at: FrontTime) {
    const time = absoluteTime(at);
    if (compareRatios(time, start) < 0)
      throw RangeError("time before the current front rate");
    return time;
  }
  function progress(time: Ratio) {
    if (!extent || !arrival) return zero;
    if (compareRatios(time, arrival) >= 0) return extent;
    const [ms, units] = subtractRatios(time, start);
    return addRatios(travelled, [ms * perSecond, units * rateUnit * 1000n]);
  }

  const result: MaterialFront = Object.freeze({
    progress(at: FrontTime) {
      return millimetres(progress(currentTime(at)));
    },
    retime(at: FrontTime, requested: Quantity<"mm/s">) {
      const time = currentTime(at);
      const nextRate = speed(requested);
      if (
        compareRatios(rate, nextRate) === 0 ||
        (arrival && compareRatios(time, arrival) >= 0)
      )
        return result;
      return front(extent, time, progress(time), nextRate);
    },
    due(grid: Step) {
      const [ms, unit] = intervalTime(grid);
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
  start: FrontTime,
  rate: Quantity<"mm/s">,
): MaterialFront {
  if (!(routeExtent in route)) throw TypeError("expected a measured route");
  return front(route[routeExtent], absoluteTime(start), zero, speed(rate));
}
