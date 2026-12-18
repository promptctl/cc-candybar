import { draws } from "../utils/seed.js";

export const ABOUT_BUTTON = "􀅴";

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

// [LAW:no-ambient-temporal-coupling] Both words stay put through a replay
// or resize, independently of how many samples another preset asks for.
export function debugSampleLabel(index: number): string {
  const draw = draws(index);
  const word = (key: string) => WORDS[Math.floor(draw(key) * WORDS.length)];
  return `${word("first")} ${word("second")} ${index + 1}`;
}
