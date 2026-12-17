import type { Response } from "../render/response.js";

// [LAW:types-are-the-program] A known fraction and activity without a
// denominator are different readings.
export const RESULTS = ["pass", "fail", "warn", "returned"] as const;
export type Result = (typeof RESULTS)[number];
export interface WebMotion {
  readonly signal?: { name: string; value: string };
  readonly trace?: { id: string; target: string; result: Result };
  readonly light?:
    | { kind: "fill"; fraction: number }
    | { kind: "flow"; beat: number };
}

// [LAW:types-are-the-program] A fitted reading always carries its frame's
// transition setting. Template declarations have no setting of their own.
export interface FittedWebMotion extends WebMotion {
  readonly key: string;
  readonly transitions: boolean;
  readonly clock?: { at: number; speed: number };
}

// [LAW:one-source-of-truth] The author chooses which reading to track.
// A different named signal starts a new baseline.
export function signalChanged(
  before: WebMotion["signal"],
  after: WebMotion["signal"],
): boolean {
  return (
    !!before && before.name === after?.name && before.value !== after.value
  );
}

// A web reading retains its value even when the transition is disabled.
export function revealSignal(
  before: WebMotion["signal"],
  after: FittedWebMotion,
): boolean {
  return after.transitions === true && signalChanged(before, after.signal);
}

// [LAW:composability] A binding describes a change to a named reading.
// How the response lights the bar is independent of the observed values.
export interface SignalResponse {
  readonly name: string;
  readonly from: string;
  readonly to: string;
  readonly response: Response;
}
export type SignalChange = { at: number } & (
  | { kind: "wash"; from?: string }
  | { kind: "hit"; response: Response }
);

export function observeSignal(
  prior:
    | { reading: FittedWebMotion; change?: SignalChange; background?: string }
    | undefined,
  after: FittedWebMotion,
  now: number,
  bindings: readonly SignalResponse[],
): SignalChange | undefined {
  const before = prior?.reading.signal;
  const signal = after.signal;
  if (!before || !signal || !after.transitions || before.name !== signal.name)
    return;
  if (!revealSignal(before, after)) return prior.change;
  const hit = bindings.find(
    (b) =>
      b.name === before.name &&
      b.from === before.value &&
      b.to === signal.value,
  );
  return hit
    ? { at: now, kind: "hit", response: hit.response }
    : { at: now, kind: "wash", from: prior.background };
}

// [LAW:no-ambient-temporal-coupling] An observed call is consumed even when
// transitions are off. Enabling them later must not replay that call.
export function observeTrace(
  reading: FittedWebMotion,
  returned: Map<string, string>,
  previous: number,
  now: number,
  observed: boolean,
): number {
  if (!reading.trace) return -Infinity;
  const { id } = reading.trace;
  const isNew = returned.get(reading.key) !== id;
  returned.set(reading.key, id);
  if (!reading.transitions) return -Infinity;
  return observed && isNew ? now : previous;
}
