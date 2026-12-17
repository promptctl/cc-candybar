import type { AnimationRenderer } from "../render/encodings.js";
import { SETTINGS_NS } from "./reserved-names.js";

// [LAW:one-source-of-truth] The menu and the playground name the same
// parts. A saved bar only needs the key of the resulting pair.
export const LABEL_ORDERS = { forward: "Forward", reverse: "Reverse" };
export const GLYPH_PAINTS = { scramble: "Scramble", typeIn: "Type In" };

function entrance(
  order: keyof typeof LABEL_ORDERS,
  paint: keyof typeof GLYPH_PAINTS,
) {
  const name = GLYPH_PAINTS[paint];
  return {
    order,
    paint,
    label:
      order === "forward"
        ? name
        : name + " · " + LABEL_ORDERS[order].toLowerCase(),
  };
}

export const ENTRANCES = {
  scramble: entrance("forward", "scramble"),
  typeIn: entrance("reverse", "typeIn"),
  reverseScramble: entrance("reverse", "scramble"),
  forwardTypeIn: entrance("forward", "typeIn"),
};
export type EntranceName = keyof typeof ENTRANCES;

export const STARTUP_CHOICES = {
  auto: { label: "Auto" },
  ...ENTRANCES,
  off: { label: "Off" },
};
export type StartupAnimation = keyof typeof STARTUP_CHOICES;

// [LAW:single-enforcer] Auto means the same thing in a saved moment,
// a preview and the first delivered ANSI frame.
export function entranceName(
  choice: StartupAnimation,
): EntranceName | undefined {
  if (choice === "off") return;
  return choice === "auto" ? "scramble" : choice;
}

// The destination says which side of a WebKit composition carries the
// lettering. A symmetric switch uses the same composition both ways.
export const DEFAULT_SWITCH = "letters";
export const SWITCHES = {
  letters: {
    label: "Letters",
    to: { ansi: "scrambleIn", webkit: "backspaceOut" },
  },
  shatter: {
    label: "Shatter & Assemble",
    to: { ansi: "shatter", webkit: "shatter" },
  },
} as const;
export const SWITCH_CHOICES = { ...SWITCHES, off: { label: "Off" } };
export type SwitchAnimation = keyof typeof SWITCH_CHOICES;

export function switchName(
  to: AnimationRenderer,
  choice: SwitchAnimation = DEFAULT_SWITCH,
) {
  if (choice === "off") return;
  return SWITCHES[choice].to[to];
}

// [LAW:locality-or-seam] Keep previously legal plugin state keys such
// as "startupAnimation" separate from the new picks in a session.
export const ANIMATION_KEYS = {
  startupAnimation: `${SETTINGS_NS}startupAnimation`,
  switchAnimation: `${SETTINGS_NS}switchAnimation`,
} as const;
