// [LAW:types-are-the-program] A known fraction and activity without a
// denominator are different readings. The window and renderer are separate
// bundles sharing an in-memory frame. JSON transport never carries this key.
export const motionKey = Symbol.for("cc-candybar.window.motion");
export const RESULTS = ["pass", "fail", "warn", "returned"] as const;
export type Result = (typeof RESULTS)[number];
export interface WebMotion {
  readonly transitions?: boolean;
  readonly clock?: { at: number; speed: number };
  readonly signal?: { name: string; value: string };
  readonly trace?: { id: string; target: string; result: Result };
  readonly key: string;
  readonly light?:
    | { kind: "fill"; fraction: number }
    | { kind: "flow"; beat: number };
}
// [LAW:one-source-of-truth] Sample counts may change while the observed
// outcome holds. A different named signal starts a new baseline.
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
  after: WebMotion,
): boolean {
  return after.transitions === true && signalChanged(before, after.signal);
}

// [LAW:no-ambient-temporal-coupling] An observed call is consumed even when
// transitions are off. Enabling them later must not replay that call.
export function traceStartedAt(
  reading: WebMotion,
  lastId: string | undefined,
  previous: number,
  now: number,
  observed: boolean,
): number {
  if (!reading.transitions || !reading.trace) return -Infinity;
  return observed && reading.trace.id !== lastId ? now : previous;
}

export function motionOf(run: object): WebMotion | undefined {
  return (run as { [motionKey]?: WebMotion })[motionKey];
}
