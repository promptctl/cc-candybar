import { components, rootRatio } from "./binary.js";
import {
  captureQuantity,
  inUnit,
  type Components,
  type Interval,
  type Operation,
  type Quantity,
} from "./description.js";

// Like a point load's components, the direction is in world coordinates.
// The point where the force acts can be in a completely different frame.
export interface Axis extends Components<number> {
  readonly frame: "world";
}
export type Force = Components<Quantity<"N">>;

export function axialForce(
  force: Force,
  { frame, x: dx, y: dy }: Axis,
): Quantity<"N"> {
  if (
    frame !== "world" ||
    !Number.isFinite(dx) ||
    !Number.isFinite(dy) ||
    (!dx && !dy)
  )
    throw RangeError("expected a world direction");
  const x = inUnit("N", force.x),
    y = inUnit("N", force.y);
  let value: number;
  if (!dy) value = dx < 0 ? -x : x;
  else if (!dx) value = dy < 0 ? -y : y;
  else {
    // Direction scale cancels exactly. Retain the whole dot product for
    // opposing components and strict comparisons at the breaking load.
    const [a, b] = components(dx, dy);
    const [u, v, scale] = components(x, y);
    const dot = u * a + v * b;
    const magnitude = rootRatio(dot * dot, (a * a + b * b) * scale * scale);
    value = dot < 0n ? -magnitude : magnitude;
  }
  if (!Number.isFinite(value)) throw RangeError("invalid force component");
  return Object.freeze({ unit: "N", value });
}

export interface LoadFailure<Id extends symbol = symbol> {
  readonly connection: Id;
  readonly actuator: symbol;
  readonly interval: Interval;
  readonly pull: Quantity<"N">;
}

// [LAW:decomposition] The author names one applied load before a receiver
// reduces its inputs. The predicate only decides what this signed pull means.
export function overload<Id extends symbol>(
  { connection, axis }: { readonly connection: Id; readonly axis: Axis },
  { actuator, force }: { readonly actuator: symbol; readonly force: Force },
  interval: Interval,
  fails: Operation<Quantity<"N">, boolean>,
): LoadFailure<Id> | undefined {
  const pull = axialForce(force, axis);
  if (!fails(pull)) return undefined;
  return Object.freeze({
    connection,
    actuator,
    pull,
    interval: Object.freeze({
      start: captureQuantity(interval.start),
      end: captureQuantity(interval.end),
      step: captureQuantity(interval.step),
    }),
  });
}
