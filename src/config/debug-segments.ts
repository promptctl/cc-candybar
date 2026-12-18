import { mixSeed } from "../utils/seed.js";
import { SETTINGS_NS } from "./reserved-names.js";

export const DEBUG_ADDITION = 16;
export const DEBUG_MULTIPLIER = 4;

const SAMPLE_PREFIX = `${SETTINGS_NS}debugSample.`;

export const debugSampleName = (index: number): string => SAMPLE_PREFIX + index;

export const isDebugSample = (name: string): boolean =>
  name.startsWith(SAMPLE_PREFIX);

const WORDS = [
  "Mint",
  "Nougat",
  "Toffee",
  "Caramel",
  "Fudge",
  "Truffle",
  "Honeycomb",
  "Praline",
  "Taffy",
  "Cocoa",
  "Marshmallow",
  "Ganache",
  "Almond",
  "Hazelnut",
  "Wafer",
  "Butterscotch",
];

// [LAW:one-source-of-truth] The shared seed mixer makes the label a function
// of its index, so playback and later toggles preserve the same text.
export function debugSampleLabel(index: number): string {
  const first = WORDS[mixSeed(index * 2 + 1) % WORDS.length];
  const second = WORDS[mixSeed(index * 2 + 2) % WORDS.length];
  return `${first} ${second} ${index + 1}`;
}
