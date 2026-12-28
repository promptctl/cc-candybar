import type { Local, Reading, Reference } from "./access.js";

import { span, type Patch } from "./coverage.js";
import type { Writes } from "./writes.js";

type Target<W extends symbol, T> = Reference<W, T> | Local<Reference<W, T>>;
export type Output<W extends symbol, T> = Target<W, T> | Portion<W, T>;

// Keep the selected quantity and its patch together. A different provider
// layout may have the same coverage and a different replacement operation.
export class Portion<W extends symbol, T> {
  declare private readonly part: void;
  constructor(
    readonly source: Source<W, unknown>,
    readonly coverage: ReturnType<typeof span>,
    readonly write: (
      ref: Reading<W, unknown>,
      writes: Writes<W>,
      next: T,
    ) => void,
  ) {}
}
export function portion<W extends symbol, Whole, T>(
  target: Target<W, Whole>,
  patch: Patch<NoInfer<Whole>, T>,
): Portion<W, T> {
  const coverage = Object.freeze(span(patch.start, patch.end));
  const replace = patch.replace.bind(patch);
  const selected = { ...coverage, replace };
  const part = new Portion<W, T>(target, coverage, (ref, writes, next) =>
    writes.patch(ref as Reference<W, Whole>, selected, next),
  );
  Object.freeze(part);
  return part;
}

type Source<W extends symbol, T> = Reading<W, T> | Local<Reading<W, T>>;
export interface InputAt<W extends symbol, T> {
  readonly source: Source<W, T>;
  readonly when: "accepted" | "current";
}
export function accepted<W extends symbol, T>(source: Source<W, T>) {
  return { when: "accepted", source } as const;
}
export function current<W extends symbol, T>(source: Source<W, T>) {
  return { when: "current", source } as const;
}
