import { cssColors } from "../../src/render/picture";

// [LAW:behavior-not-structure] The colours a span is given, whether React
// fits it or a sampled paint repaints it: the run's own colours, reverse
// video swapping them, and the host's defaults standing in for either.

const run = (colors: { fg?: string; bg?: string }, attrs: ("reverse" | "bold")[] = []) =>
  ({ text: "x", clickable: false, attrs, ...colors });

test("a run shows its ink on its background, and clears any earlier background", () => {
  expect(cssColors(run({ fg: "#fff", bg: "#335" }))).toEqual({ color: "#fff", backgroundColor: "#335" });
  expect(cssColors(run({ fg: "#fff" }))).toEqual({ color: "#fff", backgroundColor: "transparent" });
  expect(cssColors(run({}, ["bold"]))).toEqual({ color: "CanvasText", backgroundColor: "transparent" });
});

test("reverse video swaps the colours, the host's defaults included", () => {
  expect(cssColors(run({ fg: "#fff", bg: "#335" }, ["reverse"]))).toEqual({ color: "#335", backgroundColor: "#fff" });
  // A powerline cap: the arrow is the segment's colour on the terminal's ground.
  expect(cssColors(run({ fg: "#d66e90" }, ["reverse"]))).toEqual({ color: "Canvas", backgroundColor: "#d66e90" });
  expect(cssColors(run({}, ["reverse"]))).toEqual({ color: "Canvas", backgroundColor: "CanvasText" });
});
