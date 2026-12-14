// [LAW:locality-or-seam] This version describes the settings a host can
// persist and decode in a debug snapshot. Earlier boots omitted the version.
import { FAN_SETTINGS } from "../themes/harmony-settings.js";

const HARMONY_SETTINGS_SCHEMA = 2;
// The config carries no `editGlobals`: no mode ranks a layer above the
// session's own pick.
const NO_EDIT_GLOBALS_SCHEMA = 3;
export const CURRENT_SETTINGS_SCHEMA = NO_EDIT_GLOBALS_SCHEMA;

export const supportsHarmonySettings = (
  version: number = CURRENT_SETTINGS_SCHEMA,
): boolean => version >= HARMONY_SETTINGS_SCHEMA;

// A host below this version decodes a debug config whose `editGlobals` is
// required, so a renderer answering it carries the empty fragment.
export const expectsEditGlobals = (
  version: number = CURRENT_SETTINGS_SCHEMA,
): boolean => version < NO_EDIT_GLOBALS_SCHEMA;
export type HarmonySetting = keyof typeof FAN_SETTINGS;
export const isHarmonySetting = (key: string): key is HarmonySetting =>
  Object.hasOwn(FAN_SETTINGS, key);
