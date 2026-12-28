import { createWorld, type Outcome } from "@promptctl/candymotion";
export function value<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw Error(outcome.cause);
  if (outcome.observationError) throw outcome.observationError;
  return outcome.result;
}
export function equal(actual: unknown, expected: unknown) {
  if (actual !== expected)
    throw Error("expected " + String(expected) + " received " + String(actual));
}
// A host retains only its own timer. Even a callback for a cancelled
// request can supply elapsed time, never a stored operation.
export function host() {
  const lab = createWorld(Symbol());
  const requests: bigint[] = [];
  let pending: bigint | undefined;
  let cancellations = 0;
  function refresh() {
    const delay = lab.wake?.delayNs;
    if (pending === delay) return;
    if (pending !== undefined) cancellations++;
    if (delay !== undefined) requests.push(delay);
    pending = delay;
  }
  function elapsed(
    duration: bigint,
    update?: Parameters<typeof lab.elapse>[1],
  ) {
    if (pending !== undefined && duration >= pending) pending = undefined;
    value(lab.elapse(duration, update));
    refresh();
  }
  return {
    lab,
    requests,
    elapsed,
    refresh,
    get cancellations() {
      return cancellations;
    },
    get pending() {
      return pending;
    },
  };
}
