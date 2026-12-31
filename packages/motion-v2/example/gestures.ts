import {
  beginRefit,
  cut,
  emptyFit,
  finishRefit,
  fitCells,
  gestures,
  livePlacement,
  mapCut,
  materialFrame,
  picture,
  pictureSurface,
  pointVelocity,
  Region,
  selectSurfacePoint,
  type CellGrid,
  type Face,
  type FitItem,
  type PlacedCluster,
  type SurfacePoint,
  type TerminalFont,
  type TextSpan,
} from "@promptctl/candymotion";
import { at, front, mark, plate, sheet } from "./plate.js";
import { support } from "./anchor.js";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
function expectError(run: () => unknown, message: string) {
  let failed = false;
  try {
    run();
  } catch (error) {
    failed = error instanceof RangeError;
  }
  check(failed, message);
}

const px = (value: number) => ({ unit: "px" as const, value });
const corners = <R extends symbol>(
  frame: R,
  x: number,
  y: number,
  w: number,
  h: number,
) => [
  { frame, x, y },
  { frame, x: x + w, y },
  { frame, x: x + w, y: y + h },
  { frame, x, y: y + h },
];

const viewCard = Symbol("card view");
const viewLine = Symbol("line view");
const viewRing = Symbol("ring view");
const cardFrame = Symbol("card material");
const lineFrame = Symbol("line material");

const cardFace: Face<typeof cardFrame> = {
  representation: cardFrame,
  domain: "face",
  id: Symbol("card front"),
};
const cardRegion = new Region(cardFrame, [corners(cardFrame, -1, -1, 2, 2)]);
const cardClip = new Region(viewCard, [corners(viewCard, 0, 0, 200, 120)]);
const cardSurface = pictureSurface<typeof viewCard, typeof cardFrame, symbol>(
  viewCard,
);
const cardPicture = picture(
  viewCard,
  { x: 100, y: 0, scale: 2 },
  cardClip,
  {
    eye: [0, 0, 0],
    viewport: { width: px(200), height: px(120), focalLength: px(100) },
  },
  [
    {
      face: cardFace,
      region: cardRegion,
      plane: {
        frame: cardFrame,
        origin: [0, 0, 4],
        u: [1, 0, 0],
        v: [0, 1, 0],
      },
      rule: { kind: "surface", action: undefined },
    },
  ],
);
check(cardSurface.complete(cardSurface.submit(cardPicture)), "card displayed");
const cardPick = cardSurface.pick({ x: 156.25, y: 30 });
check(
  cardPick.kind === "surface" &&
    Math.abs(cardPick.hit.local.x - 0.5) < 1e-12 &&
    Math.abs(cardPick.hit.local.y) < 1e-12,
  "I1 card hit lands at material (0.5, 0)",
);

