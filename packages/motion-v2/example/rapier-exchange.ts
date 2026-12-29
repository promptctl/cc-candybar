import { createTimedWorld, cut, measure } from "@promptctl/candymotion";
import { at, plate } from "./plate.js";
import {
  assembly,
  type Body,
  type Contact,
} from "@promptctl/candymotion/rapier";
import { R, expect, impulse, copy } from "./rapier-load.js";
import { result } from "./result.js";
import { step } from "./drive.js";
function square(x: number, vx: number, vy = 0): Body {
  return {
    id: Symbol(),
    x,
    y: 0,
    motion: { kind: "dynamic", density: 1, vx, vy },
    shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.5 },
  };
}

// Compare with a separate native run. Each square has unit mass, so its
// velocity change is also an independent measure of the impulse.
function collide(
  reverse: boolean,
  iterations: number,
  restitution: number,
  friction = 0,
) {
  const vy = friction ? 2 : 0;
  const left = square(-0.7, 3, vy),
    right = square(0.7, -2);
  const bodies = (reverse ? [right, left] : [left, right]).map((b) => ({
    ...b,
    restitution,
    friction,
  }));
  const gravity = { x: 0, y: 0 };
  const w = createTimedWorld(Symbol(), step);
  const [state, solver] = result(
    w.edit((d) =>
      assembly(d, R, { gravity, bodies, solverIterations: iterations }),
    ),
  );
  const native = new R.World(gravity);
  try {
    native.timestep = 0.01;
    native.numSolverIterations = iterations;
    const twins = bodies.map(({ x, motion }) => {
      if (motion.kind !== "dynamic") throw Error("square");
      const body = native.createRigidBody(
        R.RigidBodyDesc.dynamic()
          .setTranslation(x, 0)
          .setLinvel(motion.vx!, motion.vy!),
      );
      native.createCollider(
        R.ColliderDesc.cuboid(0.5, 0.5)
          .setDensity(1)
          .setFriction(friction)
          .setRestitution(restitution),
        body,
      );
      return body;
    });
    for (let i = 0; i < 9; i++) native.step();
    const flight = w.time.advance(9);
    result(flight);
    const frame = result(w.read(state)),
      [hit] = frame.contacts,
      [record] = flight.transfers;
    const a = frame.member(left.id)!,
      b = frame.member(right.id)!;
    if (
      flight.transfers.length !== 1 ||
      record?.kind !== "solved" ||
      record.solver !== solver ||
      record.from !== state ||
      record.to !== state ||
      hit?.kind !== "solved" ||
      hit !== record.amount ||
      record.members?.from !== hit.from ||
      record.members.to !== hit.to ||
      record.interval.start.value !== 8 ||
      record.interval !== hit.interval ||
      record.interval.end.value !== 9 ||
      hit.patches.flatMap((p) => p.points).length !== 2
    )
      throw Error("duplicate or misattributed exchange");
    const impulse = hit.impulse;
    for (const [i, body] of bodies.entries()) {
      const id = frame.member(body.id)!,
        pose = frame.get(id)!;
      const sign = hit.to === id ? 1 : hit.from === id ? -1 : 0;
      if (!sign || (id !== a && id !== b)) throw Error("missing end");
      const velocity = twins[i]!.linvel();
      expect(pose.vx, velocity.x);
      expect(pose.vy, velocity.y);
      expect(sign * impulse.x, pose.vx - (id === a ? 3 : -2));
      expect(sign * impulse.y, pose.vy - (id === a ? vy : 0));
    }
    if (!friction) expect(Math.abs(impulse.x), 2.5 + 2.2 * restitution);
    else if (Math.abs(impulse.y) < 0.1) throw Error("friction omitted");
    result(w.time.advance(1));
    native.step();
    for (const [i, body] of bodies.entries())
      expect(
        result(w.read(state)).get(frame.member(body.id)!)!.vx,
        twins[i]!.linvel().x,
      );
  } finally {
    native.free();
    result(w.dispose());
  }
}
for (const reverse of [false, true]) {
  for (const iterations of [1, 4, 8])
    for (const restitution of [0, 0.5, 1])
      collide(reverse, iterations, restitution);
  collide(reverse, 4, 0, 0.7);
}

