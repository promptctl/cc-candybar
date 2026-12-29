import type { Body } from "@promptctl/candymotion/rapier";
import { scene } from "./pictures.js";
import { bench } from "./rapier-bench.js";
import { expect } from "./rapier-load.js";
import { result } from "./result.js";

// Two signs share a bracket. The top of each sign clears the bracket
// by 15 cm, so restoring contact cannot give either one a push.
const beam: Body = {
  id: Symbol(),
  x: 0,
  y: 3.25,
  shape: { kind: "box", halfWidth: 4, halfHeight: 0.1 },
  motion: { kind: "fixed" },
};
function sign(x: number): Body {
  return {
    id: Symbol(),
    x,
    y: 2.5,
    shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.5 },
    motion: { kind: "dynamic", density: 1 },
  };
}
const left = sign(-3),
  right = sign(3);

function fall(skip: number, visible: boolean) {
  const { world, state, time, read, counts, pose } = bench([beam, left, right]);
  const { member } = read();
  function hang(panel: Body) {
    const key = Symbol();
    result(
      world.set(state, {
        kind: "pin",
        key,
        a: { frame: { local: member(beam.id)! }, x: panel.x, y: -0.25 },
        b: { frame: { local: member(panel.id)! }, x: 0, y: 0.5 },
        contacts: false,
      }),
    );
    return read().connection(key)!;
  }
  const one = hang(left),
    two = hang(right);
  const run = scene(world, 0, state, (f, stamp) => ({
    ...stamp,
    held: !!f.connection(one.key),
    y: f.get(member(left.id)!)!.y,
  }));
  result(run.advance(1000));
  const rest = read(),
    a = pose(left),
    b = pose(right),
    steps = counts.steps;
  if (time.wake || !a.sleeping || !b.sleeping || steps >= 100)
    throw Error("unsettled signs");
  const pictures: Array<ReturnType<typeof run.read>> = [];
  const view = visible ? run.observe((p) => pictures.push(p)) : undefined;
  const open = run.input(() =>
    world.set(state, { kind: "release", id: one.id }),
  );
  const veto = result(
    world.connect(
      [{ role: "pin", accepts: (f: typeof rest) => !!f.connection(one.key) }],
      { pin: state },
    ),
  );
  const start = 1000 + skip * 10;
  if (
    open(start).accepted ||
    read() !== rest ||
    time.wake ||
    counts.steps !== steps ||
    pictures.length !== Number(visible)
  )
    throw Error("rejected release woke a sign");
  result(world.withdraw(veto));
  result(open(start));
  const due = run.time.wake;
  if (
    time.tick.value !== 100 + skip ||
    due?.tick.value !== 101 + skip ||
    counts.steps !== steps ||
    pose(left) !== a ||
    pose(right) !== b ||
    a.vy !== 0 ||
    read().connection(one.key) ||
    read().connection(two.key) !== two
  )
    throw Error("wrong release instant or wake");
  const next = run.advance(start + 10);
  result(next);
  const freed = pose(left);
  if (
    freed.sleeping ||
    counts.steps !== steps + 1 ||
    !(freed.y < a.y) ||
    pose(right) !== b ||
    next.transfers.length ||
    next.occurrences.length ||
    read().contacts.length
  )
    throw Error("expected one falling sign and gravity alone");
  expect(freed.vy, -0.1);
  if (
    view &&
    (view.failure ||
      pictures.length !== 3 ||
      !pictures[0]!.held ||
      pictures[1]!.held ||
      pictures[1]!.y !== a.y ||
      pictures[2]!.y !== freed.y)
  )
    throw Error("wrong sign reading");
  view?.unsubscribe();
  run.dispose();
  return JSON.stringify([a, freed, b, counts]);
}
const immediate = fall(0, false);
for (const skip of [0, 360000])
  for (const visible of [false, true])
    if ((skip || visible) && fall(skip, visible) !== immediate)
      throw Error("view or quiet time changed release");
