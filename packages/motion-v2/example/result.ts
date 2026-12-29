import type { Outcome } from "@promptctl/candymotion";

// These headless examples stop on any unexpected refusal.
export function result<T>(outcome: Outcome<T>): T {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}
