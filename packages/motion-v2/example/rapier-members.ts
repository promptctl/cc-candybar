import {
  accepted,
  createTimedWorld,
  cut,
  materialFrame,
  measure,
} from "@promptctl/candymotion";
import {
  assembly,
  loadRapier,
  type Body,
  type BodyImpulse,
  type Frame,
} from "@promptctl/candymotion/rapier";
import { impulse, copy, expect } from "./rapier-load.js";
import { at, plate } from "./plate.js";
import { ms, step } from "./drive.js";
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

const absent = read().member(Symbol());
if (
  // @ts-expect-error A missing key is not a removal.
  w.set(state, { kind: "remove", id: absent }).accepted ||
  // @ts-expect-error A failed lookup must not turn replacement into addition.
  w.set(state, {
    kind: "replace",
    id: absent,
    body: { ...first, id: Symbol() },
  }).accepted
)
  throw Error("missing target accepted");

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
  // @ts-expect-error A description key cannot name a live body.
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

// The numeric slot and the description are reused while B has an
// unconsumed input. Only the new admission can accept C's load.
function pending(trial: "retain" | "replace" | "together" | "both" | "retry") {
  const { w, state, read, a, b, owner } = build();
  const load = impulse(b, { frame: { local: b }, x: 1 / 3, y: 0.5 });
  const old = impulse(a, { frame: "world", x: 0, y: 0 });
  const change = { kind: "replace" as const, id: a, body: replacement };
  const before = w.revision;
  if (trial === "replace")
    for (const submitFirst of [true, false]) {
      const invalid = w.edit((d) => {
        if (submitFirst) d.submit(owner, "old", old, copy);
        d.set(state, change);
        if (!submitFirst) d.submit(owner, "old", old, copy);
      });
      if (
        invalid.accepted ||
        w.revision !== before ||
        read().member(first.id) !== a
      )
        throw Error("accepted a strand");
    }
  const payment = w.edit((d) => {
    if (trial === "both") d.submit(owner, "also A", old, copy);
    d.submit(owner, "for B", load, copy);
    if (trial === "together") d.set(state, change);
  });
  result(payment);
  if (trial === "both") {
    const current = read();
    if (
      w.set(state, change).accepted ||
      read() !== current ||
      payment.revision !== w.revision
    )
      throw Error("lost a pending target");
  }
  if (trial === "retry") {
    const before = read();
    let refusedSpeed: number | undefined;
    const veto = result(
      w.connect(
        [
          {
            role: "assembly",
            accepts(frame: Frame) {
              const { vx } = frame.get(b)!;
              if (vx === 1) return true;
              refusedSpeed = vx;
              return false;
            },
          },
        ] as const,
        { assembly: state },
      ),
    );
    const attempt = w.time.elapse(ms(step.value));
    if (
      attempt.accepted ||
      refusedSpeed === undefined ||
      attempt.transfers.length ||
      w.time.tick.value ||
      read() !== before
    )
      throw Error("published before replacement");
    expect(refusedSpeed, 1 + 1 / 6);
    result(w.withdraw(veto));
  }
  if (trial === "replace" || trial === "retry") result(w.set(state, change));
  const start = read().get(b);
  if (!start || start.vx !== 1 || read().member(other.id) !== b)
    throw Error("B identity");
  const paid = trial === "retry" ? w.time.elapse(ms(0)) : w.time.advance(1);
  result(paid);
  if (trial === "both") {
    expect(read().get(a)!.vx, 1 + 1 / 6);
    result(w.set(state, change));
  }
  const survivor = read().get(b)!;
  expect(survivor.vx, 1 + 1 / 6);
  expect(survivor.spin, -3 / 71);
  if (trial !== "retain") {
    const c = read().member(first.id)!;
    if (
      removed === undefined ||
      added === undefined ||
      slot(removed) !== slot(added) ||
      removed === added ||
      c === a ||
      read().get(a)
    )
      throw Error("expected a reused slot and a fresh body");
    const snap = read();
    if (
      w.edit((d) => d.submit(owner, "stale", old, copy)).accepted ||
      read() !== snap ||
      snap.get(c)!.vx !== 1
    )
      throw Error("misdirected impulse");
    const hit = impulse(c, { frame: { local: c }, x: 0, y: 0 });
    result(w.edit((d) => d.submit(owner, "for C", hit, copy)));
    const fresh = w.time.advance(1);
    result(fresh);
    if (fresh.transfers.length !== 1 || fresh.transfers[0]?.source !== "for C")
      throw Error("fresh input");
    expect(read().get(c)!.vx, 1 + 1 / 12);
  } else result(w.time.advance(1));
  const coast = w.time.advance(3);
  result(coast);
  if (coast.transfers.length) throw Error("repeated load");
  const end = read().get(b)!;
  result(w.dispose());
  const receipt = paid.transfers.find((t) => t.source === "for B");
  if (
    paid.transfers.length !== (trial === "both" ? 2 : 1) ||
    receipt?.kind !== "contribution" ||
    receipt.to !== owner ||
    receipt.origin.kind !== "submission" ||
    receipt.origin.revision !== payment.revision
  )
    throw Error("lost submission origin");
  const kept = receipt.amount as BodyImpulse;
  if (
    kept.target.id !== b ||
    kept.at.frame === "world" ||
    kept.at.frame.local !== b ||
    kept.at.x !== 1 / 3 ||
    kept.at.y !== 0.5
  )
    throw Error("wrong point");
  return JSON.stringify([survivor, end]);
}
const retained = pending("retain");
for (const test of ["replace", "together", "both", "retry"] as const)
  if (pending(test) !== retained) throw Error("B changed during replacement");
if (allocations !== releases) throw Error("leaked solve");
