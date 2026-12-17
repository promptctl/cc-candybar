import type { DslConfig } from "../dsl-types.js";
import type { ConfigIssue } from "../loader/diagnostics.js";
import { configGateOf } from "./config-validators.js";
import { stateGateOf } from "./state-validators.js";
import { ActionTableConflict, type ActionGates } from "./validator-registry.js";

export type DerivedGates =
  | { readonly kind: "derived"; readonly gates: ActionGates }
  | { readonly kind: "conflict"; readonly issues: readonly ConfigIssue[] };

/**
 * The write gates a config's action table derives, or why it cannot derive
 * them: an action re-claiming a built-in key, two declaring one key with
 * different domains, a write outside its key's domain.
 *
 * [LAW:single-enforcer] Run by the loader over the config it validates,
 * which refuses a config that conflicts and carries the gates of one that
 * does not.
 */
export function deriveActionGates(config: DslConfig): DerivedGates {
  // [LAW:no-silent-failure] An ActionTableConflict is the derivation's
  // judgement of the table; any other throw is a defect and propagates.
  try {
    return {
      kind: "derived",
      gates: { state: stateGateOf(config), config: configGateOf(config) },
    };
  } catch (e) {
    if (!(e instanceof ActionTableConflict)) throw e;
    return {
      kind: "conflict",
      issues: [{ path: "actions", message: e.message }],
    };
  }
}
