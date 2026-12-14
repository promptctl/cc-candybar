// A level group for each saved level, each asking for its own: what a
// fixture's user file places so a session can hold any level. A level is
// held through a group the config declares (src/config/view-level.ts), so a
// key naming no group asks for no view.

import { LAYER_ROLES, type LayerRole } from "../../src/config/layer-role";
import { levelMember } from "../../src/config/view-level";

const askerName = (level: LayerRole): string => `ask_${level}`;

// The member the session's level key holds while the group asking for
// `level` is open.
export const askerOf = (level: LayerRole): string =>
  levelMember(level, askerName(level));

// The groups, as layout nodes to place in a user file's root. The user file
// is one every level draws, so each group sits where its own view keeps it.
export const ASKER_GROUPS = LAYER_ROLES.map((level) => ({
  kind: "group",
  name: askerName(level),
  label: askerName(level),
  level,
  children: [{ kind: "segment", name: "model", id: `${askerName(level)}_model` }],
}));
