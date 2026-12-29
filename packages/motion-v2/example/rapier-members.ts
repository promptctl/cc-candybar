import { accepted } from "@promptctl/candymotion";
import {
  createTimedWorld,
  cut,
  materialFrame,
  measure,
} from "@promptctl/candymotion";
import { assembly, loadRapier, type Body } from "@promptctl/candymotion/rapier";
import { at, plate } from "./plate.js";
import { step } from "./drive.js";
import { result } from "./result.js";
const R = await loadRapier();
let removed: number | undefined, added: number | undefined;
let allocations = 0,
  releases = 0;
function record(world: InstanceType<typeof R.World>) {
  const create = world.createRigidBody.bind(world);
  const remove = world.removeRigidBody.bind(world);
  const free = world.free.bind(world);
  allocations++;
  world.createRigidBody = (desc) => {
    const b = create(desc);
    added = b.handle;
    return b;
  };
  world.removeRigidBody = (b) => {
    removed = b.handle;
    remove(b);
  };
  world.free = () => {
    releases++;
    free();
  };
}
class Tracked extends R.World {
  constructor(gravity: { x: number; y: number }) {
    super(gravity);
    record(this);
  }
  static override restoreSnapshot(bytes: Uint8Array) {
    const w = R.World.restoreSnapshot(bytes);
    record(w);
    return w;
  }
}
const right = cut(plate, at(2, 0), at(2, 1)).find(
  (p) => measure(p.region).centroid.x > 2,
)!.region;
const shape = { kind: "plate" as const, region: right, metresPerUnit: 1 };
const first: Body = {
  id: Symbol("part"),
  x: 0,
  y: 0,
  shape,
  motion: { kind: "dynamic", density: 1, vx: 1 },
};
const other: Body = { ...first, id: Symbol("other"), x: 12 };
const replacement: Body = {
  ...first,
  shape: { ...shape, region: plate },
  x: -8,
};
const scope = Symbol();
function build() {
  const w = createTimedWorld(scope, step);
  const [state, owner] = result(
    w.edit((d) =>
      assembly(
        d,
        { ...R, World: Tracked },
        { gravity: { x: 0, y: 0 }, bodies: [first, other] },
      ),
    ),
  );
  const read = () => result(w.read(state));
  const a = read().member(first.id)!,
    b = read().member(other.id)!;
  return { w, state, read, a, b, owner };
}
const { w, state, read, a, b, owner } = build(),
  control = build();

const reject = result(
  w.admit<number>(() => ({
    read: () => 0,
    prepare() {
      throw Error("late refusal");
    },
    retire() {},
  })),
);
const rosters: Array<symbol | undefined> = [];
result(
  w.watch(
    [accepted(state, (frame) => frame.member, Object.is)],
    (member) => member(first.id),
    (sample) => rosters.push(sample.result),
  ),
);
result(w.time.advance(3));
result(control.w.time.advance(3));
const old = read(),
  revision = w.revision;
const proposal = { kind: "replace" as const, id: a, body: replacement };
if (
  w.set(state, {
    ...proposal,
    body: { ...replacement, shape: { ...shape, metresPerUnit: 0 } },
  }).accepted ||
  w.set(state, { ...proposal, id: control.a }).accepted ||
  w.edit((d) => {
    d.set(state, proposal);
    d.set(reject, 1);
  }).accepted ||
  w.revision !== revision ||
  read() !== old ||
  w.time.wake?.tick.value !== 4 ||
  allocations - releases !== 2
)
  throw Error("rejected membership disturbed motion");
function compare() {
  result(w.time.advance(1));
  result(control.w.time.advance(1));
  const peer = control.read().get(control.b)!;
  const held = read().get(b)!;
  if (
    read().member(other.id) !== b ||
    peer.x !== held.x ||
    peer.vx !== held.vx ||
    held.vx !== 1
  )
    throw Error("lost survivor");
}
compare();
const material = materialFrame(measure(right).centroid, 1);
const before = material.world(at(3.5, 2), read().get(a)!);
if (Math.abs(before.x - (0.04 + 1 / 3)) > 1e-5) throw Error("lost mapping");
result(w.set(state, proposal));
const c = read().member(first.id)!;
// Generation changes while the slot (low word) is reused.
function slot(handle: number) {
  const bytes = new DataView(new ArrayBuffer(8));
  bytes.setFloat64(0, handle, true);
  return bytes.getUint32(0, true);
}
if (
  removed === undefined ||
  added === undefined ||
  removed === added ||
  slot(removed) !== slot(added) ||
  c === a ||
  c === first.id ||
  read().get(a) ||
  read().get(c)?.x !== -8 ||
  w.set(state, { kind: "remove", id: a }).accepted ||
  w.set(state, { kind: "remove", id: first.id }).accepted
)
  throw Error("stale or aliased handle");
