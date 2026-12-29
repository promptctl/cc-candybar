import {
  accepted,
  current,
  whole,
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
          whole(pair, ([a, b], [x, y]) => a === x && b === y),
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

for (const during of ["prepare", "capture"])
  for (const change of [
    "other",
    "source",
    "destination",
    "producer",
    "recursive",
  ]) {
    const world = createWorld(Symbol());
    const pending: Array<() => void> = [];
    const source = result(
      world.install({ id: Symbol(), initial: { x: 3 } }, (point) => {
        if (during === "capture") pending.shift()?.();
        return { ...point };
      }),
    );
    const other = result(world.install({ id: Symbol(), initial: 5 }));
    let stored = 0;
    const dst = result(
      world.admit<number>(() => ({
        read: () => stored,
        prepare(next) {
          if (during === "prepare") pending.shift()?.();
          return {
            read: () => next,
            publish() {
              stored = next;
            },
          };
        },
        retire() {},
      })),
    );
    const [producer] = result(
      world.edit(
        (d) =>
          [
            d.derive(
              dst,
              twice,
              ["value"],
              { value: accepted(source, (point) => point.x) },
              (x) => x,
            ),
          ] as const,
      ),
    );
    pending.push(() => {
      switch (change) {
        case "other":
          result(world.set(other, 99));
          break;
        case "source":
          result(world.set(source, { x: 4 }));
          break;
        case "destination":
          result(world.set(dst, 33));
          break;
        case "producer":
          result(world.withdraw(producer));
          break;
        case "recursive": {
          const nested = world.calculate();
          if (nested.accepted || nested.cause !== "calculation in progress")
            throw Error("recursive round");
        }
      }
    });
    const done = world.calculate();
    const independent = change === "other" || change === "recursive";
    if (
      pending.length ||
      done.accepted !== independent ||
      (!done.accepted && done.cause !== "stale calculation") ||
      result(world.read(other)) !== (change === "other" ? 99 : 5) ||
      stored !== (independent ? 6 : change === "destination" ? 33 : 0)
    )
      throw Error("lost independent edit " + during + " " + change);
    if (change === "source") {
      result(world.calculate());
      if (result(world.read(dst)) !== 8) throw Error("stale retry");
    }
  }

for (const action of ["retire", "reassign"]) {
  const stage = createWorld(Symbol());
  const number = () => result(stage.install({ id: Symbol(), initial: 2 }));
  const a = number(),
    b = number(),
    c = number();
  let evaluations = 0;
  const later = () => {
    evaluations++;
    throw Error("withdrawn work");
  };
  const [second] = result(
    stage.edit((d) => {
      d.derive(
        a,
        (x: number): number => {
          if (action === "retire") result(stage.withdraw(second));
          else result(stage.set(b, 11));
          return x + 1;
        },
        [0],
        [accepted(a)],
        (v) => v,
      );
      return [d.derive(c, later, [0], [accepted(b)], (v) => v)] as const;
    }),
  );
  const round = stage.calculate();
  if (
    round.accepted ||
    round.cause !== "stale calculation" ||
    round.target !== (action === "retire" ? second : b) ||
    evaluations ||
    result(stage.read(a)) !== 2
  )
    throw Error("continued invalidated work");
}

for (const mode of [
  "other",
  "change",
  "retire",
  "dispose",
  "project",
  "capture",
]) {
  const stage = createWorld(Symbol());
  const pending: Array<() => void> = [];
  const a = result(
    stage.install({ id: Symbol(), initial: { width: 2 } }, (v) => {
      if (mode === "capture") pending.shift()?.();
      return { ...v };
    }),
  );
  const scalar = (initial: number) =>
    result(stage.install({ id: Symbol(), initial }));
  const base = scalar(4),
    out = scalar(0),
    other = scalar(0);
  let held = 0,
    discards = 0;
  const p = result(
    stage.admit<number>(() => ({
      read: () => held,
      prepare(next) {
        if (mode !== "project" && mode !== "capture") pending.shift()?.();
        return {
          read: () => next,
          publish() {
            held = next;
          },
          discard() {
            discards++;
          },
        };
      },
      retire() {},
    })),
  );
  let applications = 0,
    projections = 0;
  const [consumer] = result(
    stage.edit((d) => {
      d.derive(
        p,
        (v: number) => v + 1,
        [0],
        [accepted(base)],
        (v) => v,
      );
      return [
        d.derive(
          out,
          (items: readonly number[]) => {
            applications++;
            if (items.join() !== "2,5,2") throw Error("mixed captures");
            return items.reduce((sum, n) => sum + n, 0);
          },
          [0, 1, 2],
          [
            accepted(a, (v) => v.width),
            current(p),
            accepted(a, (v) => v.width),
          ],
          (l, n, r) => {
            projections++;
            if (mode === "project") pending.shift()?.();
            return [l, n, r];
          },
        ),
      ] as const;
    }),
  );
  pending.push(() => {
    if (mode === "retire") result(stage.withdraw(consumer));
    else if (mode === "dispose") result(stage.dispose());
    else if (mode === "other") result(stage.set(other, 99));
    else result(stage.set(a, { width: 9 }));
  });
  const round = stage.calculate();
  if (mode === "other") {
    if (
      !round.accepted ||
      applications !== 1 ||
      result(stage.read(out)) !== 9 ||
      result(stage.read(other)) !== 99 ||
      held !== 5 ||
      discards
    )
      throw Error("independent capture");
  } else if (
    round.accepted ||
    round.cause !==
      (mode === "dispose" ? "disposed world" : "stale calculation") ||
    applications ||
    projections !== (mode === "project" ? 1 : 0) ||
    held ||
    discards !== 1
  )
    throw Error("executed stale input " + mode);
}
