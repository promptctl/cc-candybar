// [LAW:parse-dont-validate] The checkpoint reads a hook's cost, context and
// rate-limit sections once, through the sending agent's own profile, into
// outcomes: what the agent sent, `absent` where it sent none, or the `parse`
// failure that names the field. sightingOfHook projects them into
// sighting.facts and sighting.factsFailed; nothing inland parses raw hook
// sections again.

import type { HookSections } from "../../agents/hook-readers.js";

export type { HookSections };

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
