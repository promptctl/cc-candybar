import {
  gestures,
  materialFrame,
  pointVelocity,
  worldPoint,
} from "@promptctl/candymotion";
import type { Body, ConnectionId } from "@promptctl/candymotion/rapier";
import { createCardView, createLineView } from "./gesture-scene.js";
import { setup } from "./rapier-load.js";
import { result } from "./result.js";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}

// View A: genuine fitted line refitted while held.
// View B: flat 2x2 m card at z=4 picked at desktop (156.25, 30) -> local (0.5, 0).
const viewA = Symbol("line view");
const viewB = Symbol("card view");
const lineFrame = Symbol("line material");
const cardFrame = Symbol("card material");

const lineView = createLineView(viewA, lineFrame);
const hitA = lineView.surface.pick({ x: 44, y: 12 });
check(
  hitA.kind === "surface" &&
    Math.abs(hitA.hit.local.x - 12) < 1e-12 &&
    Math.abs(hitA.hit.local.y - 12) < 1e-12,
  "I1 line hit at off-centre token local (12, 12)",
);

const cardView = createCardView(viewB, cardFrame);
const hitB = cardView.surface.pick({ x: 156.25, y: 30 });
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
const wideAfter = lineView.refitTo(5);
check(wideAfter?.x === 0 && wideAfter.y === 16, "wide token moved to (0, 16)");
const refittedHitA = lineView.surface.pick({ x: 12, y: 28 });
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
