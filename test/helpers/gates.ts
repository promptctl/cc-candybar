// The write gates a test reads off a config it built by hand: what the loader
// derives for a config it validates (src/config/gates/action-gates.ts).

import type { DslConfig, ValidatedConfig } from "../../src/config/dsl-types";
import { deriveActionGates } from "../../src/config/gates/action-gates";
import { configGateOf } from "../../src/config/gates/config-validators";
import { stateGateOf } from "../../src/config/gates/state-validators";
import type { Gate } from "../../src/config/gates/validator-registry";

export const stateGate = (config: DslConfig): Gate => stateGateOf(config);

export const configGate = (config: DslConfig): Gate => configGateOf(config);

// A config built by hand, with the gates the loader would carry on it: what a
// click reads, for a test whose config never went through a load.
export const gated = (config: DslConfig): ValidatedConfig => {
  const derived = deriveActionGates(config);
  if (derived.kind === "conflict")
    throw new Error(
      `the test's config conflicts: ${derived.issues.map((i) => i.message).join("; ")}`,
    );
  return { ...config, gates: derived.gates } as ValidatedConfig;
};