compare();
result(w.set(state, { kind: "remove", id: c }));
compare();
if (read().member(first.id) || read().get(c))
  throw Error("retired replacement");
if (
  rosters.length !== 3 ||
  rosters[0] !== a ||
  rosters[1] !== c ||
  rosters[2] !== undefined
)
  throw Error("roster depends on motion");
const extra = {
  ...other,
  id: Symbol("extra"),
  x: 20,
  shape: {
    kind: "box" as const,
    halfWidth: 1,
    halfHeight: 0.5,
    get artwork(): never {
      throw Error("read artwork");
    },
  },
};
result(w.set(state, { kind: "add", body: extra }));
if (read().get(read().member(extra.id)!)?.vx !== 1) throw Error("add");
function wrong() {
  // @ts-expect-error the caller cannot assign a solver's frame
  w.set(state, old);
  // @ts-expect-error a replacement needs a body
  w.set(state, { kind: "replace", id: a });
}
void wrong;
result(
  w.edit((d) => {
    d.withdraw(owner);
    d.withdraw(state);
  }),
);
result(w.dispose());
result(control.w.dispose());
if (releases !== allocations || Math.abs(old.get(a)!.x - 0.03) > 1e-5)
  throw Error("lifetime");

// A later preparation changes the same solve. Its edit remains accepted.
const nested = build();
const n = nested.w;
const hook = result(
  n.admit<number>(() => ({
    read: () => 0,
    prepare(next) {
      result(n.set(nested.state, { kind: "remove", id: nested.b }));
      return { read: () => next, publish() {} };
    },
    retire() {},
  })),
);
const outer = n.edit((d) => {
  d.set(nested.state, { ...proposal, id: nested.a });
  d.set(hook, 1);
});
if (
  outer.accepted ||
  nested.read().get(nested.b) ||
  !nested.read().get(nested.a)
)
  throw Error("stale copy replaced accepted membership");
result(n.dispose());
if (allocations !== releases) throw Error("retired twice");

for (const site of ["ordinary", "live", "copy"]) {
  let failed = false,
    steps = 0;
  const fault =
    site === "ordinary"
      ? Error("refusal")
      : new WebAssembly.RuntimeError("native trap");
  class Failure extends R.World {
    override step() {
      super.step();
      steps++;
    }
    override takeSnapshot() {
      const data = super.takeSnapshot();
      if (!failed || site === "copy") return data;
      failed = false;
      if (site === "live")
        this.forEachRigidBody((body) => body.setLinvel({ x: 52, y: 0 }, true));
      throw fault;
    }
    static override restoreSnapshot(bytes: Uint8Array) {
      if (failed && site === "copy") {
        failed = false;
        throw fault;
      }
      return R.World.restoreSnapshot(bytes);
    }
  }
  const host = createTimedWorld(scope, step);
  const [group] = result(
    host.edit((d) =>
      assembly(
        d,
        { ...R, World: Failure },
        { gravity: { x: 0, y: 0 }, bodies: [first, other] },
      ),
    ),
  );
  result(host.time.advance(1));
  const frame = result(host.read(group)),
    revision = host.revision;
  failed = true;
  if (
    host.set(group, { kind: "remove", id: a }).accepted ||
    host.set(group, { kind: "add", body: first }).accepted ||
    host.set(group, {
      kind: "replace",
      id: frame.member(other.id)!,
      body: first,
    }).accepted ||
    host.fault ||
    !failed
  )
    throw Error("copied invalid membership");
  const refused = host.set(group, {
    kind: "remove",
    id: frame.member(other.id)!,
  });
  if (
    refused.accepted ||
    refused.target !== group ||
    revision !== host.revision
  )
    throw Error("snapshot accepted");
  const retry = host.time.advance(1);
  if (site === "live") {
    if (
      refused.cause !== "numerical fault" ||
      refused.error !== fault ||
      refused.tick.value !== 1 ||
      retry.accepted ||
      host.read(group).accepted ||
      host.time.wake ||
      steps !== 1
    )
      throw Error("damaged membership retried");
  } else {
    if (
      refused.cause !== "provider refused" ||
      !retry.accepted ||
      steps !== 2 ||
      Math.abs(
        result(host.read(group)).get(frame.member(first.id)!)!.x - 0.02,
      ) > 1e-5
    )
      throw Error("lost sound state");
  }
  result(host.dispose());
}
