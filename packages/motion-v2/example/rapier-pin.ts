import { createTimedWorld } from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  type Body,
  type Pin,
} from "@promptctl/candymotion/rapier";
import { counted, nativeCost } from "./rapier-counters.js";
import { R } from "./rapier-load.js";
import { pictures } from "./pictures.js";
import { pair } from "./rapier-duet.js";
import { gap, sign } from "./rapier-mount.js";
import { step } from "./drive.js";
import { result } from "./result.js";

// At the quarter turn the centre is .5 m right of the stationary pin.
// Weight gives -5 N m about the corner, I=2/3 kg m². For the first
// 100 ms expect about -.0375 rad of travel (within .002 rad).
for (const reverse of [false, true]) {
  const trial = sign(R, 10, "pin", reverse);
  const { read, link, a, b, world } = trial;
  const bracket = read().get(a);
  const display = pair(trial, 0);
  result(world.time.advance(10));
  const shown = display.read();
  if (
    shown.a !== bracket ||
    shown.b !== read().get(b) ||
    shown.tick !== 10 ||
    shown.revision !== world.revision ||
    shown.joint?.y !== 1
  )
    throw Error("display depends on joint order");
  if (
    !(
      read().get(a) === bracket &&
      Math.abs(read().get(b)!.angle - Math.PI / 2 + 0.0375) < 0.002 &&
      gap(read(), link) < 0.0001
    )
  )
    throw Error("gravity should swing the pin");
  // Follow the edge to the other side of the pivot. The upward impulse now
  // turns Sun clockwise. A hit at its original world position turns it back.
  result(world.time.advance(80));
  const motion = pictures(
    world,
    trial.state,
    (f) => [f.get(a)!, f.get(b)!] as const,
  );
  const before = motion.read();
  const spins: number[][] = [];
  const viewer = motion.observe((row) =>
    spins.push(row.map((body) => body.spin)),
  );
  result(trial.hit());
  const hit = world.time.advance(1);
  result(hit);
  if (
    before.length !== 2 ||
    before[1].x >= 0 ||
    viewer.failure ||
    spins.length !== 2 ||
    !(spins[1]![1]! < before[1].spin) ||
    hit.transfers.length !== 1
  )
    throw Error("strike missed the moving sign");
  viewer.unsubscribe();
  result(world.dispose());
}

// Rotate the same unit sign to hang at equilibrium, under a smaller
// stationary bracket. Neither the motion nor the pin uses an ink reading.
const y = 1 - Math.SQRT1_2;
function pairAt(x: number): readonly [Body, Body] {
  return [
    {
      id: Symbol(),
      x,
      y: 1,
      motion: { kind: "fixed" },
      shape: { kind: "box", halfWidth: 0.1, halfHeight: 0.1 },
    },
    {
      id: Symbol(),
      x,
      y,
      angle: Math.PI / 4,
      motion: { kind: "dynamic", density: 1 },
      shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.5 },
    },
  ];
}
function disturb(reverse: boolean, neighbors: number) {
  const w = createTimedWorld(Symbol(), step);
  const cost = nativeCost();
  const first = pairAt(0);
  const pairs = [
    first,
    ...Array.from({ length: neighbors }, (_, i) => pairAt(8 * (i + 1))),
  ];
  const bodies = pairs.flat();
  const [state, owner] = result(
    w.edit((d) =>
      assembly(
        d,
        { ...R, ...counted(R, () => cost) },
        {
          bodies: reverse ? bodies.reverse() : bodies,
          gravity: { x: 0, y: -10 },
          solverIterations: 16,
        },
      ),
    ),
  );
  const read = () => result(w.read(state));
  const stale = read().member(first[1].id)!;
  result(w.set(state, { kind: "replace", id: stale, body: first[1] }));
  const { member } = read();
  const pins = pairs.map(([bracket, plate]): Pin => {
    const support = { frame: { local: member(bracket.id)! }, x: 0, y: 0 };
    const corner = { frame: { local: member(plate.id)! }, x: 0.5, y: 0.5 };
    return {
      kind: "pin",
      key: Symbol(),
      a: reverse ? corner : support,
      b: reverse ? support : corner,
      contacts: false,
    };
  });
  const pin = pins[0]!;
  const start = read(),
    copies = cost.snapshots;
  const invalid: Pin = { ...pin, a: { ...pin.a, frame: { local: stale } } };
  // @ts-expect-error Ink coordinates do not name a live physical endpoint.
  const printed: Pin = { ...pin, b: { frame: "ink", x: 0, y: 0 } };
  if (
    w.set(state, invalid).accepted ||
    w.set(state, printed).accepted ||
    read() !== start ||
    cost.snapshots !== copies
  )
    throw Error("unresolved pin reached the solver");
  for (const item of pins) {
    let reads = 0;
    const packet = {
      ...item,
      get kind() {
        reads++;
        return item.kind;
      },
      get angle(): number {
        throw Error("a pin needs no reference angle");
      },
    };
    const request: Pin = packet;
    result(w.set(state, request));
    if (reads !== 1 || "angle" in read().connection(item.key)!)
      throw Error("pin declaration drift");
  }
  const id = member(first[1].id)!;
  if (
    cost.joints !== pins.length ||
    w.set(state, { kind: "remove", id }).accepted ||
    w.set(state, { kind: "replace", id, body: first[1] }).accepted
  )
    throw Error("required corner lost");
  result(w.time.advance(100));
  const held = read(),
    pose = held.get(id)!,
    steps = cost.steps,
    visits = cost.activeVisits,
    worlds = cost.worlds;
  if (w.time.wake || !pose.sleeping || !(steps < 100))
    throw Error("sign never rested");
  result(w.time.advance(360000));
  if (cost.steps !== steps || read() !== held)
    throw Error("unpowered pin caused work");

  // A vertical +2 N s at x=.5 gives +1 N m s. The initial tangential
  // speed is 1.5/sqrt(2) m/s. Allow .002 in either native speed at 10 ms.
  result(
    w.edit((d) =>
      d.submit(
        owner,
        "flick",
        {
          target: { id, accepts: "N s" },
          at: { frame: "world", x: 0.5, y },
          x: { unit: "N s", value: 0 },
          y: { unit: "N s", value: 2 },
        },
        captureLoad,
      ),
    ),
  );
  const span = w.time.advance(1);
  result(span);
  const moved = read().get(id)!;
  if (
    !(
      span.transfers.length === 1 &&
      !moved.sleeping &&
      Math.abs(moved.spin - 1.5) < 0.002 &&
      Math.abs(moved.vx - 1.5 * Math.SQRT1_2) < 0.002 &&
      gap(read(), pin) < 0.0001 &&
      cost.steps === steps + 1 &&
      cost.activeVisits === visits + 1 &&
      cost.worlds === worlds
    )
  )
    throw Error("wrong pin response or extra work");
  const other = neighbors ? member(pairs[1]![1].id)! : undefined;
  if (
    other &&
    (!held.get(other)!.sleeping || read().get(other) !== held.get(other))
  )
    throw Error("unrelated sign woke");
  result(w.dispose());
  if (cost.worlds + cost.queues !== cost.releases || !pose.sleeping)
    throw Error("independent pin lifetime");
  return JSON.stringify(moved);
}
for (const reverse of [false, true])
  if (disturb(reverse, 0) !== disturb(reverse, 1))
    throw Error("another bracket changed the sign");