// Fit a real terminal line in the second view, pick its wide token, then refit it.
const sources = Array.from({ length: 5 }, () => Symbol("token"));
const spans: readonly TextSpan[] = [
  { start: 0, end: 1, action: undefined },
  { start: 1, end: 3, action: Symbol("accent") },
  { start: 3, end: 4, action: Symbol("first A") },
  { start: 4, end: 5, action: Symbol("second A") },
  { start: 5, end: 6, action: Symbol("wide") },
];
const font: TerminalFont = {
  shape(_text, clusters) {
    return {
      requestedFont: "mono",
      ascent: 10,
      descent: 2,
      clusters: clusters.map((c) => ({
        start: c.start,
        end: c.end,
        font: c.text === "界" ? "cjk" : "mono",
        advance: c.text === "界" ? 16 : 8,
        patches:
          c.text === " "
            ? []
            : [
                {
                  artwork: c.text,
                  vertices: [
                    { x: 0, y: -9, u: 0, v: 0 },
                    { x: c.text === "界" ? 15 : 7, y: -9, u: 1, v: 0 },
                    { x: 0, y: 2, u: 0, v: 1 },
                  ] as const,
                },
              ],
      })),
    };
  },
};
const baseGrid: CellGrid = {
  columns: 6,
  width: 8,
  height: 16,
  baseline: 12,
  cells: (c) => (c.text === "界" ? 2 : 1),
};
function fitLine(grid: CellGrid): Array<FitItem<PlacedCluster>> {
  const layout = fitCells(" e\u0301AA界", spans, grid, font);
  return layout.clusters.map((ink, index) => ({
    source: sources[index]!,
    destination: { x: ink.column * grid.width, y: ink.row * grid.height },
    ink,
  }));
}
const lineStarted = beginRefit(emptyFit<PlacedCluster>());
const lineInitial = finishRefit(
  lineStarted,
  lineStarted.request,
  fitLine(baseGrid),
  (v) => v,
);
check(lineInitial.kind === "fitted", "initial line fit");
const wideBefore = lineInitial.fit.placements[4]!;
check(
  wideBefore.destination.x === 32 && wideBefore.destination.y === 0,
  "wide token starts at (32, 0)",
);
const lineFace: Face<typeof lineFrame> = {
  representation: lineFrame,
  domain: "face",
  id: Symbol("wide token face"),
};
const tokenRegion = new Region(lineFrame, [corners(lineFrame, 0, 0, 16, 16)]);
const lineClip = new Region(viewLine, [corners(viewLine, 0, 0, 200, 120)]);
const lineSurface = pictureSurface<typeof viewLine, typeof lineFrame, symbol>(
  viewLine,
);
function paintLineAt(destX: number, destY: number) {
  // 1 pixel per local unit at z=1 with focal=100, viewport 200x120 centred at (100, 60).
  const img = picture(
    viewLine,
    { x: 0, y: 0, scale: 1 },
    lineClip,
    {
      eye: [0, 0, 0],
      viewport: { width: px(200), height: px(120), focalLength: px(100) },
    },
    [
      {
        face: lineFace,
        region: tokenRegion,
        plane: {
          frame: lineFrame,
          origin: [destX - 100, 60 - destY, 100],
          u: [1, 0, 0],
          v: [0, -1, 0],
        },
        rule: { kind: "surface", action: undefined },
      },
    ],
  );
  check(lineSurface.complete(lineSurface.submit(img)), "line displayed");
}
paintLineAt(wideBefore.destination.x, wideBefore.destination.y);
const linePick = lineSurface.pick({ x: 38, y: 8 });
check(
  linePick.kind === "surface" &&
    Math.abs(linePick.hit.local.x - 6) < 1e-12 &&
    Math.abs(linePick.hit.local.y - 8) < 1e-12,
  "I1 line hit lands at token local (6, 8)",
);

// Two pointers in separate views can share pointer ID 1 without colliding.
type Space = typeof cardFrame | typeof lineFrame | typeof sheet;
const pointers = gestures<Space>();
const cardGesture = pointers.begin(viewCard, 1, cardPick.hit);
const lineGesture = pointers.begin(viewLine, 1, linePick.hit);
check(
  cardGesture && lineGesture && cardGesture !== lineGesture,
  "independent captures across views",
);
check(!pointers.begin(viewCard, 1, cardPick.hit), "duplicate capture refused");

// Invalid pointer IDs and views cannot acquire capture or read borrowed points.
let invalidReads = 0;
const untouchedPoint: SurfacePoint<typeof sheet> = {
  face: front,
  local: {
    frame: sheet,
    get x() {
      invalidReads++;
      return 0.5;
    },
    y: 2,
  },
};
for (const badPointer of [
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  1.25,
  Number.MAX_SAFE_INTEGER + 1,
]) {
  expectError(
    () => pointers.begin(viewCard, badPointer, untouchedPoint),
    `invalid pointer ${badPointer} rejected`,
  );
}
expectError(
  () => pointers.begin("not a view" as never, 2, untouchedPoint),
  "non-symbol view rejected",
);
check(invalidReads === 0, "invalid begin never reads borrowed anchor");
const zeroGesture = pointers.begin(viewCard, -0, cardPick.hit);
check(
  zeroGesture &&
    !pointers.begin(viewCard, 0, cardPick.hit) &&
    pointers.end(zeroGesture, "up")?.click,
  "-0 and 0 normalize to the same pointer ID",
);

