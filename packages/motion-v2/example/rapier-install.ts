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
const fork = { ...R, World: Counted };
const scope = Symbol();
const design: Scene = {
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
};
const create = () => createTimedWorld(scope, step);
const host = create();
const bad = host.edit((d) => {
  d.admit(() => boxes(fork, design, step));
  d.admit(() => boxes(fork, design, step));
  d.admit(() =>
    boxes(
      fork,
      { ...design, bodies: [...design.bodies, ...design.bodies] },
      step,
    ),
  );
});
if (bad.accepted || host.revision || log.join() !== "+1,+2,+3,-3,-2,-1")
  throw Error("reverse release");
const tiny = createTimedWorld(scope, { ...step, value: 1e-70 });
if (
  tiny.admit(() => boxes(fork, design, tiny.time.step)).accepted ||
  serial !== 3
)
  throw Error("unrepresentable timestep");
result(tiny.dispose());
const a = result(host.admit(() => boxes(fork, design, step)));
const snapshot = result(host.read(a));
const duplicate = host.edit((d) => {
  const first = whole(a, Object.is),
    second = whole(a, Object.is);
  const x = d.install({ id: Symbol(), initial: 1 });
  d.derive(
    first,
    () => snapshot,
    [0],
    [accepted(x)],
    (n) => n,
  );
  d.derive(
    second,
    () => snapshot,
    [0],
    [accepted(x)],
    (n) => n,
  );
});
if (duplicate.accepted || duplicate.cause !== "competing writers")
  throw Error("duplicate writer");
result(host.dispose());
for (const reverse of [false, true]) {
  const left = create(),
    right = create();
  const one = result(left.admit(() => boxes(fork, design, step)));
  const two = result(right.admit(() => boxes(fork, design, step)));
  const [first, second, old, live] = reverse
    ? ([right, left, two, one] as const)
    : ([left, right, one, two] as const);
  const held = result(first.read(old));
  result(first.dispose());
  if (
    first.read(old).accepted ||
    second.read(old).accepted ||
    result(second.read(live))[0]?.y !== 2
  )
    throw Error("peer");
  result(second.dispose());
  if (held[0]?.y !== 2 || held[1]?.y !== -0.25 || !Object.isFrozen(held[0]))
    throw Error("lost sample");
}
if (log.filter((e) => e.startsWith("-")).length !== Number(serial))
  throw Error("leaked world");

const check = create();
const moving = design.bodies[0]!;
for (const invalid of [
  { ...moving, halfWidth: 1e-70 },
  { ...moving, halfWidth: 1e40 },
  { ...moving, x: NaN },
  { ...moving, motion: { kind: "dynamic" as const, density: 1e-70 } },
  { ...moving, motion: { kind: "dynamic" as const, density: 1, vx: 1e40 } },
]) {
  const before = log.length;
  const refused = check.admit(() =>
    boxes(fork, { ...design, bodies: [invalid] }, step),
  );
  if (
    refused.accepted ||
    check.revision ||
    log.slice(before).join() !== "+" + serial + ",-" + serial
  )
    throw Error("native representation");
}
if (
  check.admit(() =>
    boxes(fork, { ...design, gravity: { x: 0, y: -Infinity } }, step),
  ).accepted
)
  throw Error("gravity");
result(check.dispose());
