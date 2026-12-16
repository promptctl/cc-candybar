// [LAW:types-are-the-program] A known fraction and activity without a
// denominator are different readings. The window and renderer are separate
// bundles sharing an in-memory frame. JSON transport never carries this key.
export const motionKey = Symbol.for("cc-candybar.window.motion");
export const RESULTS = ["pass", "fail", "warn", "returned"] as const;
export type Result = (typeof RESULTS)[number];
export interface WebMotion {
  readonly signal?: { name: string; value: string };
  readonly trace?: { id: string; target: string; result: Result };
  readonly key: string;
  readonly light?:
    | { kind: "fill"; fraction: number }
    | { kind: "flow"; beat: number };
}

// [LAW:types-are-the-program] A fitted reading always carries its frame's
// transition setting. Template declarations have no setting of their own.
export interface FittedWebMotion extends WebMotion {
  readonly transitions: boolean;
  readonly clock?: { at: number; speed: number };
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
  after: FittedWebMotion,
): boolean {
  return after.transitions === true && signalChanged(before, after.signal);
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

export function motionOf(run: object): FittedWebMotion | undefined {
  return (run as { [motionKey]?: FittedWebMotion })[motionKey];
}
