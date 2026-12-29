import {
  accepted,
  createTimedWorld,
  Region,
  worldPoint,
} from "@promptctl/candymotion";
import {
  assembly,
  boxes,
  captureLoad,
  type Body,
  type BodyId,
  type Fasten,
  type Strike,
} from "@promptctl/candymotion/rapier";
import { counted, nativeCost } from "./rapier-counters.js";
import { R, expect } from "./rapier-load.js";
import { step } from "./drive.js";
import { result } from "./result.js";

const gravity = { x: 0, y: 0 };
function square(x: number, vx = 0): Body {
  return {
    id: Symbol("square"),
    x,
    y: -3,
    shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.5 },
    motion: { kind: "dynamic", density: 1, vx },
  };
}

function anchor<I extends BodyId>(local: I, x: number) {
  return { frame: { local }, x, y: 0 };
}

// A box key can be any symbol, including a different owner's live body.
// Naming a box cannot give its pose that other body's local frame.
{
  const w = createTimedWorld(Symbol(), step);
  const cost = nativeCost();
  const left = square(-0.5),
    right = square(0.5);
  const [state] = result(
    w.edit((d) =>
      assembly(
        d,
        { ...R, ...counted(R, () => cost) },
        { gravity, bodies: [left, right] },
      ),
    ),
  );
  const read = () => result(w.read(state));
  const a = read().member(left.id)!,
    b = read().member(right.id)!;
  const scene = {
    gravity,
    bodies: [
      {
        id: a,
        x: 16,
        y: 0,
        halfWidth: 0.5,
        halfHeight: 0.5,
        motion: left.motion,
      },
      {
        id: b,
        x: 20,
        y: 0,
        halfWidth: 0.5,
        halfHeight: 0.5,
        motion: right.motion,
      },
    ],
  };
  const other = () => result(w.edit((d) => boxes(d, R, scene)));
  const [one, port] = other(),
    [two] = other();
  const peers = result(w.read(one));
  const peer = peers.get(peers.member(b)!)!;
  const twin = result(w.read(two)).member(b)!;
  if (
    peer.id === b ||
    peers.member(b) !== peer.id ||
    peers.get(peer.id) !== peer ||
    peers.get(b) ||
    peers.get(twin) ||
    twin === peer.id
  )
    throw Error("box name reused as live identity");
  const key = Symbol();
  const mount = {
    kind: "fasten",
    key,
    a: anchor(a, 0.5),
    b: anchor(b, -0.5),
    angle: 0,
    contacts: false,
  } as const;
  if (
    w.set(state, { ...mount, b: anchor(peer.id, -0.5) }).accepted ||
    cost.snapshots ||
    cost.joints
  )
    throw Error("foreign pose joined a live assembly");
  result(w.set(state, mount));
  let wrong = false;
  try {
    worldPoint(peer, read().connection(key)!.b);
  } catch (error) {
    wrong = error instanceof RangeError;
  }
  if (!wrong) throw Error("foreign local point");
  function tap(target: Strike["target"]) {
    return w.edit((d) =>
      d.submit(
        port,
        "tap",
        {
          target,
          at: { frame: "world", x: 20, y: 0 },
          x: { unit: "N s", value: 1 },
          y: { unit: "N s", value: 0 },
        },
        captureLoad,
      ),
    );
  }
  const revision = w.revision;
  // @ts-expect-error A description key alone cannot identify an admitted body.
  if (tap({ id: right.id, accepts: "N s" }).accepted)
    throw Error("description used as a live id");
  if (tap({ id: b, accepts: "N s" }).accepted || w.revision !== revision)
    throw Error("foreign live id used as a box name");
  // @ts-expect-error Only the explicit membership lookup accepts a key.
  if (tap({ key: a, accepts: "N s" }).accepted || w.revision !== revision)
    throw Error("a name addressed a strike");
  result(tap({ id: peers.member(b)!, accepts: "N s" }));
  result(tap({ id: peer.id, accepts: "N s" }));
  const span = w.time.advance(1);
  result(span);
  if (span.transfers.length !== 2) throw Error("expected both strikes");
  expect(result(w.read(one)).get(peer.id)!.vx, 2);
  expect(result(w.read(one)).get(peers.member(a)!)!.vx, 0);
  expect(result(w.read(two)).get(twin)!.vx, 0);
  expect(read().get(b)!.vx, 0);
  result(w.dispose());
}

