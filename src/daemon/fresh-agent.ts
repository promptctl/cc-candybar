// [LAW:one-source-of-truth] What a coding agent the host starts from a running
// session must not inherit, whether started afresh from a click or again in
// the session's own terminal: the variables any registered agent leaves in
// what it spawns, and Candybar's launch and attach identities.

import { AGENT_SPAWN_VARIABLES } from "../agents/registry.js";
import { LAUNCH_ID_VARIABLE } from "../agents/launch-hint.js";
import { ATTACHED_PID_VARIABLE } from "../attach-launcher.js";

export const FRESH_AGENT_UNSET: readonly string[] = [
  ...AGENT_SPAWN_VARIABLES,
  ATTACHED_PID_VARIABLE,
  LAUNCH_ID_VARIABLE,
];
