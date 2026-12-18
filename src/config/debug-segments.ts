import { isEditNamespaced, SETTINGS_NS } from "./reserved-names.js";

export const DEBUG_ADDITION = 16;
export const DEBUG_MULTIPLIER = 4;

const SAMPLE_PREFIX = `${SETTINGS_NS}debugSample.`;

export const debugSampleName = (index: number): string => SAMPLE_PREFIX + index;

export function debugSampleIndex(name: string): number | undefined {
  if (!name.startsWith(SAMPLE_PREFIX)) return undefined;
  return Number(name.slice(SAMPLE_PREFIX.length));
}

// [LAW:one-source-of-truth] The preview counts content placements, excluding
// the settings door and editing controls that must remain unique.
export function isDebugContent(name: string): boolean {
  return !isEditNamespaced(name) && !name.startsWith(SETTINGS_NS);
}

export function debugExtra(
  count: number,
  add: boolean,
  multiply: boolean,
): number {
  return (
    (count + (add ? DEBUG_ADDITION : 0)) * (multiply ? DEBUG_MULTIPLIER : 1) -
    count
  );
}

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

// [LAW:no-ambient-temporal-coupling] A sample's label is stable across frames
// and toggles. Its index seeds the draw, so playback never rerolls the text.
export function debugSampleLabel(index: number): string {
  const hash = (n: number) => {
    let x = n | 0;
    x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
    x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
    return (x ^ (x >>> 16)) >>> 0;
  };
  return `${WORDS[hash(index * 2 + 1) % WORDS.length]} ${WORDS[hash(index * 2 + 2) % WORDS.length]} ${index + 1}`;
}