// The free ends coincide at 40 ms. The edit leaves their separate velocities
// intact. Two equal masses must share the mean on the first joint solve.
for (const reverse of [false, true]) {
  const w = createTimedWorld(Symbol(), step);
  const left = square(7, 1.5),
    right = square(9.04, 0.5);
  const bodies = reverse ? [right, left] : [left, right];
  const one = Symbol(),
    two = Symbol();
  function install<S extends symbol>(solver: S) {
    const costs = nativeCost();
    const native = counted(R, () => costs);
    class World extends native.World {
      override createImpulseJoint(
        ...args: Parameters<InstanceType<typeof R.World>["createImpulseJoint"]>
      ) {
        const link = super.createImpulseJoint(...args);
        if (costs.joints === 1) throw Error("failed after native admission");
        return link;
      }
    }
    const fork = { ...R, ...native, World };
    const [state] = result(
      w.edit((d) =>
        assembly(d, fork, { solver, gravity, bodies, solverIterations: 16 }),
      ),
    );
    const read = () => result(w.read(state));
    return { state, read, costs };
  }
  const { state, read, costs } = install(one);
  const peer = install(two);
  const mountKey = Symbol("mount");
  const occupants: Array<BodyId | undefined> = [];
  result(
    w.watch(
      [accepted(state, (f) => f.member, Object.is)],
      (lookup) => lookup(right.id),
      (sample) => occupants.push(sample.result),
    ),
  );
  let measurements = 0;
  result(
    w.watch(
      [accepted(state, (f) => f.connection, Object.is)],
      (lookup) => {
        measurements++;
        return !!lookup(mountKey);
      },
      () => {},
    ),
  );
  const stale = read().member(right.id)!;
  result(w.set(state, { kind: "replace", id: stale, body: right }));
  result(w.time.advance(4));
  const start = read();
  const a = start.member(left.id)!,
    b = start.member(right.id)!;
  const other = peer.read().member(right.id)!;
  const mount = {
    kind: "fasten",
    key: mountKey,
    a: anchor(a, 1),
    b: anchor(b, -1),
    angle: 0,
    contacts: false,
  } satisfies Fasten;
  const before = JSON.stringify([costs, peer.costs]);
  const revision = w.revision;
  // @ts-expect-error The same world and names do not confer common ownership.
  const foreign = w.set(state, { ...mount, b: anchor(other, -1) });
  if (
    foreign.accepted ||
    // @ts-expect-error The other solver owns this body.
    w.set(state, { kind: "rotate", id: other, angle: 0 }).accepted ||
    // @ts-expect-error The other solver owns the departing member.
    w.set(state, { kind: "replace", id: other, body: right }).accepted ||
    w.set(state, { ...mount, b: anchor(stale, -1) }).accepted ||
    w.set(state, { ...mount, b: anchor(a, -1) }).accepted ||
    w.set(state, { ...mount, angle: Infinity }).accepted ||
    w.set(state, { ...mount, b: anchor(b, 1e60) }).accepted ||
    w.revision !== revision ||
    before !== JSON.stringify([costs, peer.costs])
  )
    throw Error("invalid pair touched a solver");
  // Failure inside the private copy precedes any prepared output.
  const freed = costs.releases;
  const interrupted = w.set(state, mount);
  if (interrupted.accepted || read() !== start || costs.releases !== freed + 1)
    throw Error("leaked incomplete native assembly");

  // A provider can reject an otherwise complete proposal after native
  // admission. The attachment takes no effect until all parties agree.
  const veto = result(
    w.connect(
      [
        {
          role: "mount",
          accepts: (f: typeof start) => !f.connection(mountKey),
        },
      ] as const,
      { mount: state },
    ),
  );
  const releases = costs.releases;
  const refused = w.set(state, mount);
  const attempted = costs.joints;
  if (
    refused.accepted ||
    read() !== start ||
    costs.releases !== releases + 1 ||
    attempted !== 2
  )
    throw Error("leaked rejected connection");
  result(w.withdraw(veto));
  result(w.set(state, mount));
  mount.a.x = 400;
  const joined = read();
  const held = joined.connection(mount.key)!;
  if (
    held.a.x !== 1 ||
    held.a.frame.local !== a ||
    held.b.frame.local !== b ||
    start.connection(mount.key) ||
    joined.get(a) !== start.get(a) ||
    joined.get(b) !== start.get(b) ||
    costs.joints !== attempted + 1 ||
    peer.costs.joints !== 0
  )
    throw Error("admission changed motion, endpoints or another integration");
  const locked = costs.snapshots;
  if (
    // @ts-expect-error Another assembly cannot open this connection.
    w.set(peer.state, { kind: "release", id: held.id }).accepted ||
    // @ts-expect-error The name could already refer to a different connection.
    w.set(state, { kind: "release", id: mountKey }).accepted ||
    // @ts-expect-error Body removal requires a body identity.
    w.set(state, { kind: "remove", id: held.id }).accepted ||
    w.set(state, { kind: "remove", id: joined.get(a)!.id }).accepted ||
    w.set(state, { kind: "replace", id: b, body: right }).accepted ||
    costs.snapshots !== locked ||
    read() !== joined
  )
    throw Error("cascading removal");
  result(w.time.advance(1));
  expect(read().get(a)!.vx, 1);
  expect(read().get(b)!.vx, 1);
  expect(peer.read().get(other)!.vx, 0.5);
  if (occupants.length !== 2 || occupants[0] !== stale || occupants[1] !== b)
    throw Error("fastening changed body membership");
  if (measurements !== 2)
    throw Error("unrelated body replacement woke connection observer");
  result(w.dispose());
  if (held.a.x !== 1 || joined.get(a)!.vx !== 1.5 || joined.get(b)!.vx !== 0.5)
    throw Error("lost admission reading");
}

