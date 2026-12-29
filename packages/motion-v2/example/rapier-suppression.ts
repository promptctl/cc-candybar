import {
  contactOf,
  type Body,
  type BodyId,
} from "@promptctl/candymotion/rapier";
import { ms, step } from "./drive.js";
import { bench, supported } from "./rapier-bench.js";
import { copy, expect, impulse } from "./rapier-load.js";
import { result } from "./result.js";

const square = (x: number): Body => ({
  id: Symbol(),
  x,
  y: 0.5,
  shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.5 },
  motion: { kind: "dynamic", density: 1 },
  friction: 0,
});
const left = square(-0.42),
  right = square(0.42),
  floor = { ...supported(0)[1], friction: 0 };

function trial(
  enabled: readonly [boolean, boolean],
  [first, last]: readonly [0, 1] | readonly [1, 0],
  refuse: boolean,
) {
  const { world, state, solver, pose, read, counts, time } = bench([
    left,
    right,
    floor,
  ]);
  const a = pose(left).id,
    b = pose(right).id,
    base = pose(floor).id;
  const push = impulse(a, { frame: { local: a }, x: 0, y: 0 });

  // [LAW:behavior-not-structure] Press the overlapping squares together.
  // A 1 N s push on the frictionless floor adds 0.5 m/s to each 1 kg
  // square. Contact and a fixed link can both transmit that momentum.
  function press(expected: "free" | "suppressed" | "enabled", veto = false) {
    result(world.edit((d) => d.submit(solver, "press", push, copy)));
    const before = read(),
      { steps, restores } = counts;
    if (veto) {
      const accepts = (frame: typeof before) => frame === before;
      const guard = result(
        world.connect([{ role: "trial", accepts }] as const, { trial: state }),
      );
      const failed = time.elapse(ms(step.value));
      if (
        failed.accepted ||
        failed.cause !== "incompatible endpoint" ||
        counts.steps !== steps + 1 ||
        failed.occurrences.length ||
        failed.transfers.length ||
        read() !== before ||
        time.backlog !== 1
      )
        throw Error("refused contact published");
      result(world.withdraw(guard));
    }
    const span = time.elapse(ms(veto ? 0 : step.value));
    result(span);
    const { contacts } = read();
    const pair = (x: BodyId, y: BodyId) =>
      contacts.find(
        (p) => (p.from === x && p.to === y) || (p.from === y && p.to === x),
      );
    const hit = pair(a, b);
    if (expected === "suppressed") {
      if (hit) throw Error("suppressed pair made contact");
      expect(pose(right).x - pose(left).x, before.get(b)!.x - before.get(a)!.x);
    } else {
      if (
        hit?.kind !== "solved" ||
        !hit.patches.some((p) => p.solverPoints.length)
      )
        throw Error("missing solver contact between squares");
      // A surviving weld can oppose the separation impulse. Once free,
      // the contact alone supplies the right square's 0.5 N s.
      if (expected === "free") expect(Math.abs(hit.impulse.x), 0.5);
    }
    if (
      counts.restores !== restores + Number(veto) ||
      pair(a, base)?.kind !== "solved" ||
      pair(b, base)?.kind !== "solved" ||
      contacts.length !== 2 + Number(!!hit) ||
      span.occurrences.length !== contacts.length ||
      span.transfers.length !== contacts.length + 1 ||
      !span.transfers.some((t) => t.source === "press") ||
      contacts.some(
        (p, i) =>
          contactOf(span.occurrences[i]!) !== p ||
          !span.transfers.some((t) => t.kind === "solved" && t.amount === p),
      )
    )
      throw Error("wrong pair or duplicate exchange");
    for (const body of [left, right])
      expect(pose(body).vx, time.tick.value / 2);
    const ids = [a, b, base];
    return [
      pose(left),
      pose(right),
      contacts.map((p) => [ids.indexOf(p.from), ids.indexOf(p.to), p]),
    ];
  }

  press("free");
  const half = (pose(right).x - pose(left).x) / 2;
  const links = enabled.map((contacts) => {
    const key = Symbol();
    result(
      world.set(state, {
        kind: "fasten",
        key,
        a: { frame: { local: a }, x: half, y: 0 },
        b: { frame: { local: b }, x: -half, y: 0 },
        angle: pose(right).angle - pose(left).angle,
        contacts,
      }),
    );
    return read().connection(key)!;
  });
  press("suppressed");
  result(world.set(state, { kind: "release", id: links[first]!.id }));
  const surviving = links[last]!;
  const joined = press(enabled[last] ? "enabled" : "suppressed", refuse);
  if (
    read().connection(links[first]!.key) ||
    read().connection(surviving.key)?.id !== surviving.id
  )
    throw Error("lost surviving attachment");
  result(world.set(state, { kind: "release", id: surviving.id }));
  const free = press("free");
  result(world.dispose());
  return JSON.stringify([joined, free]);
}

for (const policy of [
  [true, false],
  [false, true],
  [false, false],
] as const)
  for (const order of [
    [0, 1],
    [1, 0],
  ] as const)
    if (trial(policy, order, false) !== trial(policy, order, true))
      throw Error("recovery changed the surviving link or the released motion");
