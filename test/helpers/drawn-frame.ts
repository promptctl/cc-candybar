// A drawn Frame of the given lines of runs, as a test hands one to a lane.
import type { Frame } from "../../src/render/frame";

export const barOf = (
  ...lines: Array<Frame["rows"][number]["runs"]>
): Frame => ({
  depth: "truecolor",
  rows: lines.map((runs) => ({ kind: "bar", runs })),
  nextChange: Infinity,
  motion: "still",
  pending: [],
});
