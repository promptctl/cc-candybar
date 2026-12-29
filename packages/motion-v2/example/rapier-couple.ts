import { accepted } from "@promptctl/candymotion";
import type { BodyImpulse, Frame } from "@promptctl/candymotion/rapier";
import {
  copy,
  expect,
  impulse,
  rectangle,
  setup,
  R,
  force,
} from "./rapier-load.js";
import { result } from "./result.js";

// A hand and a sensor-driven actuator act at different physical points.
// Turning the rectangle carries the hand from +x to +y before delivery.
function pair(lower: number, reverse: boolean, bothSubmitted: boolean) {
  const { w, state, port, id, pose } = setup();
  const upper = impulse(id, { frame: { local: id }, x: 0.5, y: 0 });
  const below = (n: number) =>
    impulse(id, { frame: "world", x: rectangle.x, y: rectangle.y - 0.5 }, n);
  const input = result(w.install({ id: Symbol(), initial: -lower }));
  const issued = w.edit((d) => {
    const hand = () => d.submit(port, "hand", upper, copy);
    if (!reverse) hand();
    if (bothSubmitted) d.submit(port, "lower", below(lower), copy);
    const sender = bothSubmitted
      ? undefined
      : d.contribute(
          port,
          { source: "lower", decide: () => "once" },
          below,
          [0],
          [accepted(input)],
          (v) => v,
          copy,
        );
    if (reverse) hand();
    return sender ? ([sender] as const) : ([] as const);
  });
  const [owner] = result(issued);
  result(w.set(state, { kind: "rotate", id, angle: Math.PI / 2 }));
  let staged: ReturnType<typeof pose> | undefined;
  const brake = result(
    w.connect(
      [
        {
          role: "bar",
          accepts(frame: Frame) {
            const p = frame.get(id)!;
            if (!p.vx && !p.spin) return true;
            staged = p;
            return false;
          },
        },
      ] as const,
      { bar: state },
    ),
  );
  const before = pose();
  const refused = w.time.elapse({ unit: "host ms", value: 10 });
  if (
    refused.accepted ||
    refused.transfers.length ||
    !staged ||
    w.time.tick.value ||
    pose() !== before
  )
    throw Error("published rejected motion");
  const initialLower = bothSubmitted ? lower : -lower;
  expect(staged.vx, (1 + initialLower) / 2);
  expect(staged.spin, 0.6 * (initialLower - 1));
  result(w.withdraw(brake));
  result(w.set(input, lower));
  const done = w.time.elapse({ unit: "host ms", value: 0 });
  result(done);
  const after = pose();
  expect(after.vx, (1 + lower) / 2);
  expect(after.vy, 0);
  expect(after.spin, 0.6 * (lower - 1));
  const free = w.time.advance(1);
  result(free);
  if (
    free.transfers.length ||
    done.transfers.length !== 2 ||
    done.transfers[0]?.id === done.transfers[1]?.id
  )
    throw Error("duplicate transfer");
  expect(pose().vx, after.vx);
  expect(pose().spin, after.spin);
  result(w.dispose());
  for (const [source, load] of [
    ["hand", upper],
    ["lower", below(lower)],
  ] as const) {
    const receipt = done.transfers.find((t) => t.source === source);
    if (
      !receipt ||
      receipt.kind !== "contribution" ||
      receipt.to !== port ||
      receipt.interval.start.value !== 0 ||
      receipt.interval.end.value !== 1 ||
      receipt.revision !== done.revision
    )
      throw Error("misattributed load");
    if (
      source === "lower" && !bothSubmitted
        ? receipt.origin.kind !== "computed" || receipt.origin.owner !== owner
        : receipt.origin.kind !== "submission" ||
          receipt.origin.revision !== issued.revision
    )
      throw Error("wrong origin");
    const q = receipt.amount as BodyImpulse;
    if (
      q.target.id !== id ||
      q.at.x !== load.at.x ||
      q.at.y !== load.at.y ||
      (source === "hand"
        ? q.at.frame === "world" || q.at.frame.local !== id
        : q.at.frame !== "world") ||
      q.x.value !== load.x.value ||
      q.y.value !== 0 ||
      q.x.unit !== "N s" ||
      q.y.unit !== "N s"
    )
      throw Error("changed receipt");
  }
  return [after.vx, after.spin, after.x, after.y, after.angle].join();
}
for (const lower of [1, -1]) {
  const reference = pair(lower, false, false);
  for (const [reverse, manual] of [
    [true, false],
    [true, true],
    [false, true],
  ] as const)
    if (pair(lower, reverse, manual) !== reference)
      throw Error("order-dependent motion");
}

