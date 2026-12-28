import { draws, seedByCodePoint, seedIndex } from "../../../src/utils/seed";
import type { Site } from "../../../src/render/shatter/matter";

const patterns = {
  rows: { label: "Row by row", hint: "Go left to right on each row, starting at the top." },
  zigzag: { label: "Zigzag", hint: "Start at the top left and reverse direction on every row." },
  left: { label: "Left to right", hint: "Sweep right across all rows, starting at the left edge." },
  right: { label: "Right to left", hint: "Sweep left across all rows, starting at the right edge." },
  center: { label: "Center out", hint: "Start in the middle and move toward both edges across all rows." },
  outside: { label: "Outside in", hint: "Start at the outer edges and move toward the middle across all rows." },
};
const directions = Object.keys(patterns) as (keyof typeof patterns)[];
export const orders = {
  auto: { label: "Auto", hint: "Pick a directional pattern each pass." },
  ...patterns,
  random: { label: "Random", hint: "Shuffle the segments using the current seed. Each effect gets its own order." },
};
export type Order = keyof typeof orders;

type Phase = "exit" | "enter";

// Only advancing a pass or changing its seed can reroll Auto. Each phase
// gets its own draw, independent of stagger and the number of segments.
export function resolveOrder(order: Order, seed: number, phase: Phase, pass: number) {
  if (order !== "auto") return order;
  const pick = seedIndex(seedByCodePoint(seed, phase + "/auto/" + pass), directions.length);
  return directions[pick]!;
}

export function parseOrder(value: unknown): Order {
  if (typeof value !== "string" || !Object.hasOwn(orders, value)) throw Error("Unknown segment order.");
  return value as Order;
}

// Sort positions, leaving the fitted artwork, physics and letter indices aligned.
export function segmentOrder(sites: readonly Site[], order: Exclude<Order, "auto">,
  seed: number, phase: Phase) {
  const rows = [...new Set(sites.map(({ center }) => center.y))].sort((a, b) => a - b);
  const random = draws(seed);
  const positions = sites.map(({ center: { x, y } }, index) => {
    const row = rows.indexOf(y);
    switch (order) {
      case "rows": return { index, primary: row, secondary: x };
      case "zigzag": return { index, primary: row, secondary: row % 2 ? -x : x };
      case "left": return { index, primary: x, secondary: row };
      case "right": return { index, primary: -x, secondary: row };
      case "center": return { index, primary: Math.abs(x), secondary: row };
      case "outside": return { index, primary: -Math.abs(x), secondary: row };
      case "random": return { index, primary: random(phase + "/order/" + index), secondary: row };
    }
  });
  positions.sort((a, b) => a.primary - b.primary || a.secondary - b.secondary);
  return positions.map(({ index }) => index);
}
