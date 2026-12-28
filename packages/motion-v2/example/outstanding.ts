import {
  createTimedWorld,
  restore,
  accepted,
  exchange,
  type Evolution,
  type Receiver,
} from "@promptctl/candymotion";
import { ms, step } from "./drive.js";
import { result } from "./result.js";
const scope = Symbol(),
  id = Symbol(),
  version = "cart",
  exact = { version, guarantee: "exact" } as const;
type Push = { x: number };
const copy = (q: Push) => ({ ...q });
function port(log: number[], supported = true): Receiver<Push, number> {
  return {
    continuation: supported ? { exact: copy } : undefined,
    receive(batch) {
      let total = 0;
      for (const value of batch) {
        log.push(value.x);
        total += value.x;
        value.x = 99;
      }
      return total;
    },
  };
}
type State = { amount: number | undefined; scale: number };
function rule(
  fail: () => boolean,
): Evolution<number, State, readonly [number, number]> {
  return {
    initial: 2,
    continuation: "exact",
    evolve(before, { amount, scale }) {
      if (fail()) throw Error("retry");
      const next = before * scale + (amount ?? 0);
      return {
        next,
        output: [next, amount === undefined ? -1 : amount],
        needs: [],
        exchanges: [exchange(0, 1, "contact", next)],
      };
    },
  };
}
const join = (amount: number | undefined, scale: number) => ({ amount, scale });
const power = {
  source: "lamp",
  decide: (amount: Push) => (amount.x ? ("once" as const) : ("wait" as const)),
};
const push = (x: number) => ({ x });
const w = createTimedWorld(scope, step);
const cell = (initial: number) => result(w.install({ id, initial }));
const speed = cell(0),
  applied = cell(0),
  coefficient = cell(0.5),
  beam = cell(0);
const log: number[] = [];
const [body, light] = result(
  w.edit((d) => {
    const b = d.receive(
      [speed, applied],
      port(log),
      ["drag"],
      { drag: accepted(coefficient) },
      join,
      rule(() => false),
    );
    const l = d.contribute(
      b,
      power,
      push,
      [0],
      [accepted(beam)],
      (n) => n,
      copy,
    );
    return [b, l] as const;
  }),
);
result(w.time.advance(1));
if (result(w.read(speed)) !== 1 || result(w.read(applied)) !== -1)
  throw Error("absence");
const scratch = push(3);
const before = w.edit((d) => {
  d.submit(body, "push", scratch, copy);
  d.submit(body, "push", scratch, copy);
});
result(before);
scratch.x = 88;
result(w.set(beam, 2));
const saved = result(w.checkpoint(exact));
function branch(supported = true) {
  const calls: number[] = [];
  let fail = true;
  const attempt = restore(saved, scope, version, (d, pair) => {
    const v = pair(speed, d.install({ id, initial: 0 })),
      q = pair(applied, d.install({ id, initial: 0 })),
      live = pair(coefficient, d.install({ id, initial: 0 })),
      input = pair(beam, d.install({ id, initial: 0 }));
    if (false) {
      const names: Receiver<string, number> = {
        receive: (items) => items[0].length,
      };
      const writer = d.receive(
        [v, q],
        names,
        ["drag"],
        { drag: accepted(live) },
        join,
        rule(() => false),
      );
      // @ts-expect-error The pending pushes cannot be delivered as strings.
      pair(body, writer);
    }
    const b = pair(
      body,
      d.receive(
        [v, q],
        port(calls, supported),
        ["drag"],
        { drag: accepted(live) },
        join,
        rule(() => fail),
      ),
    );
    const l = pair(
      light,
      d.contribute(b, power, push, [0], [accepted(input)], (n) => n, copy),
    );
    return [v, q, live, b, l] as const;
  });
  if (!attempt.accepted) return attempt;
  const { world } = attempt.result;
  const rejected = world.time.elapse(ms(10));
  if (
    rejected.accepted ||
    rejected.transfers.length ||
    world.time.backlog !== 1 ||
    result(world.read(attempt.result.bindings[0])) !== 1
  )
    throw Error("partial batch");
  fail = false;
  return { ...attempt, result: { ...attempt.result, calls } };
}
const missing = branch(false);
if (
  missing.accepted ||
  missing.target !== body ||
  missing.cause !== "continuation unavailable"
)
  throw Error("missing amount policy");
for (const {
  world,
  bindings: [v, q, live, b, l],
  calls,
} of [
  {
    world: w,
    bindings: [speed, applied, coefficient, body, light] as const,
    calls: log,
  },
  result(branch()),
  result(branch()),
]) {
  const done = world.time.elapse(ms(world === w ? 10 : 0));
  result(done);
  const transfers = done.transfers;
  if (
    transfers.length !== 4 ||
    calls.join() !== (world === w ? "3,3,2" : "3,3,2,3,3,2") ||
    result(world.read(v)) !== 8.5 ||
    result(world.read(q)) !== 8
  )
    throw Error("lost amounts");
  for (const i of [0, 1, 2]) {
    const t = transfers[i === 2 ? 0 : i + 1];
    if (
      t?.kind !== "contribution" ||
      t.to !== b ||
      (t.amount as Push).x !== (i === 2 ? 2 : 3) ||
      (i === 2
        ? t.origin.kind !== "computed" || t.origin.owner !== l
        : t.origin.kind !== "submission" ||
          t.origin.index !== i ||
          t.origin.revision !== before.revision)
    )
      throw Error("changed origin");
  }
  if (transfers[3]?.kind !== "solved" || world.time.advance(4).transfers.length)
    throw Error("redelivery");
  result(world.edit((d) => d.submit(b, "zero", push(0), copy)));
  result(world.time.advance(1));
  if (result(world.read(q)) !== 0 || result(world.read(v)) !== 4.25)
    throw Error("zero");
  result(world.set(live, 1));
  const empty = world.time.advance(1);
  if (
    empty.transfers.length !== 1 ||
    result(world.read(q)) !== -1 ||
    result(world.read(v)) !== 4.25
  )
    throw Error("reapplied exchange");
  result(world.dispose());
}