// The individual terms round together in f32. Their residual is an
// ordinary 1 N s impulse, including the moment of its original arm.
for (const throughPoint of [true, false]) {
  const { w, port, id, pose } = setup();
  const plus = impulse(
    id,
    { frame: { local: id }, x: 0, y: throughPoint ? 100000001 : 0.5 },
    throughPoint ? 1 : 100000001,
  );
  const minus = impulse(
    id,
    { frame: { local: id }, x: 0, y: throughPoint ? 100000000 : 0.5 },
    throughPoint ? -1 : -100000000,
  );
  result(
    w.edit((d) => {
      d.submit(port, "a", plus, copy);
      d.submit(port, "b", minus, copy);
    }),
  );
  const hit = w.time.advance(1);
  result(hit);
  expect(pose().vx, throughPoint ? 0 : 0.5);
  expect(pose().spin, throughPoint ? -1.2 : -0.6);
  result(w.dispose());
}

// Native call counts in this isolated consumer include the first
// unforced step. A force and an impulse must retain their distinct laws.
{
  const journal: string[] = [];
  const proto = R.RigidBody.prototype;
  const apply = proto.applyImpulse,
    add = proto.addForce;
  proto.applyImpulse = function (value, wake) {
    journal.push("J" + value.x);
    apply.call(this, value, wake);
  };
  proto.addForce = function (value, wake) {
    journal.push("F" + value.x);
    add.call(this, value, wake);
  };
  const { w, id, port, pose } = setup([{ ...rectangle, x: 0 }], 100);
  const at = { frame: "world" as const, x: 0, y: rectangle.y };
  const paint = result(w.install({ id: Symbol(), initial: "grey" }));
  result(
    w.edit((d) => {
      d.submit(port, "wind", force(id, at, 1), copy);
      d.submit(port, "tap", impulse(id, at, 0.25), copy);
      d.submit(port, "pressure", force(id, at, 3), copy);
      d.submit(port, "hit", impulse(id, at, 0.75), copy);
    }),
  );
  result(w.set(paint, "blue"));
  result(w.calculate());
  const hit = w.time.advance(1);
  result(hit);
  expect(pose().vx, 0.7);
  expect(pose().x, 0.0625);
  const coast = w.time.advance(1);
  result(coast);
  expect(pose().vx, 0.7);
  if (
    hit.transfers.length !== 4 ||
    coast.transfers.length ||
    journal.length !== 2 ||
    !journal.includes("J1") ||
    !journal.includes("F4")
  )
    throw Error("native combination");
  result(w.dispose());
  proto.applyImpulse = apply;
  proto.addForce = add;
}

// Products that each round to the same binary64 value can leave a
// physical couple. (n - 1)^2 - n(n - 2) = 1.
for (const reverse of [false, true]) {
  const { w, port, id, pose } = setup();
  const n = 2 ** 27;
  const hit = (x: number, y: number) =>
    impulse(id, { frame: { local: id }, x: 0, y }, x);
  const loads = [hit(n, n - 2), hit(1 - n, n - 1)];
  if (reverse) loads.reverse();
  result(
    w.edit((d) => {
      for (const load of loads) d.submit(port, "pair", load, copy);
    }),
  );
  result(w.time.advance(1));
  expect(pose().vx, 0.5);
  expect(pose().spin, 1.2);
  result(w.dispose());
}
