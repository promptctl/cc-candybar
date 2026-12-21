// What install gives an agent whose client is a feeder candybar ships: a
// hook the agent runs as each session starts, which starts that feeder
// (src/feeder/start.ts), so every session of the agent is fed however it
// was started.

import type { AgentDefinition } from "../agents/types.js";
import type { Finish, InstallChanges } from "./changes.js";
import type { InstallWorld } from "./world.js";

// [LAW:types-are-the-program] What giving an agent its hook came to.
export type HookInstall =
  | { readonly kind: "installed" }
  | { readonly kind: "failed"; readonly reason: string };

// Writes the hook's files among the install's file changes, and returns the
// step that hands it to the agent once the files stand; null on a machine
// without the agent. The step's failure is its value, never a throw: the
// rest of the install stands either way.
export type HookStep = (
  world: InstallWorld,
  supportDir: string,
  binPath: string,
  changes: InstallChanges,
) => Finish<HookInstall> | null;

export interface AgentHook {
  readonly agent: AgentDefinition;
  readonly step: HookStep;
}
