import { firstExit, materialFrame, type Point } from "@promptctl/candymotion";
import { hollowPane, packedRegion } from "./glasswing-pane.js";

type Axes = readonly [x: number, y: number];

interface PaneDesign {
  readonly key: string;
  readonly label: string;
  readonly left?: ReadonlyArray<readonly number[]>;
  readonly right: ReadonlyArray<readonly number[]>;
  readonly otherMarks?: ReadonlyArray<{
    readonly label: string;
    readonly at: Axes;
  }>;
  readonly mark:
    | { readonly kind: "point"; readonly at: Axes }
    | {
        readonly kind: "exit";
        readonly from: Axes;
        readonly direction: Axes;
        readonly reach: number;
      };
}

function rectangle(x: number, y: number, r: number, t: number) {
  return [x, y, r, y, r, t, x, t];
}

function probe(x: number, y: number) {
  return { kind: "point", at: [x, y] } as const;
}

const squarePane = rectangle(0, 0, 4, 4);
const diamond = (y: number) => [2, y, 3, 1 + y, 2, 2 + y, 1, 1 + y];

// Each design provides its own two outlines and the exact mark to inspect.
// The pane chooser and world-free witnesses read these same declarations.
export const pairs = [
  {
    key: "stripe",
    label: "Open pane and stripe",
    right: [rectangle(2, 1.5, 5, 2.5)],
    mark: probe(3, 2),
    otherMarks: [
      { label: "Original opening wall", at: [3, 1.25] },
      { label: "New cutter wall", at: [3.5, 1.5] },
    ],
  },
  {
    key: "contained",
    label: "A stripe wholly inside glass",
    right: [rectangle(0.125, 0.5, 0.875, 1.5)],
    mark: probe(0.125, 1),
  },
  {
    key: "touch",
    label: "Edges touching",
    right: [rectangle(4, 1, 5, 2)],
    mark: probe(4, 1.5),
  },
  {
    key: "corner",
    label: "Corners touching",
    right: [rectangle(4, 4, 5, 5)],
    mark: probe(4, 4),
  },
  {
    key: "gap",
    label: "A gap between the panes",
    right: [rectangle(4.25, 1, 5, 2)],
    mark: probe(4.125, 1.5),
  },
  {
    key: "slant",
    label: "A slanted edge",
    left: [rectangle(0, 0, 5, 4)],
    right: [[1, -1, 3, 5, 6, -1]],
    mark: { kind: "exit", from: [3, 0], direction: [-1, 0], reach: 3 },
  },
  {
    key: "holes",
    label: "Panes with overlapping openings",
    right: [rectangle(0, 0, 4, 4), rectangle(2, 1, 3.5, 3)],
    mark: probe(2.5, 1),
  },
  {
    key: "adjacent",
    label: "Panes joined along an edge",
    left: [rectangle(0, 0, 2, 2)],
    right: [rectangle(2, 0, 4, 2)],
    mark: probe(2, 1),
  },
  {
    key: "pinch",
    label: "Diamond touching the pane",
    left: [squarePane],
    right: [diamond(0)],
    mark: probe(2, 0),
  },
  {
    key: "inward",
    label: "Diamond moved inward",
    left: [squarePane],
    right: [diamond(0.25)],
    mark: probe(2, 0.25),
  },
] as const satisfies readonly PaneDesign[];

type PairName = (typeof pairs)[number]["key"];

export function panePair<R extends symbol>(
  frame: R,
  name: PairName,
  { reverse = false, offset = 0, turn = false } = {},
) {
  const design: PaneDesign = pairs.find((pair) => pair.key === name)!;
  const placement = materialFrame({ frame, x: offset, y: -offset }, 1);
  function turned(x: number, y: number): Axes {
    return turn ? [-y, x] : [x, y];
  }
  function at(x: number, y: number) {
    return placement.material(placement.local(...turned(x, y)));
  }
  function local(point: Point<R>) {
    const { x, y } = placement.metres(point);
    return turn ? { x: y, y: -x } : { x, y };
  }
  const left = design.left
    ? packedRegion(frame, at, design.left, reverse)
    : hollowPane(frame, at, reverse);
  const right = packedRegion(frame, at, design.right, reverse);
  const mark = design.mark;
  const location =
    mark.kind === "point"
      ? at(...mark.at)
      : firstExit(
          right,
          at(...mark.from),
          turned(...mark.direction),
          mark.reach,
        )!.point;
  return {
    left,
    right,
    local,
    at,
    mark: location,
    marks: [
      { label: "Design mark", at: location },
      ...(design.otherMarks ?? []).map((probe) => ({
        label: probe.label,
        at: at(...probe.at),
      })),
    ],
  };
}
