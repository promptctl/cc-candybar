import { firstExit, materialFrame, type Point } from "@promptctl/candymotion";
import { hollowPane, packedRegion } from "./glasswing-pane.js";

export const pairs = [
  { key: "stripe", label: "Open pane and stripe" },
  { key: "contained", label: "A stripe wholly inside glass" },
  { key: "touch", label: "Edges touching" },
  { key: "corner", label: "Corners touching" },
  { key: "gap", label: "A gap between the panes" },
  { key: "slant", label: "A slanted edge" },
  { key: "holes", label: "Panes with overlapping openings" },
  { key: "adjacent", label: "Panes joined along an edge" },
] as const;

type PairName = (typeof pairs)[number]["key"];

export function rectangle(x: number, y: number, r: number, t: number) {
  return [x, y, r, y, r, t, x, t];
}

export function panePair<R extends symbol>(
  frame: R,
  name: PairName,
  { reverse = false, offset = 0, turn = false } = {},
) {
  const placement = materialFrame({ frame, x: offset, y: -offset }, 1);
  function at(x: number, y: number) {
    return placement.material(placement.local(turn ? -y : x, turn ? x : y));
  }
  function local(point: Point<R>) {
    const { x, y } = placement.metres(point);
    return turn ? { x: y, y: -x } : { x, y };
  }
  const make = (...contours: ReadonlyArray<readonly number[]>) =>
    packedRegion(frame, at, contours, reverse);
  const left =
    name === "slant"
      ? make(rectangle(0, 0, 5, 4))
      : name === "adjacent"
        ? make(rectangle(0, 0, 2, 2))
        : hollowPane(frame, at, reverse);
  switch (name) {
    case "holes":
      return {
        left,
        right: make(rectangle(0, 0, 4, 4), rectangle(2, 1, 3.5, 3)),
        mark: at(2.5, 1),
        local,
      };
    case "adjacent":
      return {
        left,
        right: make(rectangle(2, 0, 4, 2)),
        mark: at(2, 1),
        local,
      };

    case "stripe":
      return {
        left,
        right: make(rectangle(2, 1.5, 5, 2.5)),
        mark: at(3, 2),
        local,
      };
    case "contained":
      return {
        left,
        right: make(rectangle(0.125, 0.5, 0.875, 1.5)),
        mark: at(0.125, 1),
        local,
      };
    case "touch":
      return {
        left,
        right: make(rectangle(4, 1, 5, 2)),
        mark: at(4, 1.5),
        local,
      };
    case "corner":
      return {
        left,
        right: make(rectangle(4, 4, 5, 5)),
        mark: at(4, 4),
        local,
      };
    case "gap":
      return {
        left,
        right: make(rectangle(4.25, 1, 5, 2)),
        mark: at(4.125, 1.5),
        local,
      };
    case "slant": {
      const right = make([1, -1, 3, 5, 6, -1]);
      const direction = turn ? ([0, -1] as const) : ([-1, 0] as const);
      return {
        left,
        right,
        mark: firstExit(right, at(3, 0), direction, 3)!.point,
        local,
      };
    }
  }
}