// Turn the card 90° while refitting the line in the second view.
const cardMaterial = materialFrame({ frame: cardFrame, x: 0, y: 0 }, 1);
const beforePose = { x: 4, y: 3, angle: 0, vx: 3, vy: 0, spin: 2 };
const pickedCardLocal = pointers.anchor(cardGesture)!.local;
check(pickedCardLocal.frame === cardFrame, "card anchor frame");
const beforeWorld = cardMaterial.world(pickedCardLocal, beforePose);
const beforeVel = pointVelocity(beforePose, beforeWorld);
const beforeCentre = pointVelocity(beforePose, {
  frame: "world",
  x: beforePose.x,
  y: beforePose.y,
});
check(
  beforeVel.xPerSecond === 3 &&
    beforeVel.yPerSecond === 1 &&
    beforeCentre.xPerSecond === 3 &&
    beforeCentre.yPerSecond === 0,
  "picked offset velocity before quarter-turn is (3, 1) while centre is (3, 0)",
);

const afterPose = { x: 4, y: 3, angle: Math.PI / 2, vx: 3, vy: 0, spin: 2 };
const afterWorld = cardMaterial.world(pickedCardLocal, afterPose);
const afterVel = pointVelocity(afterPose, afterWorld);
const afterCentre = pointVelocity(afterPose, {
  frame: "world",
  x: afterPose.x,
  y: afterPose.y,
});
check(
  Math.abs(afterWorld.x - 4) < 1e-12 &&
    Math.abs(afterWorld.y - 3.5) < 1e-12 &&
    afterVel.xPerSecond === 2 &&
    afterVel.yPerSecond === 0 &&
    afterCentre.xPerSecond === 3 &&
    afterCentre.yPerSecond === 0,
  "after 90° turn, picked offset is 0.5 m above centre with velocity (2, 0)",
);

// Refit the line in the second view to 5 columns; the wide token moves to (0, 16).
const refitStart = beginRefit(lineInitial.fit);
const refitDone = finishRefit(
  refitStart,
  refitStart.request,
  fitLine({ ...baseGrid, columns: 5 }),
  (v) => v,
);
check(refitDone.kind === "fitted", "refit to 5 columns");
const wideAfter = livePlacement(refitDone.fit, wideBefore.identity);
check(
  wideAfter?.destination.x === 0 && wideAfter.destination.y === 16,
  "wide token refit moved destination to (0, 16)",
);
paintLineAt(wideAfter.destination.x, wideAfter.destination.y);
const refittedLinePick = lineSurface.pick({ x: 6, y: 24 });
check(
  refittedLinePick.kind === "surface" &&
    Math.abs(
      pointers.anchor(lineGesture)!.local.x - refittedLinePick.hit.local.x,
    ) < 1e-12 &&
    Math.abs(
      pointers.anchor(lineGesture)!.local.y - refittedLinePick.hit.local.y,
    ) < 1e-12,
  "held line gesture stays attached to the refitted token material point",
);

// Cut through (2, 0.5) in the T1 ring from an I1 pick: named side succeeds,
// missing side cancels, and reversed list order preserves the named side.
const ringClip = new Region(viewRing, [corners(viewRing, 0, 0, 200, 200)]);
const ringSurface = pictureSurface<typeof viewRing, typeof sheet, symbol>(
  viewRing,
);
const ringImg = picture(
  viewRing,
  { x: 0, y: 0, scale: 1 },
  ringClip,
  {
    eye: [0, 0, 0],
    viewport: { width: px(200), height: px(200), focalLength: px(100) },
  },
  [
    {
      face: front,
      region: plate,
      plane: {
        frame: sheet,
        origin: [-2, -0.5, 4],
        u: [1, 0, 0],
        v: [0, 1, 0],
      },
      rule: { kind: "surface", action: undefined },
    },
  ],
);
check(ringSurface.complete(ringSurface.submit(ringImg)), "ring displayed");
const ringPick = ringSurface.pick({ x: 100, y: 100 });
check(ringPick.kind === "surface", "I1 hit at ring seam (2, 0.5)");
const mapping = mapCut(front, sheet, cut(plate, at(2, 0), at(2, 4)));
const seam = mapping.survivors(ringPick.hit);
check(seam.kind === "shared", "cut through (2, 0.5) yields two seam sides");
const chosenSide = mapping.pieces[0]!.front.id;

