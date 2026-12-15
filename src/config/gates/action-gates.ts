import type { DslConfig } from "../dsl-types.js";
import type { ConfigIssue } from "../loader/diagnostics.js";
import { configGateOf } from "./config-validators.js";
import { stateGateOf } from "./state-validators.js";
import type { Gate } from "./validator-registry.js";

// The writes a config's clicks may make: SessionState (`set-state`,
// `step-state`) and the config file (`persist`).
export interface ActionGates {
  readonly state: Gate;
  readonly config: Gate;
}

export type DerivedGates =
  | { readonly kind: "derived"; readonly gates: ActionGates }
  | { readonly kind: "conflict"; readonly issues: readonly ConfigIssue[] };

/**
 * The write gates a config's action table derives, or why it cannot derive
 * them: an action re-claiming a built-in key, two declaring one key with
 * different domains, a write outside its key's domain.
 *
 * [LAW:single-enforcer] Run once, by the loader over the config it
 * validates, which refuses a config that conflicts and carries the gates of
 * one that does not. Nothing else derives a gate.
 */
export function deriveActionGates(config: DslConfig): DerivedGates {
  // [LAW:no-silent-failure] The derivation is pure over the config and throws
  // only to say the action table conflicts; its throw is that judgement.
  try {
    return {
      kind: "derived",
      gates: { state: stateGateOf(config), config: configGateOf(config) },
    };
  } catch (e) {
    if (!(e instanceof Error)) throw e;
    return {
      kind: "conflict",
      issues: [{ path: "actions", message: e.message }],
    };
  }
}