// A far-away body keeps the solve active after the first pair sleeps.
// The cached support impulses must never become new receipts.
{
  const w = createTimedWorld(Symbol(), step);
  const box: Body = {
    ...square(0, 0),
    y: 2,
    shape: { kind: "box", halfWidth: 1, halfHeight: 0.5 },
  };
  const base: Body = {
    id: Symbol(),
    x: 0,
    y: -0.25,
    motion: { kind: "fixed" },
    shape: { kind: "box", halfWidth: 6, halfHeight: 0.25 },
  };
  const peer = square(30, 1);
  const [state, port] = result(
    w.edit((d) =>
      assembly(d, R, { gravity: { x: 0, y: -10 }, bodies: [box, base, peer] }),
    ),
  );
  const read = () => result(w.read(state)),
    id = read().member(box.id)!,
    away = read().member(peer.id)!;
  const hit = w.time.advance(113);
  result(hit);
  const last: Contact = read().contacts[0]!;
  if (
    last?.kind !== "solved" ||
    last.began ||
    last.interval.end.value !== 113 ||
    hit.transfers.length !== 58
  )
    throw Error("last support");
  expect(Math.abs(last.impulse.y), 0.2);
  const peerY = read().get(away)!.y;
  const sleeping = w.time.advance(87);
  result(sleeping);
  if (
    !read().get(id)!.sleeping ||
    read().get(away)!.y >= peerY ||
    read().contacts.length ||
    sleeping.transfers.length
  )
    throw Error("cached impulse");
  const lift = impulse(id, { frame: { local: id }, x: 0, y: 0 }, 0);
  result(
    w.edit((d) =>
      d.submit(port, "launch", { ...lift, y: { unit: "N s", value: 8 } }, copy),
    ),
  );
  const flight = w.time.advance(100);
  result(flight);
  const landing = flight.transfers.find((t) => t.kind === "solved");
  const hitAgain = landing?.amount as Contact | undefined;
  if (
    hitAgain?.kind !== "solved" ||
    !hitAgain.began ||
    hitAgain.interval !== landing?.interval ||
    hitAgain.interval.end.value !== 281 ||
    Math.abs(hitAgain.impulse.y) < 8 ||
    last.interval.end.value !== 113 ||
    !Object.isFrozen(last.impulse)
  )
    throw Error("lost landing");
  expect(Math.abs(last.impulse.y), 0.2);
  result(w.dispose());
}

{
  let requested = 0,
    releases = 0;
  class Unavailable extends R.World {
    override set numSolverIterations(count: number) {
      requested = count;
      throw Error("solver unavailable");
    }
    override free() {
      releases++;
      super.free();
    }
  }
  const w = createTimedWorld(Symbol(), step);
  const admission = w.edit((d) =>
    assembly(
      d,
      { ...R, World: Unavailable },
      { gravity: { x: 0, y: 0 }, bodies: [], solverIterations: 4 },
    ),
  );
  result(w.dispose());
  if (admission.accepted || requested !== 4 || releases !== 1)
    throw Error("leaked solver on failed configuration");
}

// A cut lamina touches on several triangles. Horizontal friction is
// absent from the queue's normal-force vector.
for (const reversed of [false, true]) {
  const region = cut(plate, at(2, 0), at(2, 1)).find(
    (part) => measure(part.region).centroid.x > 2,
  )!.region;
  const falling: Body = {
    ...square(0, 1),
    y: 4.7,
    shape: { kind: "plate", region, metresPerUnit: 1 },
  };
  const floor: Body = {
    id: Symbol(),
    x: 0,
    y: -0.25,
    motion: { kind: "fixed" },
    shape: { kind: "box", halfWidth: 6, halfHeight: 0.25 },
  };
  const w = createTimedWorld(Symbol(), step);
  const [state] = result(
    w.edit((d) =>
      assembly(d, R, {
        gravity: { x: 0, y: -10 },
        bodies: reversed ? [floor, falling] : [falling, floor],
      }),
    ),
  );
  const read = () => result(w.read(state));
  const id = read().member(falling.id)!;
  result(w.time.advance(74));
  const before = read().get(id)!;
  const landing = w.time.advance(1);
  result(landing);
  const after = read().get(id)!,
    [hit] = read().contacts;
  if (
    hit?.kind !== "solved" ||
    landing.transfers.length !== 1 ||
    hit.patches.length < 2 ||
    Math.abs(hit.impulse.x) < 1
  )
    throw Error("incomplete cut-piece contact");
  const sign = hit.to === id ? 1 : -1;
  expect(sign * hit.impulse.x, 6 * (after.vx - before.vx));
  expect(sign * hit.impulse.y, 6 * (after.vy - before.vy + 0.1));
  result(w.dispose());
}
