import {
  accepted,
  exchange as impact,
  current,
  createTimedWorld,
  portion,
  type Evolution,
  type InputAt,
} from "@promptctl/candymotion";
import { step } from "./drive.js";
import { result } from "./result.js";

type Pair = readonly [number, number];
const impulse = { unit: "N s", value: 2 };
function exchange(
  attempts: number[],
  target: () => 1 = () => 1,
): Evolution<number, Pair, Pair> {
  return {
    initial: 0,
    evolve(prior, [a, b], interval) {
      attempts.push(prior);
      if (prior !== interval.start.value) throw Error("lost history");
      return {
        next: prior + 1,
        output: [a - 2, b + 2],
        exchanges: [impact(0, target(), "impact", impulse, (v) => ({ ...v }))],
        needs: [{ kind: "advance", cause: "exchanging" }],
      };
    },
  };
}
const pair = (a: number, b: number): Pair => [a, b];
const show = (p: Pair) => p.join();
for (const reverse of [false, true])
  for (const left of [true, false]) {
    const w = createTimedWorld(Symbol(), step);
    const install = (initial: number) =>
      result(w.install({ id: Symbol(), initial }));
    const a = install(10),
      b = install(1);
    const label = () => result(w.install({ id: Symbol(), initial: "" }));
    const report = label(),
      now = label(),
      before = label();
    const attempts: number[] = [];
    const rule = exchange(attempts);
    const cycle = w.edit((d) => {
      d.evolve([a, b], rule, [0, 1], [current(a), accepted(b)], pair);
    });
    if (
      cycle.accepted ||
      cycle.cause !== "current dependency cycle" ||
      cycle.cycle[0]?.role !== 0
    )
      throw Error("self edge");
    result(
      w.edit((d) => {
        function readers() {
          d.derive(
            report,
            (pair: string) => "pair " + pair,
            [0],
            [current(now)],
            (s) => s,
          );
          d.derive(now, show, [0, 1], [current(a), current(b)], pair);
          d.derive(before, show, [0, 1], [accepted(a), accepted(b)], pair);
        }
        if (reverse) readers();
        d.evolve([a, b], rule, [0, 1], [accepted(a), accepted(b)], pair);
        if (!reverse) readers();
      }),
    );
    for (const target of [a, b]) {
      const other = w.edit((d) => {
        d.derive(target, Number, [0], [accepted(a)], (n) => n);
      });
      if (
        other.accepted ||
        other.cause !== "competing writers" ||
        other.target !== target
      )
        throw Error("second writer");
    }
    result(w.calculate());
    if (
      attempts.length ||
      result(w.read(now)) !== "" ||
      result(w.read(report)) !== "" ||
      result(w.read(before)) !== "10,1"
    )
      throw Error("premature integration");
    function expect(tick: number, history: string, old: string, next: string) {
      if (
        w.time.tick.value !== tick ||
        attempts.join() !== history ||
        result(w.read(before)) !== old ||
        result(w.read(now)) !== next ||
        result(w.read(report)) !== "pair " + next ||
        [result(w.read(a)), result(w.read(b))].join() !== next
      )
        throw Error("partial exchange");
    }
    const first = w.time.advance(1);
    result(first);
    const movement = first.transfers[0];
    impulse.value = 4;
    if (
      first.transfers.length !== 1 ||
      movement?.kind !== "solved" ||
      movement.from !== a ||
      movement.to !== b ||
      (movement.amount as typeof impulse).value !== 2
    )
      throw Error("unreported impulse");
    impulse.value = 2;
    expect(1, "0", "10,1", "8,3");
    const limit = result(
      w.connect(
        [{ role: "limited", accepts: (n: number) => (left ? n >= 8 : n <= 3) }],
        { limited: left ? a : b },
      ),
    );
    const revision = w.revision;
    const refused = w.time.advance(1);
    if (
      refused.accepted ||
      refused.cause !== "incompatible endpoint" ||
      refused.completed ||
      refused.transfers.length ||
      w.revision !== revision
    )
      throw Error("refused interval");
    expect(1, "0,1", "10,1", "8,3");
    result(w.withdraw(limit));
    result(w.time.advance(1));
    expect(2, "0,1,1", "8,3", "6,5");
    result(w.calculate());
    expect(2, "0,1,1", "6,5", "6,5");
  }

const scope = Symbol();
const w = createTimedWorld(scope, step);
const amounts = result(
  w.install({ id: Symbol(), initial: [10, 1, 33] }, (a) => a.slice()),
);
function column(start: number) {
  return portion(amounts, {
    start,
    end: start + 1,
    read: (v: number[]) => v[start] ?? NaN,
    replace(v: number[], n: number) {
      v[start] = n;
      return v;
    },
  });
}
const calls: number[] = [];
let destination = 0;
// @ts-expect-error Exercise the same dynamic positions a JS solver can return.
const rule = exchange(calls, () => destination);
const data = [
  accepted(amounts, (a) => a[0] ?? NaN),
  accepted(amounts, (a) => a[1] ?? NaN),
] as const;
function apply(index: number) {
  return w.edit((d) => {
    d.evolve([column(0), column(index)], rule, [0, 1], data, pair);
  });
}
const overlap = apply(0);
if (overlap.accepted || overlap.cause !== "competing writers" || calls.length)
  throw Error("overlapping columns");
result(apply(1));
for (destination of [0, -1, 2, 0.5]) {
  const denied = w.time.advance(1);
  if (
    denied.accepted ||
    denied.completed ||
    denied.transfers.length ||
    result(w.read(amounts)).join() !== "10,1,33"
  )
    throw Error("false coverage");
}
destination = 1;
const packed = w.time.advance(2);
result(packed);
if (
  packed.transfers.length !== 2 ||
  packed.transfers.some(
    (e) =>
      e.kind !== "solved" ||
      e.from !== amounts ||
      e.to !== amounts ||
      e.fromSpan?.start !== 0 ||
      e.fromSpan.end !== 1 ||
      e.toSpan?.start !== 1 ||
      e.toSpan.end !== 2,
  )
)
  throw Error("missing covered selections");
if (
  calls.join() !== "0,0,0,0,0,1" ||
  result(w.read(amounts)).join() !== "6,5,33"
)
  throw Error("disjoint exchange");

function incompatible(reverse: boolean) {
  const label = result(w.install({ id: Symbol(), initial: "" }));
  const first = column(0);
  const choice = reverse
    ? ([label, first] as const)
    : ([first, label] as const);
  type Layout = readonly [string, number] | readonly [number, string];
  type Args = readonly [
    InputAt<typeof scope, number>,
    InputAt<typeof scope, number>,
  ];
  type Open = readonly [number, ...number[]];
  const short = ([a]: Pair) => [a] as const;
  w.edit((d) => {
    d.solve<Open, Pair, [0, 1], Args>(
      // @ts-expect-error A variable number of outputs cannot cover a fixed pair.
      [first, column(1)],
      short,
      [0, 1],
      data,
      pair,
    );
    d.evolve<Open, number, Pair, [0, 1], Args>(
      // @ts-expect-error The second value has nowhere to go.
      [first],
      rule,
      [0, 1],
      data,
      pair,
    );
    d.evolve(
      [first, label],
      // @ts-expect-error A numeric second amount cannot be stored as a label.
      rule,
      [0, 1],
      data,
      pair,
    );
    d.evolve<Layout, number, Pair, [0, 1], Args>(
      // @ts-expect-error The rule and destinations must agree on one ordering.
      choice,
      rule,
      [0, 1],
      data,
      pair,
    );
  });
}
void incompatible;
