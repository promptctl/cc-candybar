import {
  beginRefit,
  emptyFit,
  finishRefit,
  fitCells,
  gestures,
  livePlacement,
  materialFrame,
  picture,
  pictureSurface,
  pointVelocity,
  Region,
  worldPoint,
  type CellGrid,
  type Face,
  type FitItem,
  type PlacedCluster,
  type TerminalFont,
  type TextSpan,
} from "@promptctl/candymotion";
import type { Body, ConnectionId } from "@promptctl/candymotion/rapier";
import { setup } from "./rapier-load.js";
import { result } from "./result.js";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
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

// View A: genuine fitted line refitted while held.
// View B: flat 2x2 m card at z=4 picked at desktop (156.25, 30) -> local (0.5, 0).
const viewA = Symbol("line view");
const viewB = Symbol("card view");
const lineFrame = Symbol("line material");
const cardFrame = Symbol("card material");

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
const grid6: CellGrid = {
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
const lineInitStart = beginRefit(emptyFit<PlacedCluster>());
const lineInit = finishRefit(
  lineInitStart,
  lineInitStart.request,
  fitLine(grid6),
  (v) => v,
);
check(lineInit.kind === "fitted", "initial line fit");
const wideBefore = lineInit.fit.placements[4]!;
const lineFace: Face<typeof lineFrame> = {
  representation: lineFrame,
  domain: "face",
  id: Symbol("line front"),
};
const tokenRegion = new Region(lineFrame, [corners(lineFrame, 0, 0, 16, 16)]);
const clipA = new Region(viewA, [corners(viewA, 0, 0, 200, 120)]);
const surfaceA = pictureSurface<typeof viewA, typeof lineFrame, symbol>(viewA);
function showLineAt(destX: number, destY: number) {
  const img = picture(
    viewA,
    { x: 0, y: 0, scale: 1 },
    clipA,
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
  check(surfaceA.complete(surfaceA.submit(img)), "line displayed");
}
showLineAt(wideBefore.destination.x, wideBefore.destination.y);
const hitA = surfaceA.pick({ x: 44, y: 12 });
check(
  hitA.kind === "surface" &&
    Math.abs(hitA.hit.local.x - 12) < 1e-12 &&
    Math.abs(hitA.hit.local.y - 12) < 1e-12,
  "I1 line hit at off-centre token local (12, 12)",
);

const cardFace: Face<typeof cardFrame> = {
  representation: cardFrame,
  domain: "face",
  id: Symbol("card front"),
};
const cardRegion = new Region(cardFrame, [corners(cardFrame, -1, -1, 2, 2)]);
const clipB = new Region(viewB, [corners(viewB, 0, 0, 200, 120)]);
const surfaceB = pictureSurface<typeof viewB, typeof cardFrame, symbol>(viewB);
const cardImg = picture(
  viewB,
  { x: 100, y: 0, scale: 2 },
  clipB,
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
check(surfaceB.complete(surfaceB.submit(cardImg)), "card displayed");
const hitB = surfaceB.pick({ x: 156.25, y: 30 });
check(
  hitB.kind === "surface" &&
    Math.abs(hitB.hit.local.x - 0.5) < 1e-12 &&
    Math.abs(hitB.hit.local.y) < 1e-12,
  "I1 card hit at off-centre material (0.5, 0)",
);

const bodies: readonly Body[] = [
  {
    id: Symbol("support"),
    x: 0,
    y: 0,
    shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.5 },
    motion: { kind: "fixed" },
  },
  {
    id: Symbol("line carrier"),
    x: 2,
    y: 0,
    shape: { kind: "box", halfWidth: 1, halfHeight: 1 },
    motion: { kind: "dynamic", density: 1, vx: 0, vy: 0, spin: 0 },
  },
  {
    id: Symbol("card carrier"),
    x: 4,
    y: 0,
    shape: { kind: "box", halfWidth: 1, halfHeight: 1 },
    motion: { kind: "dynamic", density: 1, vx: 3, vy: 0, spin: 2 },
  },
];
const { w, state, read } = setup(bodies);
const support = read().member(bodies[0]!.id)!;
const bodyA = read().member(bodies[1]!.id)!;
const bodyB = read().member(bodies[2]!.id)!;

// Attach physical grips at the exact off-centre material points returned by I1.
const frameA = materialFrame({ frame: lineFrame, x: 8, y: 8 }, 1 / 16);
const frameB = materialFrame({ frame: cardFrame, x: 0, y: 0 }, 1);
const endpointA = frameA.on(bodyA, hitA.hit.local);
const endpointB = frameB.on(bodyB, hitB.hit.local);
check(
  Math.abs(endpointA.x - 0.25) < 1e-12 &&
    Math.abs(endpointA.y - 0.25) < 1e-12 &&
    Math.abs(endpointB.x - 0.5) < 1e-12 &&
    Math.abs(endpointB.y) < 1e-12,
  "physical endpoints match off-centre I1 hits",
);
const worldA = worldPoint(read().get(bodyA)!, endpointA);
const worldB = worldPoint(read().get(bodyB)!, endpointB);
const keys = [Symbol("first grip"), Symbol("peer grip")] as const;
result(
  w.set(state, {
    kind: "pin",
    key: keys[0],
    a: { frame: { local: support }, x: worldA.x, y: worldA.y },
    b: endpointA,
    contacts: false,
  }),
);
result(
  w.set(state, {
    kind: "pin",
    key: keys[1],
    a: { frame: { local: support }, x: worldB.x, y: worldB.y },
    b: endpointB,
    contacts: false,
  }),
);
const first = read().connection(keys[0])!;
const peer = read().connection(keys[1])!;
check(
  first.kind === "pin" &&
    first.b.x === endpointA.x &&
    first.b.y === endpointA.y &&
    peer.kind === "pin" &&
    peer.b.x === 0.5 &&
    peer.b.y === 0,
  "accepted pins bind the actual off-centre endpoints, not body centres",
);

const input = gestures<typeof lineFrame | typeof cardFrame, ConnectionId>();
const gestureA = input.begin(viewA, 1, hitA.hit, first.id);
const gestureB = input.begin(viewB, 1, hitB.hit, peer.id);
check(gestureA && gestureB, "two independent off-centre grips");

// Check velocity at the actual accepted endpoint before rotating the card.
const poseBeforeTurn = read().get(bodyB)!;
const velBeforeTurn = pointVelocity(poseBeforeTurn, peer.b);
const centreBeforeTurn = pointVelocity(poseBeforeTurn, {
  frame: { local: bodyB },
  x: 0,
  y: 0,
});
check(
  Math.abs(velBeforeTurn.xPerSecond - 3) < 1e-6 &&
    Math.abs(velBeforeTurn.yPerSecond - 1) < 1e-6 &&
    Math.abs(centreBeforeTurn.xPerSecond - 3) < 1e-6 &&
    Math.abs(centreBeforeTurn.yPerSecond) < 1e-6,
  "before quarter-turn, accepted endpoint velocity is (3, 1) and centre is (3, 0)",
);

// Turn card B through 90° while refitting the line in view A.
result(w.set(state, { kind: "rotate", id: bodyB, angle: Math.PI / 2 }));
const refitStart = beginRefit(lineInit.fit);
const refitDone = finishRefit(
  refitStart,
  refitStart.request,
  fitLine({ ...grid6, columns: 5 }),
  (v) => v,
);
check(refitDone.kind === "fitted", "line refit during hold");
const wideAfter = livePlacement(refitDone.fit, wideBefore.identity);
check(
  wideAfter?.destination.x === 0 && wideAfter.destination.y === 16,
  "wide token moved to (0, 16)",
);
showLineAt(wideAfter.destination.x, wideAfter.destination.y);
const refittedHitA = surfaceA.pick({ x: 12, y: 28 });
check(
  refittedHitA.kind === "surface" &&
    Math.abs(input.anchor(gestureA)!.local.x - refittedHitA.hit.local.x) <
      1e-12 &&
    Math.abs(input.anchor(gestureA)!.local.y - refittedHitA.hit.local.y) <
      1e-12,
  "line gesture stays bound to its refitted material point",
);

const turnedPose = read().get(bodyB)!;
const acceptedPeer = read().connection(keys[1])!;
const heldPeerAnchor = input.anchor(gestureB)!;
check(
  heldPeerAnchor.local.frame === cardFrame &&
    acceptedPeer.kind === "pin" &&
    frameB.on(bodyB, heldPeerAnchor.local).x === acceptedPeer.b.x &&
    frameB.on(bodyB, heldPeerAnchor.local).y === acceptedPeer.b.y,
  "displayed material point and accepted grip endpoint agree after 90° turn",
);
const turnedWorldPoint = worldPoint(turnedPose, acceptedPeer.b);
check(
  Math.abs(turnedWorldPoint.x - turnedPose.x) < 1e-6 &&
    Math.abs(turnedWorldPoint.y - (turnedPose.y + 0.5)) < 1e-6,
  "after 90° turn, accepted endpoint sits 0.5 m above the card centre",
);

// End view A capture without an up event; veto physical disconnection once,
// confirm accepted grip persists while capture stays ended, then repair.
const ended = input.end(gestureA, "capture lost");
check(
  ended?.grip === first.id &&
    !ended.click &&
    !input.anchor(gestureA) &&
    input.anchor(gestureB),
  "capture loss ends only view A without click",
);
const veto = result(
  w.connect(
    [
      {
        role: "grip",
        accepts: (f: ReturnType<typeof read>) => !!f.connection(keys[0]),
      },
    ],
    { grip: state },
  ),
);
const releaseA = () => w.set(state, { kind: "release", id: ended.grip! });
check(
  !releaseA().accepted &&
    read().connection(keys[0]) === first &&
    !input.anchor(gestureA) &&
    input.anchor(gestureB),
  "veto retains old grip while capture stays ended",
);
result(w.withdraw(veto));
result(releaseA());
check(
  !read().connection(keys[0]) &&
    read().connection(keys[1]) === peer &&
    !input.anchor(gestureA) &&
    input.anchor(gestureB),
  "repair removes old grip without resurrecting capture",
);

// Release the peer grip and derive release velocity from the same accepted endpoint.
const releaseAnchor = input.anchor(gestureB)!;
check(releaseAnchor.local.frame === cardFrame, "peer release anchor frame");
const releaseEndpoint = frameB.on(bodyB, releaseAnchor.local);
check(
  releaseEndpoint.x === acceptedPeer.b.x &&
    releaseEndpoint.y === acceptedPeer.b.y,
  "release point agrees with accepted grip endpoint",
);
const beforeRelease = pointVelocity(read().get(bodyB)!, releaseEndpoint);
const beforeWorldVel = pointVelocity(
  read().get(bodyB)!,
  worldPoint(read().get(bodyB)!, releaseEndpoint),
);
const up = input.end(gestureB, "up");
check(up?.grip === peer.id && up.click && !input.anchor(gestureB), "peer up");
result(w.set(state, { kind: "release", id: up.grip }));
const poseAtRelease = read().get(bodyB)!;
const afterRelease = pointVelocity(poseAtRelease, releaseEndpoint);
const centreAtRelease = pointVelocity(poseAtRelease, {
  frame: { local: bodyB },
  x: 0,
  y: 0,
});
check(
  !read().connection(keys[1]) &&
    Math.abs(beforeRelease.xPerSecond - 2) < 1e-6 &&
    Math.abs(beforeRelease.yPerSecond) < 1e-6 &&
    Math.abs(beforeWorldVel.xPerSecond - beforeRelease.xPerSecond) < 1e-9 &&
    Math.abs(beforeWorldVel.yPerSecond - beforeRelease.yPerSecond) < 1e-9 &&
    afterRelease.xPerSecond === beforeRelease.xPerSecond &&
    afterRelease.yPerSecond === beforeRelease.yPerSecond &&
    Math.abs(centreAtRelease.xPerSecond - 3) < 1e-6 &&
    Math.abs(centreAtRelease.yPerSecond) < 1e-6,
  "release velocity at the accepted off-centre endpoint is (2, 0) while centre stays (3, 0)",
);

// Step one 10 ms tick after release: the released off-centre point moves at ~2 m/s,
// not 3 m/s like the body centre.
const pointAtRelease = worldPoint(poseAtRelease, releaseEndpoint);
result(w.time.advance(1));
const poseAfterStep = read().get(bodyB)!;
const pointAfterStep = worldPoint(poseAfterStep, releaseEndpoint);
const pointDx = pointAfterStep.x - pointAtRelease.x;
const centreDx = poseAfterStep.x - poseAtRelease.x;
check(
  Math.abs(pointDx - 0.02) < 1e-4 && Math.abs(centreDx - 0.03) < 1e-4,
  "released off-centre material point actually travels at 2 m/s while centre travels at 3 m/s",
);
result(w.dispose());
