import { SETTINGS_NS } from "./reserved-names.js";

// [LAW:one-source-of-truth] Names and pairings travel with a saved bar.
// Neither a setting nor an exported recipe needs the renderer’s functions.
export const ENTRANCES = {
  scramble: { label: "Scramble", order: "forward", paint: "scramble" },
  typeIn: { label: "Type In · reverse", order: "reverse", paint: "typeIn" },
  reverseScramble: {
    label: "Scramble · reverse",
    order: "reverse",
    paint: "scramble",
  },
  forwardTypeIn: { label: "Type In", order: "forward", paint: "typeIn" },
} as const;
export type EntranceName = keyof typeof ENTRANCES;
export const AUTOMATIC = {
  statusline: "scramble",
  pane: "typeIn",
} as const satisfies Record<string, EntranceName>;

export const STARTUP_CHOICES = {
  auto: { label: "Auto" },
  ...ENTRANCES,
  off: { label: "Off" },
};
export type StartupAnimation = keyof typeof STARTUP_CHOICES;

export const SWITCH_CHOICES = {
  letters: { label: "Letters" },
  shatter: { label: "Shatter & Assemble" },
  off: { label: "Off" },
};
export type SwitchAnimation = keyof typeof SWITCH_CHOICES;

// [LAW:locality-or-seam] Keep previously legal plugin state keys such
// as "startupAnimation" separate from the new picks in a session.
export const ANIMATION_KEYS = {
  startupAnimation: `${SETTINGS_NS}startupAnimation`,
  switchAnimation: `${SETTINGS_NS}switchAnimation`,
} as const;
