import {
  accepted,
  current,
  createWorld,
  type Location,
} from "@promptctl/candymotion";
import { result } from "./result.js";

const twice = (value: number) => value * 2;
for (const reverse of [true, false]) {
  const w = createWorld(Symbol());
  const scalar = (initial: number) =>
    result(w.install({ id: Symbol(), initial }));
  const x = scalar(2),
    now = scalar(0),
    prior = scalar(0),
    supplied = scalar(1);
  type Pair = readonly [number, number];
  const pair = result(
    w.install<Pair>({ id: Symbol(), initial: [0, 0] }, (v) => [...v]),
  );
  const [producer] = result(
    w.edit((d) => {
      const first = () =>
        d.derive(
          x,
          ([base, step]: Pair) => base + step,
          ["base", "step"],
          { base: accepted(x), step: accepted(supplied) },
          (a, b) => [a, b],
        );
      const last = () => {
        d.derive(now, twice, [0], [current(x)], (v) => v);
        d.derive(prior, twice, [0], [accepted(x)], (v) => v);
        d.derive(
          pair,
          (values: Pair) => values,
          ["old", "next"],
          { old: accepted(x), next: current(x) },
          (a, b) => [a, b],
        );
      };
      if (reverse) last();
      const handle = first();
      if (!reverse) last();
      return [handle] as const;
    }),
  );
  const before = w.revision;
  const bad = w.edit((d) => {
    d.withdraw(producer);
    d.derive(x, twice, [0], [current(now)], (v) => v);
  });
  if (bad.accepted || bad.cause !== "current dependency cycle")
    throw Error("invalid rewire");
  function expect(tick: number, a: number, b: number) {
    const advanced = w.calculate();
    if (
      advanced.revision !== tick ||
      !advanced.accepted ||
      result(w.read(x)) !== b ||
      result(w.read(prior)) !== twice(a) ||
      result(w.read(now)) !== twice(b) ||
      result(w.read(pair)).join() !== [a, b].join()
    )
      throw Error("incoherent round");
  }
  expect(before + 1, 2, 3);
  result(w.set(supplied, 4));
  expect(before + 3, 3, 7);
}

// Current reads must see the value accepted by the provider. Rejecting the
// result in either the calculation or its endpoint releases provisional data.
const w = createWorld(Symbol());
const log: string[] = [];
function quantized(name: string): Location<number> {
  let value = 0;
  return {
    read: () => value,
    prepare(proposed) {
      const next = Math.round(proposed);
      log.push("+" + name);
      return {
        read: () => next,
        publish() {
          value = next;
        },
        discard() {
          log.push("-" + name);
        },
      };
    },
    retire() {},
  };
}
const a = result(w.admit(() => quantized("a"))),
  b = result(w.admit(() => quantized("b")));
const factor = result(w.install({ id: Symbol(), initial: 2 }));
const out = result(w.install({ id: Symbol(), initial: -1 }));
let fail = true;
const [rule] = result(
  w.edit((d) => {
    d.derive(
      out,
      (v: number) => {
        if (fail) throw Error("downstream");
        return v + 1;
      },
      [0],
      [current(b)],
      (v) => v,
    );
    d.derive(b, twice, [0], [current(a)], (v) => v);
    d.derive(
      a,
      (n: number) => n + 0.7,
      [0],
      [accepted(factor)],
      (v) => v,
    );
    return [
      d.connect([{ role: "max", accepts: (value: number) => value < 5 }], {
        max: out,
      }),
    ] as const;
  }),
);
for (const cause of ["provider refused", "incompatible endpoint"]) {
  const at = w.revision;
  const outcome = w.calculate();
  if (
    outcome.accepted ||
    outcome.cause !== cause ||
    w.revision !== at ||
    result(w.read(a)) !== 0 ||
    result(w.read(b)) !== 0 ||
    result(w.read(out)) !== -1 ||
    log.join() !== "+a,+b,-b,-a"
  )
    throw Error("partial publication");
  fail = false;
  log.length = 0;
}
result(w.withdraw(rule));
result(w.calculate());
if (
  result(w.read(a)) !== 3 ||
  result(w.read(b)) !== 6 ||
  result(w.read(out)) !== 7 ||
  log.join() !== "+a,+b"
)
  throw Error("unprepared reads or lost retry");
