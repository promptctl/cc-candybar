import type { Lifetime } from "./access.js";
import { type Timing, checkDeadline } from "./schedule.js";
import type { Tick } from "./description.js";
import { roleKey } from "./requirements.js";
import { checkedAccess } from "./provision.js";
export interface AdvanceNeed {
  readonly kind: "advance";
  readonly cause: string;
}
export type Need<D = PropertyKey> =
  | AdvanceNeed
  | { readonly kind: "at"; readonly tick: Tick; readonly cause: string }
  | {
      readonly kind: "change";
      readonly input: D;
      readonly cause: string;
    };

export function captureNeeds(
  requests: readonly Need[],
  now: number,
  check: () => void,
) {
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
    else if (kind === "at") {
      const tick = read(need, "tick");
      const unit = read(tick, "unit"),
        value = read(tick, "value");
      if (unit !== "simulation tick") throw Error("expected a simulation tick");
      checkDeadline(value, now);
      if (!Number.isSafeInteger(value + 1))
        throw RangeError("deadline has no following interval");
      needs.push({ kind, cause, tick: Object.freeze({ unit, value }) });
    } else throw Error("invalid interval need");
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

export interface Demand<D> {
  needs: ReadonlyArray<Need<D>>;
  cancelDeadline?: () => undefined;
}

export function cancelDeadline<D>(rule: Demand<D>) {
  rule.cancelDeadline?.();
  rule.cancelDeadline = undefined;
}

// Only the earliest deadline can be reached before this participant either
// runs again and supplies a replacement set, or permanently leaves the world.
export function prepareNeeds<W extends symbol, D>(
  rule: Demand<D>,
  needs: ReadonlyArray<Need<D>>,
  owner: Lifetime<W>,
  future: Timing<W>["pending"] | undefined,
) {
  let first: Extract<Need, { kind: "at" }> | undefined;
  let immediate: AdvanceNeed | undefined;
  for (const need of needs) {
    if (need.kind === "advance") {
      immediate = need;
      first = undefined;
      break;
    }
    if (need.kind === "at" && (!first || need.tick.value < first.tick.value))
      first = need;
  }
  return {
    immediate,
    publish() {
      cancelDeadline(rule);
      rule.needs = needs;
      if (first)
        rule.cancelDeadline = future?.add({
          owner,
          tick: first.tick.value,
          cause: first.cause,
          kind: "wake",
        });
    },
  };
}
