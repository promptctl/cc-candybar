// [LAW:types-are-the-program] A known fraction and activity without a
// denominator are different readings.
export const RESULTS = ["pass", "fail", "warn", "returned"] as const;
export type Result = (typeof RESULTS)[number];
export interface WebMotion {
  readonly clock?: { at: number; speed: number };
  readonly signal?: { name: string; value: string };
  readonly trace?: { id: string; target: string; result: Result };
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