const ringForward = pointers.begin(viewRing, 2, ringPick.hit);
check(ringForward, "ring capture forward");
const reboundForward = pointers.rebind(
  ringForward,
  (anchor) => mapping.survivors(anchor as SurfacePoint<typeof sheet>),
  chosenSide,
);
check(
  reboundForward &&
    "face" in reboundForward &&
    reboundForward.face.id === chosenSide,
  "named side rebind",
);
const ringReverse = pointers.begin(viewRing, 3, ringPick.hit);
check(ringReverse, "ring capture reversed");
const reboundReverse = pointers.rebind(
  ringReverse,
  (anchor) => {
    const m = mapping.survivors(anchor as SurfacePoint<typeof sheet>);
    return m.kind === "shared"
      ? {
          kind: "shared",
          choices: [m.choices[1], m.choices[0], ...m.choices.slice(2)],
        }
      : m;
  },
  chosenSide,
);
check(
  reboundReverse &&
    "face" in reboundReverse &&
    reboundReverse.face.id === chosenSide &&
    reboundForward.local.x === reboundReverse.local.x &&
    reboundForward.local.y === reboundReverse.local.y,
  "reversed seam choices resolve to the exact same anchor",
);
const noSideGesture = pointers.begin(viewRing, 4, ringPick.hit);
check(noSideGesture, "unnamed seam capture");
const noSideEnd = pointers.rebind(noSideGesture, (anchor) =>
  mapping.survivors(anchor as SurfacePoint<typeof sheet>),
);
check(
  noSideEnd &&
    "reason" in noSideEnd &&
    noSideEnd.reason === "unmapped" &&
    !noSideEnd.click &&
    !pointers.anchor(noSideGesture) &&
    pointers.anchor(cardGesture) &&
    pointers.anchor(lineGesture),
  "unnamed seam cancels without click or harming peer captures",
);

// Ambiguous local marks on ONE named face cannot resolve by list order.
for (const [firstMark, secondMark] of [
  [mark(0, 0.5), mark(0.5, 0)],
  [mark(0.5, 0), mark(0, 0.5)],
] as const) {
  const ambiguous = pointers.begin(viewRing, 5, ringPick.hit);
  check(ambiguous, "ambiguous probe capture");
  const ended = pointers.rebind(
    ambiguous,
    () => ({ kind: "shared", choices: [firstMark, secondMark] }),
    front.id,
  );
  check(
    ended &&
      "reason" in ended &&
      ended.reason === "unmapped" &&
      !ended.click &&
      !pointers.anchor(ambiguous) &&
      pointers.anchor(cardGesture) &&
      pointers.anchor(lineGesture),
    "two distinct local marks on one named face cancel in both orders",
  );
  // The same canonical selection rule rejects ambiguous choices in support() too.
  const heldSupport = support(
    ringPick.hit,
    { survivors: () => ({ kind: "shared", choices: [firstMark, secondMark] }) },
    front,
  );
  check(
    !heldSupport.split &&
      selectSurfacePoint(
        { kind: "shared", choices: [firstMark, secondMark] },
        front,
      ) === undefined,
    "shared selection rejects ambiguous local marks across all consumers",
  );
}

