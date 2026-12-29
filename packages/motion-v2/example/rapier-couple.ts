import { accepted } from "@promptctl/candymotion";
import type { BodyImpulse, Frame } from "@promptctl/candymotion/rapier";
import { copy, expect, impulse, rectangle, setup } from "./rapier-load.js";
import { result } from "./result.js";

// A hand and a sensor-driven actuator act at different physical points.
// Turning the rectangle carries the hand from +x to +y before delivery.
function pair(lower: number, reverse: boolean, bothSubmitted: boolean) {
  const { w, state, port, id, pose } = setup();
  const upper = impulse(id, { frame: { local: id }, x: 0.5, y: 0 });
  const below = (n: number) =>
    impulse(id, { frame: "world", x: rectangle.x, y: rectangle.y - 0.5 }, n);
  const input = result(w.install({ id: Symbol(), initial: lower }));
  const issued = w.edit((d) => {
    const hand = () => d.submit(port, "hand", upper, copy);
    if (!reverse) hand();
    if (bothSubmitted) d.submit(port, "lower", below(lower), copy);
    else
      d.contribute(
        port,
        { source: "lower", decide: () => "once" },
        below,
        [0],
        [accepted(input)],
        (v) => v,
        copy,
      );
    if (reverse) hand();
  });
  result(issued);
  result(w.set(state, { kind: "rotate", id, angle: Math.PI / 2 }));
  let staged = false;
  const brake = result(
    w.connect(
      [
        {
          role: "bar",
          accepts(frame: Frame) {
            const p = frame.get(id)!;
            staged = p.vx !== 0 || p.spin !== 0;
            return !staged;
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
  result(w.withdraw(brake));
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
        ? receipt.origin.kind !== "computed"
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
