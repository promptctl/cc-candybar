// [LAW:single-enforcer] The write gates of every config, derived from its
// action table alone and held per config object: the loader judges a config
// by deriving them, and the sessions that draw it click through the same
// derivation, so the judgement and the gate are one.
// [LAW:no-shared-mutable-globals] What these hold is a memo of a pure
// derivation keyed by config identity, written only by `gateFor`: no reader
// can tell a held gate from a fresh one, so sharing them shares no state.

import type { DslConfig } from "../../config/dsl-types";
import { makeConfigKeyspace } from "./config-validators";
import { makeStateKeyspace } from "./state-validators";
import type { Keyspace } from "./validator-registry";

export interface Gates {
  // The SessionState writes (`set-state`, `step-state`) a config's sessions may make.
  readonly state: Keyspace<DslConfig>;
  // The config-file writes (`persist`) a config's sessions may make.
  readonly config: Keyspace<DslConfig>;
}

export const GATES: Gates = {
  state: makeStateKeyspace(),
  config: makeConfigKeyspace(),
};

// [LAW:single-enforcer] The one judgement of whether a config's actions can
// gate their clicks. A conflicting action throws its ActionTableError, a
// config diagnostic before a user ever clicks it.
export function deriveActionGates(config: DslConfig): void {
  GATES.state.gateFor(config);
  GATES.config.gateFor(config);
}
