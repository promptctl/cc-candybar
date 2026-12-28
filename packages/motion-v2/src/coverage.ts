import type { Operation } from "./description.js";

// Half-open ranges are in a provider's logical element space. The provider
// is free to relocate the storage underneath those elements.
export interface Span {
  readonly start: number;
  readonly end: number;
}

export interface Patch<Whole, Value> extends Span {
  readonly replace: (whole: Whole, next: Value) => Whole;
}
export interface Segment<Whole, Value> extends Patch<Whole, Value> {
  readonly read: Operation<Whole, Value>;
}

// An absent restriction covers the entire quantity.
export function overlaps(a: Span | undefined, b: Span | undefined) {
  return !a || !b || (a.start < b.end && b.start < a.end);
}

export function span(start: number, end: number): Span {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start >= end
  )
    throw new RangeError("expected a nonempty logical range");
  return { start, end };
}
