import {
  accepted,
  current,
  bonded,
  connectedRegions,
  cut,
  locate,
  materialFrame,
  measure,
  measurements,
  regionId,
  type Bonded,
  type BondId,
  type LoadFailure,
} from "@promptctl/candymotion";
import { actuation, type BodyForce } from "@promptctl/candymotion/rapier";
import { ms } from "./drive.js";
import { confirmPull, testPull, type Attempt } from "./drive-load.js";
import { breaks, outward } from "./jet.js";
import { plate, at } from "./plate.js";
import { counted, nativeCost } from "./rapier-counters.js";
import { R, copy, expect, force, setup } from "./rapier-load.js";
import { result } from "./result.js";
import { inventory } from "./stock.js";

const carrier = {
  id: Symbol("plate"),
  x: 0,
  y: 0,
  shape: { kind: "plate", region: plate, metresPerUnit: 1 },
  motion: { kind: "dynamic", density: 1 },
} as const;
const local = materialFrame(
  measure(plate).centroid,
  carrier.shape.metresPerUnit,
);
const parts = cut(plate, at(2, 0), at(2, 4));
const upper = at(3.5, 3.5),
  lower = at(0.5, 0.5);
const failures = measurements((v: LoadFailure<BondId>) => v);
function run(grid: number, pull: number, veto = false, replace = false) {
  const cost = nativeCost();
  const { w, state, port, id, pose, read } = setup([carrier], grid, {
    ...R,
    ...counted(R, () => cost),
  });
  const pieces = parts.map(({ region }) => ({ id: regionId(), region }));
  const side = (point: typeof upper) =>
    pieces.find((p) => locate(p.region, point) === "material")!.id;
  const a = side(upper),
    b = side(lower);
  const top = Symbol("upper"),
    bottom = Symbol("lower");
  const table = inventory(() =>
    bonded(
      [a, b],
      [
        { key: top, a, b },
        { key: bottom, a, b },
      ],
    ),
  );
  const stock = result(w.admit(table.store().allocate));
  const graph = () => result(w.read(stock));
  const initial = graph();
  const bond = (key: symbol) =>
    graph().bonds.find((edge) => edge.key === key)!.id;
  const first = bond(top),
    survivor = bond(bottom);
  const testedPulls: number[] = [];

  // [LAW:one-source-of-truth] The same current pull supplies Rapier
  // and names the bond to open at the end of this interval.
  function load(
    connection: BondId,
    point: typeof upper,
    x: number,
    direction: 1 | -1,
  ) {
    const actuator = Symbol("clamp");
    const arm = local.metres(point);
    const [rule, trial, command, supply] = result(
      w.edit((d) => {
        const tested = testPull(
          d,
          accepted(stock, (g) => g.bonds.find((e) => e.id === connection)?.id),
          {
            actuator,
            force: force(id, { frame: { local: id }, x: arm.x, y: arm.y }, x),
            capture: (f: BodyForce) => copy(f),
          },
          { ...outward, x: direction },
          (n) => {
            testedPulls.push(n.value);
            return breaks(n);
          },
        );
        const issue = (p: Attempt<BondId, BodyForce>) =>
          actuation(p.id, p.force);
        const supply = d.contribute(
          port,
          { source: "clamp", decide: () => "once" },
          issue,
          [0],
          [tested.attempt],
          (p) => p!,
          copy,
        );
        const confirmed = confirmPull(
          d,
          tested.attempt,
          issue,
          current(state, (f) => f.applied, Object.is),
          failures,
          (failed, edit) => edit.set(stock, [failed]),
        );
        return [confirmed, tested.trial, tested.load, supply] as const;
      }),
    );
    return {
      rule,
      trial,
      command,
      supply,
      actuator,
      events: result(w.subscribe(rule)),
    };
  }

  result(w.time.advance(1));
  const clamp = load(first, upper, pull, 1);
  // Independent counterforce through the centre. At +12 N the net force
  // vanishes but the 1.5 m offset still produces −18 N m of torque.
  const pending = w.edit((d) =>
    d.submit(
      port,
      "centre",
      force(id, { frame: { local: id }, x: 0, y: 0 }, -12),
      copy,
    ),
  );
  result(pending);
  if (replace) {
    const original = result(w.read(clamp.command));
    result(w.withdraw(clamp.supply));
    const other = actuation(original.id, {
      ...original.force,
      x: { unit: "N", value: 2 },
    });
    result(w.edit((d) => d.submit(port, "other", other, copy)));
    const span = w.time.advance(1);
    result(span);
    expect(pose().vx, (-10 * grid) / 12000);
    if (
      span.occurrences.length ||
      span.transfers.length !== 2 ||
      graph() !== initial ||
      clamp.events.read().length
    )
      throw Error("a substituted input broke the bridge");
    result(w.dispose());
    return;
  }
  if (veto) {
    const guard = result(
      w.connect(
        [{ role: "intact", accepts: (g: Bonded) => g.bonds.length === 2 }],
        { intact: stock },
      ),
    );
    const before = read(),
      revision = w.revision;
    const refused = w.time.elapse(ms(grid + 1));
    if (
      refused.accepted ||
      refused.cause !== "incompatible endpoint" ||
      cost.steps !== 2 ||
      w.revision !== revision ||
      graph() !== initial ||
      read() !== before ||
      result(w.read(clamp.trial)) ||
      refused.transfers.length ||
      refused.occurrences.length ||
      clamp.events.read().length ||
      w.time.tick.value !== 1 ||
      w.time.backlog !== 1 ||
      w.time.remainder.decimal !== "1"
    )
      throw Error("leaked the vetoed break");
    table.move();
    result(w.withdraw(guard));
  }
  const prior = w.revision;
  const solved = w.time.elapse(ms(veto ? 0 : grid + 1));
  result(solved);
  const step = grid / 1000;
  const after = pose();
  expect(after.vx, ((pull - 12) * step) / 12);
  expect(after.spin, (-1.5 * pull * step) / 40);
  const expected = pull === 12;
  const records = clamp.events.read();
  const receipt = solved.transfers.find((t) => t.source === "clamp");
  const balance = solved.transfers.find((t) => t.source === "centre");
  if (
    solved.tick.value !== 2 ||
    solved.revision !== prior + 1 ||
    w.time.backlog ||
    w.time.remainder.decimal !== "1" ||
    solved.transfers.length !== 2 ||
    receipt?.kind !== "contribution" ||
    receipt.origin.kind !== "computed" ||
    receipt.origin.owner !== clamp.supply ||
    balance?.kind !== "contribution" ||
    balance.origin.kind !== "submission" ||
    balance.origin.revision !== pending.revision ||
    solved.occurrences.length !== Number(expected) ||
    records.length !== Number(expected)
  )
    throw Error("lost the independent load or failure");
  if (expected) {
    const event = records[0];
    if (
      event?.kind !== "occurrence" ||
      event !== solved.occurrences[0] ||
      event.payload !== "failure" ||
      event.origin !== clamp.rule ||
      event.revision !== solved.revision ||
      event.tick.value !== 2 ||
      event.offset.value !== grid
    )
      throw Error("failure outside the loaded interval");
    const lost = failures.read(event);
    if (
      !lost ||
      lost.connection !== first ||
      lost.actuator !== clamp.actuator ||
      lost.pull.unit !== "N" ||
      lost.pull.value !== pull ||
      lost.interval.start.value !== 1 ||
      lost.interval.end.value !== 2 ||
      lost.interval.step.value !== grid
    )
      throw Error("wrong attributed pull");
  } else {
    if (graph() !== initial) throw Error("opened below threshold");
    result(w.set(stock, [first]));
  }
  const held = graph();
  if (
    held.bonds.length !== 1 ||
    held.bonds[0]?.id !== survivor ||
    connectedRegions(held).length !== 1 ||
    read().member(carrier.id) !== id
  )
    throw Error("lost the remaining bridge or carrier");

  result(w.set(clamp.command, result(w.read(clamp.command))));
  const free = w.time.advance(1);
  result(free);
  if (
    free.transfers.length ||
    free.occurrences.length ||
    clamp.events.read().length
  )
    throw Error("held load or voluntary disconnect fired");
  const before = pose();
  expect(before.vx, after.vx);
  expect(before.spin, after.spin);

  // [LAW:behavior-not-structure] A pull on the other side accelerates
  // all 12 kg. A detached 6 kg half would gain twice this speed.
  const far = load(held.bonds[0].id, lower, -9, -1);
  const moved = w.time.advance(1);
  result(moved);
  const last = pose();
  expect(last.vx, after.vx - (9 * step) / 12);
  const height = -1.5 * (Math.cos(before.angle) + Math.sin(before.angle));
  expect(last.spin, before.spin + (9 * height * step) / 40);
  const [applied] = moved.transfers;
  if (
    moved.transfers.length !== 1 ||
    applied?.kind !== "contribution" ||
    applied.origin.kind !== "computed" ||
    applied.origin.owner !== far.supply ||
    moved.occurrences.length ||
    far.events.read().length ||
    clamp.events.read().length ||
    graph() !== held ||
    testedPulls.join() !== (veto ? [pull, pull, 9] : [pull, 9]).join() ||
    cost.bodies !== 1 ||
    last.id !== id
  )
    throw Error("lost the load path through the lower bridge");
  result(w.dispose());
  return JSON.stringify([after, before, last]);
}

for (const grid of [10, 5]) {
  run(grid, 12, false, true);
  for (const n of [9, 10, -12]) run(grid, n);
  if (run(grid, 12, true) !== run(grid, 12))
    throw Error("diverged after a refused material change");
}
