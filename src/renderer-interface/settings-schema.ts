// [LAW:locality-or-seam] This version describes the settings a host can
// persist and decode in a debug snapshot, domains included: a host checks
// every pick against its own domains, so a change to one is a new version.
// Earlier boots omitted the version.
import { ANIMATION_KEYS } from "../config/animation-settings.js";
import { FAN_SETTINGS } from "../themes/harmony-settings.js";

const HARMONY_SETTINGS_SCHEMA = 3;
const ANIMATION_SETTINGS_SCHEMA = 4;
export const CURRENT_SETTINGS_SCHEMA = ANIMATION_SETTINGS_SCHEMA;

export const supportsAnimationSettings = (
  version: number = CURRENT_SETTINGS_SCHEMA,
): boolean => version >= ANIMATION_SETTINGS_SCHEMA;

export const isAnimationPick = (key: string) =>
  Object.values(ANIMATION_KEYS).some((name) => name === key);
export const isAnimationField = (key: string) =>
  Object.hasOwn(ANIMATION_KEYS, key);

export const supportsHarmonySettings = (
  version: number = CURRENT_SETTINGS_SCHEMA,
): boolean => version >= HARMONY_SETTINGS_SCHEMA;
export type HarmonySetting = keyof typeof FAN_SETTINGS;
export const isHarmonySetting = (key: string): key is HarmonySetting =>
  Object.hasOwn(FAN_SETTINGS, key);
