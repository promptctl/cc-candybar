import { seedByCodePoint, seedIndex } from "../../utils/seed.js";
import type { Section } from "../sections.js";

export const defaultScramble = { seconds: 0.9, rate: 60, hold: 0 };
export type Lettering = typeof defaultScramble;

export interface InkFrame {
  readonly draw: number;
  readonly resolved: number;
}

// [LAW:no-ambient-temporal-coupling] Draws start in flight. Only a landed
// segment can resolve. A tick-based host supplies its quantized deadline.
export function scrambleFrame(
  elapsed: number,
  seatedFor: number | undefined,
  { seconds, rate, hold } = defaultScramble,
  finished = seatedFor !== undefined && seatedFor >= hold + seconds,
): InkFrame | undefined {
  if (finished) return undefined;
  if (seatedFor === undefined || seatedFor <= hold || !seconds)
    return { draw: Math.floor(rate * elapsed), resolved: 0 };
  // Integrate the falling change rate from the start of resolution. Seeking
  // directly to a draw and advancing frame by frame visit the same letters.
  const p = Math.min(1, (seatedFor - hold) / seconds);
  const cubic = 1 - (1 - p) ** 3;
  return {
    draw: Math.floor(rate * (elapsed + seconds * 0.9 * (cubic / 3 - p))),
    resolved: p + 0.75 * (cubic - p),
  };
}

const alphabet =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789#$%&*+<=>?@";

export function letters(section: Section, seed: number) {
  // [LAW:decomposition] RichJS ties flicker to its transition clock.
  // Sample by draw number instead, keeping the fitted width of wide glyphs.
  let length = 0;
  const glyphs = section.glyphs
    .filter((g) => g.part?.kind !== "join")
    .map((g) => {
      const keys = Array.from({ length: g.to - g.from }, (_, i) =>
        seedByCodePoint(seed, g.row + ":" + (g.from + i)),
      );
      return { ...g, keys, order: g.ink ? ++length : 0 };
    });
  return {
    glyphs,
    at(frame?: InkFrame) {
      if (!frame) return glyphs.map((g) => g.text);
      // Order zero is whitespace, including during negative anticipation.
      const settled = Math.max(0, Math.floor(length * frame.resolved));
      return glyphs.map(({ order, text, keys }) =>
        order <= settled
          ? text
          : keys
              .map(
                (key) => alphabet[seedIndex(key + frame.draw, alphabet.length)],
              )
              .join(""),
      );
    },
  };
}
