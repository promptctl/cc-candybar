import type { Local, Reading, Reference } from "./access.js";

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
