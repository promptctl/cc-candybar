import { roleKey } from "./requirements.js";
import { checkedAccess } from "./provision.js";
export interface AdvanceNeed {
  readonly kind: "advance";
  readonly cause: string;
}
export type Need<D = PropertyKey> =
  | AdvanceNeed
  | {
      readonly kind: "change";
      readonly input: D;
      readonly cause: string;
    };

export function captureNeeds(requests: readonly Need[], check: () => void) {
  const read = checkedAccess(check);
  const count = read(requests, "length");
  const needs: Need[] = [];
  for (let i = 0; i < count; i++) {
    const need = read(requests, i);
    if (!need) throw Error("missing interval need");
    check();
    const { kind } = need;
    const cause = read(need, "cause");
    if (kind === "advance") needs.push({ kind, cause });
    else if (kind === "change")
      needs.push({ kind, cause, input: read(need, "input") });
    else throw Error("invalid interval need");
  }
  return needs;
}

export function resolveNeeds<D extends { role: PropertyKey }>(
  inputs: readonly D[],
  needs: readonly Need[],
): ReadonlyArray<Need<D>> {
  if (!needs.length) return [];
  return needs.map((need) => {
    if (need.kind !== "change") return need;
    const input = inputs.find(
      (use) => roleKey(use.role) === roleKey(need.input),
    );
    if (!input) throw Error("wait requires a declared input");
    return { ...need, input };
  });
}

export function listens<D>(needs: ReadonlyArray<Need<D>>, input: D) {
  let filtered = false;
  for (const need of needs) {
    if (need.kind !== "change") continue;
    if (need.input === input) return true;
    filtered = true;
  }
  return !filtered;
}