// Connecting sleeping bodies requests a solve even when Rapier's active
// iterator is still empty. A separate sleeper keeps its accepted reading.
{
  const w = createTimedWorld(Symbol(), step);
  const left = square(0),
    right = square(2.1),
    far = square(15);
  const [state] = result(
    w.edit((d) =>
      assembly(d, R, {
        gravity,
        bodies: [left, right, far],
        solverIterations: 16,
      }),
    ),
  );
  result(w.time.advance(200));
  const read = () => result(w.read(state));
  const a = read().member(left.id)!,
    b = read().member(right.id)!,
    c = read().member(far.id)!;
  const peer = read().get(c);
  if (w.time.wake || !read().get(a)!.sleeping || !read().get(b)!.sleeping)
    throw Error("expected quiet pair");
  result(
    w.set(state, {
      kind: "fasten",
      key: Symbol(),
      a: anchor(a, 1),
      b: anchor(b, -1),
      angle: 0,
      contacts: true,
    }),
  );
  result(w.time.advance(1));
  if (
    read().get(c) !== peer ||
    read().get(a)!.sleeping ||
    read().get(b)!.sleeping
  )
    throw Error("wrong wake after admission");
  expect(read().get(a)!.x, 0.05);
  expect(read().get(b)!.x, 2.05);
  result(w.dispose());
}

// Connect a plate already resting on a shelf. On the pinned fork
// checking only the joint flag misses a cached support impulse.
for (const contacts of [true, false])
  for (const reverse of [false, true]) {
    const stock = Symbol();
    const p = (x: number, y: number) => ({ frame: stock, x, y }) as const;
    const region = new Region(stock, [[p(0, 0), p(1, 0), p(1, 1), p(0, 1)]]);
    const plate: Body = {
      ...square(0),
      y: 2,
      shape: { kind: "plate", region, metresPerUnit: 1 },
    };
    const shelf: Body = {
      ...square(0),
      y: -0.25,
      shape: { kind: "box", halfWidth: 6, halfHeight: 0.25 },
      motion: { kind: "fixed" },
    };
    const peer = { ...square(3), y: 2 };
    const w = createTimedWorld(Symbol(), step);
    const [state] = result(
      w.edit((d) =>
        assembly(d, R, {
          bodies: [shelf, plate, peer],
          gravity: { x: 0, y: -10 },
        }),
      ),
    );
    const read = () => result(w.read(state));
    result(w.time.advance(200));
    const start = read();
    const id = start.member(plate.id)!,
      support = start.member(shelf.id)!,
      other = start.member(peer.id)!;
    const pose = start.get(id)!;
    if (w.time.wake || !pose.sleeping || !start.get(other)?.sleeping)
      throw Error("expected settled shelf");
    const a = { frame: { local: id }, x: 0, y: 0 },
      b = { frame: { local: support }, x: pose.x, y: pose.y - shelf.y };
    result(
      w.set(state, {
        kind: "fasten",
        key: Symbol(),
        a: reverse ? b : a,
        b: reverse ? a : b,
        angle: reverse ? pose.angle : -pose.angle,
        contacts,
      }),
    );
    for (let i = 0; i < 3; i++) {
      result(w.time.advance(1));
      const frame = read();
      if (
        frame.get(other) !== start.get(other) ||
        frame.contacts.some(
          (c) => c.kind === "solved" && (c.from === id || c.to === id),
        ) !== contacts
      )
        throw Error("wrong contact response on the shared shelf");
    }
    result(w.dispose());
  }
