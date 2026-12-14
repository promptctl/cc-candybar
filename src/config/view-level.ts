// The level view: a session's bar drawn from the saved levels up to one (user,
// project or local), with the session's unsaved picks on top as always. The
// level is session state, never the drawn config's: a config cut at a level
// that decided its own cut could flip between levels from one draw to the
// next.

import { LAYER_ROLES, layerRoleOf, type LayerRole } from "./layer-role.js";
import { SETTINGS_NS } from "./reserved-names.js";

// [LAW:one-source-of-truth] The session key a level group's disclosure holds.
// Its kind is the reserved namespace's (session-key.ts): Back undoes it, no
// undo step records it, and an open edit holds it, as any menu's open state.
export const LEVEL_KEY = `${SETTINGS_NS}level`;

// [LAW:one-source-of-truth] The ordinary level: the highest saved one, which
// cuts nothing, so a session holding no view draws the whole bar.
export const [, , WHOLE_BAR] = LAYER_ROLES;

// [LAW:types-are-the-program] What the key holds while a level group is open:
// the level and the group that asked, so two groups asking for one level are
// two members, and closing one group's enclosing body closes that group alone.
// A group name is an identifier, so it holds no dot and the level parses back.
export function levelMember(level: LayerRole, group: string): string {
  return `${level}.${group}`;
}

// [LAW:parse-dont-validate] The level a session draws at, from whatever its
// key holds: the level a member names, and the whole bar for anything else
// (unset, or a closed disclosure).
export function viewLevelOf(held: string | null): LayerRole {
  return layerRoleOf(held?.split(".")[0]) ?? WHOLE_BAR;
}
