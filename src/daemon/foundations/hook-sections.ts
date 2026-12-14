// [LAW:single-enforcer][LAW:dataflow-not-control-flow] The one parse of a
// hook payload's cost, context window, and rate-limit sections, dispatched
// through the matched agent's pluggable hook profile (`src/agents/registry.ts`).

import type { HookSections } from "../../agents/hook-readers.js";
import { agentForHook } from "../../agents/registry.js";

export type { HookSections };

export function hookSectionsOf(hook: unknown): HookSections {
  return agentForHook(hook).hook.parseSections(hook);
}

// [LAW:no-silent-failure] What the bar says of the sections the checkpoint
// could not read, one line each, or null when it read all it was sent. A
// section two readings read fails both with one reason, said once.
export const hookSectionsError = (sections: HookSections): string | null =>
  [
    ...new Set(
      Object.values(sections).flatMap((outcome) =>
        outcome.kind === "failed" ? [outcome.reason] : [],
      ),
    ),
  ].join("\n") || null;
