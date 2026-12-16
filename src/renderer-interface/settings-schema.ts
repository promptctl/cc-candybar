// [LAW:locality-or-seam] This version describes the settings a host can
// persist and decode in a debug snapshot, domains included: a host checks
// every pick against its own domains, so a change to one is a new version.
// Earlier boots omitted the version.
import { FAN_SETTINGS } from "../themes/harmony-settings.js";

const HARMONY_SETTINGS_SCHEMA = 3;
export const CURRENT_SETTINGS_SCHEMA = HARMONY_SETTINGS_SCHEMA;

export const supportsHarmonySettings = (
  version: number = CURRENT_SETTINGS_SCHEMA,
): boolean => version >= HARMONY_SETTINGS_SCHEMA;
export type HarmonySetting = keyof typeof FAN_SETTINGS;
export const isHarmonySetting = (key: string): key is HarmonySetting =>
  Object.hasOwn(FAN_SETTINGS, key);