// Same face ID across two representations is ambiguous by symbol alone,
// and uniquely resolved when the caller supplies the identified Face.
const sharedFaceId = Symbol("shared face id");
const faceOnCard: Face<typeof cardFrame> = {
  representation: cardFrame,
  domain: "face",
  id: sharedFaceId,
};
const faceOnLine: Face<typeof lineFrame> = {
  representation: lineFrame,
  domain: "face",
  id: sharedFaceId,
};
const crossRepChoices = [
  { face: faceOnCard, local: { frame: cardFrame, x: 0.5, y: 0 } },
  { face: faceOnLine, local: { frame: lineFrame, x: 6, y: 8 } },
] as const;
const bySymbolOnly = pointers.begin(viewRing, 14, ringPick.hit);
check(bySymbolOnly, "cross-rep symbol capture");
const crossRepCancelled = pointers.rebind(
  bySymbolOnly,
  () => ({ kind: "shared", choices: crossRepChoices }),
  sharedFaceId,
);
check(
  crossRepCancelled &&
    "reason" in crossRepCancelled &&
    crossRepCancelled.reason === "unmapped" &&
    !crossRepCancelled.click,
  "symbol alone cancels when two representations share a face id",
);
let activeSideFace: Face<typeof cardFrame | typeof lineFrame> = faceOnCard;
const borrowedSideFace: Face<typeof cardFrame | typeof lineFrame> = {
  get representation() {
    return activeSideFace.representation;
  },
  domain: "face",
  get id() {
    return activeSideFace.id;
  },
} as Face<typeof cardFrame | typeof lineFrame>;
const byFaceChoice = pointers.begin(viewRing, 15, ringPick.hit);
check(byFaceChoice, "cross-rep face capture");
const crossRepResolved = pointers.rebind(
  byFaceChoice,
  () => {
    activeSideFace = faceOnLine;
    return { kind: "shared", choices: crossRepChoices };
  },
  borrowedSideFace,
);
check(
  crossRepResolved &&
    "face" in crossRepResolved &&
    crossRepResolved.face.representation === cardFrame &&
    crossRepResolved.local.x === 0.5,
  "borrowed Face choice is captured before resolve and disambiguates representation",
);
check(pointers.end(byFaceChoice, "up")?.click, "cleanup face choice gesture");

// A single borrowed selection must be read once and stay on the chosen face.
const otherFace: Face<typeof sheet> = {
  representation: sheet,
  domain: "face",
  id: Symbol("other face"),
};
let faceReads = 0;
const borrowedSelection: SurfacePoint<typeof sheet> = {
  get face() {
    faceReads++;
    return faceReads === 1 ? front : otherFace;
  },
  local: at(0.5, 2),
};
const borrowedGesture = pointers.begin(viewRing, 6, ringPick.hit);
check(borrowedGesture, "borrowed selection capture");
const stableAnchor = pointers.rebind(
  borrowedGesture,
  () => ({
    kind: "shared",
    choices: [borrowedSelection, { face: otherFace, local: at(3.5, 2) }],
  }),
  front.id,
);
check(
  faceReads === 1 &&
    stableAnchor &&
    "face" in stableAnchor &&
    stableAnchor.face.id === front.id &&
    stableAnchor.local.x === 0.5 &&
    stableAnchor.local.y === 2 &&
    Object.isFrozen(stableAnchor) &&
    Object.isFrozen(stableAnchor.face) &&
    Object.isFrozen(stableAnchor.local),
  "borrowed face getter is read once and stays on the selected face",
);

// A reused cursor across shared choices cannot overwrite the captured selection.
const cursor = { face: front, local: at(0.25, 0.75) };
const cursorChoices = {
  *[Symbol.iterator]() {
    cursor.face = front;
    cursor.local = at(0.25, 0.75);
    yield cursor;
    cursor.face = otherFace;
    cursor.local = at(9, 9);
    yield cursor;
  },
} as unknown as readonly [
  SurfacePoint<typeof sheet>,
  SurfacePoint<typeof sheet>,
];
const cursorGesture = pointers.begin(viewRing, 7, ringPick.hit);
check(cursorGesture, "cursor capture");
const cursorAnchor = pointers.rebind(
  cursorGesture,
  () => ({ kind: "shared", choices: cursorChoices }),
  front.id,
);
check(
  cursorAnchor &&
    "face" in cursorAnchor &&
    cursorAnchor.face.id === front.id &&
    cursorAnchor.local.x === 0.25 &&
    cursorAnchor.local.y === 0.75,
  "borrowed iterator cursor captured before advancing",
);

