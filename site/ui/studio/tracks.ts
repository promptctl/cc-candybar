import type { Ramp } from "./easing";
// [LAW:types-are-the-program] Only continuous quantities can have automation.
export type Range = {
  kind: "range";
  min: number;
  max: number;
  step: number;
  unit: string;
  to?: number;
  recordDrag?: true;
};
export type Control = {
  key: string;
  label: string;
  initial: number;
  roll?: readonly number[] | false;
} & (Range | { kind: "choice"; labels: readonly string[] } | { kind: "toggle" });
export type Panel = { name: string; hint: string; controls: readonly Control[] };
export type { Ramp } from "./easing";
export type Recipe = {
  name: string;
  tip: string;
  values: Record<string, number>;
  ramps?: Record<string, Ramp>;
  seed?: number;
};
// [LAW:one-way-deps] A scene samples a take. It never calls the transport or owns a DOM control.
export interface Frame {
  readonly time: number; // seconds within a take
  readonly duration: number;
  readonly seed: number;
  readonly actions: readonly number[]; // primary button timestamps at or before time
  get(key: string): number;
  sample(key: string, seconds: number): number; // samples curves, clamped to take endpoints
}

export interface Tracks {
  slug: string;
  title: string;
  motion: { key: string; from: number; to: number };
  seed: number;
  duration: number;
  panels: readonly Panel[];
}
