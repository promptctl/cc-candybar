import { draws, seedByCodePoint, seedIndex } from "../utils/seed.js";

// These orders also define how a seed maps onto the two palettes.
export const exitStyles = [
  "shatter",
  "burn",
  "teleport",
  "smoke",
  "scan",
  "scramble",
] as const;
export const entryStyles = [
  "assemble",
  "smoke",
  "teleport",
  "scan",
  "scramble",
  "burn",
] as const;
type Selection = "auto" | "random";
export type ExitStyle = (typeof exitStyles)[number] | Selection;
export type EntryStyle = (typeof entryStyles)[number] | Selection;
export interface ShatterStyle {
  exit: ExitStyle;
  entry: EntryStyle;
  scramble?: boolean;
  exitScramble?: boolean;
}

export type SurfaceStyle = (typeof exitStyles)[number] &
  (typeof entryStyles)[number];

export function palette<
  E extends (typeof exitStyles | typeof entryStyles)[number],
>(
  pool: readonly E[],
  choice: E | Selection,
  seed: number,
  phase: "exit" | "entry",
) {
  const key = seedByCodePoint(seed, phase + "/effect/0");
  if (choice === "random") {
    return (index: number) =>
      pool[seedIndex(seedByCodePoint(key, "/0/" + index), pool.length)]!;
  }
  const pick = choice === "auto" ? pool[seedIndex(key, pool.length)]! : choice;
  return () => pick;
}

// Draw without replacement on the live menu. Each side has its own order,
// and one pass in each round mixes styles across the fitted controls.
export function menuStyle(seed: number, turn: number): ShatterStyle {
  function pick<E extends string>(styles: readonly E[], side: string) {
    const total = styles.length + 1;
    const round = Math.floor(turn / total);
    const position = turn % total;
    if (position === styles.length) return "random" as const;
    const draw = draws(seedByCodePoint(seed, side + "/" + round));
    return [...styles].sort((a, b) => draw(a) - draw(b))[position]!;
  }
  return { exit: pick(exitStyles, "exit"), entry: pick(entryStyles, "entry") };
}