// Capture loss ends only the affected gesture without a click; peer survives.
const lost = pointers.end(lineGesture, "capture lost");
check(
  lost &&
    !lost.click &&
    !pointers.anchor(lineGesture) &&
    pointers.anchor(cardGesture),
  "capture loss ends only line gesture",
);
check(pointers.end(cardGesture, "up")?.click, "card peer still clicks on up");

// Clean up remaining ring gestures.
check(
  pointers.removeView(viewRing).length === 4,
  "removeView ends all ring gestures",
);

// Visual-only annotation editor: drags two handles with no mechanical grip,
// removes one view and cancels only its gesture.
const annotations = gestures<typeof sheet>();
const one = annotations.begin(viewCard, 1, mark(0.5, 2));
const two = annotations.begin(viewLine, 1, mark(3.5, 2));
check(
  one && two && annotations.moved(one) && annotations.moved(two),
  "annotation drags",
);
const removed = annotations.removeView(viewCard);
check(
  removed.length === 1 &&
    !removed[0]!.click &&
    removed[0]!.grip === undefined &&
    annotations.anchor(two) &&
    !annotations.anchor(one),
  "independent annotation cancellation",
);
check(annotations.end(two, "up")?.click === false, "drag is not a click");

// Reentrancy: ending capture during lookup or borrowed reads cannot revive it.
const interrupted = pointers.begin(viewCard, 9, mark(0.5, 2));
check(interrupted, "interrupted capture");
const attempt = pointers.rebind(interrupted, (anchor) => {
  pointers.end(interrupted, "capture lost");
  return { kind: "unique", value: anchor };
});
check(!attempt && !pointers.anchor(interrupted), "no resurrected gesture");

const duringUniqueRead = pointers.begin(viewCard, 11, mark(0.5, 2));
check(duringUniqueRead, "capture before borrowed unique read");
const borrowedUnique: SurfacePoint<typeof sheet> = {
  face: front,
  local: {
    frame: sheet,
    get x() {
      pointers.end(duringUniqueRead, "capture lost");
      return 0.5;
    },
    y: 2,
  },
};
check(
  !pointers.rebind(duringUniqueRead, () => ({
    kind: "unique",
    value: borrowedUnique,
  })) &&
    !pointers.anchor(duringUniqueRead) &&
    !pointers.end(duringUniqueRead, "up"),
  "borrowed unique read cannot revive capture",
);

const duringSharedRead = pointers.begin(viewCard, 12, mark(0.5, 2));
check(duringSharedRead, "capture before borrowed shared read");
const borrowedShared: SurfacePoint<typeof sheet> = {
  face: front,
  local: {
    frame: sheet,
    get x() {
      pointers.end(duringSharedRead, "capture lost");
      return 0.5;
    },
    y: 2,
  },
};
check(
  !pointers.rebind(
    duringSharedRead,
    () => ({
      kind: "shared",
      choices: [borrowedShared, { face: otherFace, local: at(3.5, 2) }],
    }),
    front.id,
  ) &&
    !pointers.anchor(duringSharedRead) &&
    !pointers.end(duringSharedRead, "up"),
  "borrowed shared read cannot revive capture",
);

let nested: symbol | undefined;
const competing: SurfacePoint<typeof sheet> = {
  face: front,
  local: {
    frame: sheet,
    get x() {
      nested = pointers.begin(viewCard, 13, mark(0.5, 2));
      return 0.5;
    },
    y: 2,
  },
};
check(
  !pointers.begin(viewCard, 13, competing) &&
    nested &&
    pointers.end(nested, "up")?.click,
  "one capture per view and pointer even during borrowed reads",
);
