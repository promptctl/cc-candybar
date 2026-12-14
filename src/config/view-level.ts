// The level view: a session's bar drawn from the saved levels up to one (user,
// project or local), with the session's unsaved picks on top as always. The
// level is session state, never the drawn config's: a config cut at a level
// that decided its own cut could flip between levels from one draw to the
// next.

import { disclosureOfAction } from "./disclosure.js";
import type { DslConfig } from "./dsl-types.js";
import { LAYER_ROLES, layerRoleOf, type LayerRole } from "./layer-role.js";
import { SETTINGS_NS } from "./reserved-names.js";

// [LAW:one-source-of-truth] The session key a level group's disclosure holds.
// Its kind is the reserved namespace's (session-key.ts): Back undoes it, no
// undo step records it, and an open edit holds it, as any menu's open state.
export const LEVEL_KEY = `${SETTINGS_NS}level`;

// [LAW:types-are-the-program] The levels a bar can be drawn at, lowest first:
// each saved level, and every level, which is what a session holding no view
// draws. Every level sits above every saved one, so it leaves out no file
// whatever levels the chain grows.
const VIEW_LEVELS = [...LAYER_ROLES, "every"] as const;
export type ViewLevel = (typeof VIEW_LEVELS)[number];

// [LAW:one-source-of-truth] Whether a bar drawn at `level` draws the file of
// `role`: the files up to the level, and none above it.
export function draws(level: ViewLevel, role: LayerRole): boolean {
  return VIEW_LEVELS.indexOf(role) <= VIEW_LEVELS.indexOf(level);
}

// Whether a session holds a view: a level asked for, local included, though a
// view at local leaves out no file today. It is open state, as a menu is.
export function viewHeld(level: ViewLevel): boolean {
  return level !== "every";
}

// [LAW:types-are-the-program] What the key holds while a level group is open:
// the level and what asked for it, so two askers of one level are two
// members, and closing one asker's enclosing body closes that asker alone. A
// role holds no dot, so the level parses back whatever the asker's name.
export function levelMember(level: LayerRole, asker: string): string {
  return `${level}.${asker}`;
}

// [LAW:one-source-of-truth] The level a session draws at: the level of the
// level group `config` declares holding what the key holds, or every level
// when none does (unset, a closed disclosure, or a group renamed or removed
// while open). The config's groups decide which members mean a level, so a
// key no group holds draws as any other stale disclosure key does: as
// nothing. `config` may be the whole bar or a level of it, since a level
// group sits in a file its own level draws.
export function viewLevelOf(held: string | null, config: DslConfig): ViewLevel {
  const level = layerRoleOf(held?.split(".")[0]);
  const declared =
    level !== null &&
    Object.values(config.actions).some((action) => {
      const asks = disclosureOfAction(action);
      return asks?.key === LEVEL_KEY && asks.member === held;
    });
  return declared ? level : "every";
}

// [LAW:types-are-the-program] The bar drawn at every level: what a write
// lands in and a save compares against, since a file a view leaves out is
// still read by it. A config a view drew is not one, so a click cannot
// decide where its write lands by a bar a view cut.
declare const WHOLE: unique symbol;
export type WholeBar = DslConfig & { readonly [WHOLE]: true };

// The one way a config becomes a whole bar: it was loaded from a chain no
// view cut (the render cache's whole entry, a write's own load).
export const wholeBar = (config: DslConfig): WholeBar => config as WholeBar;

// [LAW:types-are-the-program] The bar at the saved level a save writes: the
// files up to that level, as its view draws them. A save compares the picks
// against it and releases by it, so Confirm writes what the view showed and
// leaves the bar it showed in place, whatever a more specific level sets.
declare const AT_LEVEL: unique symbol;
export type LevelBar = DslConfig & { readonly [AT_LEVEL]: true };

// The one way a config becomes a level's bar: a save's own load of the chain
// cut at the level it writes.
export const levelBar = (config: DslConfig): LevelBar => config as LevelBar;

// What a save compares the session's picks against: the bar at the level it
// writes, or the whole bar for a write the whole bar reads (an edit's save, a
// preset's, a theme default's).
export type Baseline = WholeBar | LevelBar;
