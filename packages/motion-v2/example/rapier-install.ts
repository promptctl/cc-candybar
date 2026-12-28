import { accepted, createTimedWorld, whole } from "@promptctl/candymotion";
import { boxes, loadRapier, type Scene } from "@promptctl/candymotion/rapier";
import { result } from "./result.js";
import { step } from "./drive.js";

const R = await loadRapier();
const log: string[] = [];
let serial = 0;
class Counted extends R.World {
  readonly token = ++serial;
  constructor(gravity: { x: number; y: number }) {
    super(gravity);
    log.push("+" + this.token);
  }
  override free() {
    log.push("-" + this.token);
    super.free();
  }
}
const fork = {
  World: Counted,
  RigidBodyDesc: R.RigidBodyDesc,
  ColliderDesc: R.ColliderDesc,
};
const scope = Symbol();
const design = {
  gravity: { x: 0, y: -10 },
  bodies: [
    {
      id: Symbol(),
      x: 0,
      y: 2,
      halfWidth: 1,
      halfHeight: 0.5,
      motion: { kind: "dynamic", density: 1 },
    },
    {
      id: Symbol(),
      x: 0,
      y: -0.25,
      halfWidth: 6,
      halfHeight: 0.25,
      motion: { kind: "fixed" },
    },
  ],
} as const satisfies Scene;
const create = () => createTimedWorld(scope, step);
const host = create();

const bad = host.edit((d) => {
  boxes(d, fork, design);
  boxes(d, fork, design);
  boxes(d, fork, { ...design, bodies: [...design.bodies, ...design.bodies] });
});
if (bad.accepted || host.revision || log.join() !== "+1,+2,+3,-3,-2,-1")
  throw Error("reverse release");
const tiny = createTimedWorld(scope, { ...step, value: 1e-70 });
if (tiny.edit((d) => boxes(d, fork, design)).accepted || serial !== 3)
  throw Error("unrepresentable timestep");
result(tiny.dispose());
const [a, solver] = result(host.edit((d) => boxes(d, fork, design)));
const snapshot = result(host.read(a));
const duplicate = host.edit((d) => {
  const x = d.install({ id: Symbol(), initial: 1 });
  d.derive(
    // @ts-expect-error A public observation supplies no write authority. Check JS too.
    whole(a, Object.is),
    () => snapshot,
    [0],
    [accepted(x)],
    (n) => n,
  );
});
if (duplicate.accepted || duplicate.cause !== "competing writers")
  throw Error("duplicate writer");
if (host.withdraw(a).accepted) throw Error("released active solver state");
result(
  host.edit((d) => {
    d.withdraw(a);
    d.withdraw(solver);
  }),
);
result(host.dispose());
for (const reverse of [false, true]) {
  const left = create(),
    right = create();
  const [one] = result(left.edit((d) => boxes(d, fork, design)));
  const [two] = result(right.edit((d) => boxes(d, fork, design)));
  const [first, second, old, live] = reverse
    ? ([right, left, two, one] as const)
    : ([left, right, one, two] as const);
  const held = result(first.read(old));
  result(first.dispose());
  if (
    first.read(old).accepted ||
    second.read(old).accepted ||
    result(second.read(live)).get(design.bodies[0].id)?.y !== 2
  )
    throw Error("peer");
  result(second.dispose());
  if (
    held.get(design.bodies[0].id)?.y !== 2 ||
    held.get(design.bodies[1].id)?.y !== -0.25 ||
    !Object.isFrozen(held.get(design.bodies[0].id))
  )
    throw Error("lost sample");
}
if (log.filter((e) => e.startsWith("-")).length !== Number(serial))
  throw Error("leaked world");

const check = create();
const moving = design.bodies[0];
for (const invalid of [
  { ...moving, halfWidth: 1e-70 },
  { ...moving, halfWidth: 1e40 },
  { ...moving, x: NaN },
  { ...moving, halfWidth: 1e-24, halfHeight: 1e-24 },
  { ...moving, motion: { kind: "dynamic" as const, density: 1e-70 } },
  { ...moving, motion: { kind: "dynamic" as const, density: 1, vx: 1e40 } },
]) {
  const before = log.length;
  const refused = check.edit((d) =>
    boxes(d, fork, { ...design, bodies: [invalid] }),
  );
  if (
    refused.accepted ||
    check.revision ||
    log.slice(before).join() !== "+" + serial + ",-" + serial
  )
    throw Error("native representation");
}
if (
  check.edit((d) =>
    boxes(d, fork, { ...design, gravity: { x: 0, y: -Infinity } }),
  ).accepted
)
  throw Error("gravity");

// Reading the first pose is part of acquisition too.
class Unreadable extends Counted {
  override createRigidBody(desc: InstanceType<typeof R.RigidBodyDesc>) {
    const body = super.createRigidBody(desc);
    body.translation = () => {
      throw Error("first reading");
    };
    return body;
  }
}
const start = log.length;
if (
  check.edit((d) => boxes(d, { ...fork, World: Unreadable }, design))
    .accepted ||
  log.slice(start).join() !== "+" + serial + ",-" + serial
)
  throw Error("sample cleanup");
result(check.dispose());
