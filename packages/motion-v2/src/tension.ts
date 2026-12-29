import type {
  Components,
  Interval,
  Operation,
  Quantity,
} from "./description.js";

// Like a point load's components, the direction is in world coordinates.
// The point where the force acts can be in a completely different frame.
export interface Axis extends Components<number> {
  readonly frame: "world";
}
type Force = Components<Quantity<"N">>;

function component({ unit, value }: Quantity<"N">) {
  if (unit !== "N") throw TypeError("expected force");
  return value;
}

export function axialForce(
  force: Force,
  { frame, x: dx, y: dy }: Axis,
): Quantity<"N"> {
  const size = Math.max(Math.abs(dx), Math.abs(dy));
  if (frame !== "world" || !(size > 0) || !Number.isFinite(size))
    throw RangeError("expected a world direction");
  // Scale by a power of two so an integer direction keeps its exact
  // ratio. Form the projection before dividing at a strict threshold.
  const scale = 2 ** Math.min(1023, Math.ceil(Math.log2(size)));
  const a = dx / scale,
    b = dy / scale;
  const value =
    (component(force.x) * a + component(force.y) * b) /
    Math.sqrt(a * a + b * b);
  if (!Number.isFinite(value)) throw RangeError("invalid force component");
  return Object.freeze({ unit: "N", value });
}

function quantity<U extends string>({ unit, value }: Quantity<U>) {
  return Object.freeze({ unit, value });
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
      start: quantity(interval.start),
      end: quantity(interval.end),
      step: quantity(interval.step),
    }),
  });
}
