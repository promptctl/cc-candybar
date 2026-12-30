import {
  accepted,
  createTimedWorld,
  flight,
  captureLaunch,
  captureGrainImpulse,
  neighbors,
  skipContribution,
  type Flight,
  type FlightLaw,
  type GrainImpulse,
  type Launch,
  type Transfer,
} from "@promptctl/candymotion";
import { constant, launch } from "./grain-seeds.js";
import { addressed } from "./grain-rows.js";
import { result } from "./result.js";
import { ms } from "./drive.js";

const step = { unit: "simulation ms", value: 100 } as const;
const supply = { source: "pair", decide: () => "once" as const };
const radius = { unit: "m", value: 1 } as const;
function seed(n: number, x: number, vx = 0) {
  return { ...launch(n, vx), at: { frame: "world", x, y: 0 } } as const;
}
function close(x: number, expected: number) {
  if (Math.abs(x - expected) > 1e-13 || !Number.isFinite(x))
    throw Error(x + " != " + expected);
}
function check(f: Flight, n: number, x: number, vx: number) {
  const id = f.member(n)!;
  close(f.get(id)!.x, x);
  close(f.velocity(id)!.xPerSecond, vx);
}
type Trial =
  | "one"
  | "two"
  | "relative"
  | "large"
  | "reverse velocity"
  | "residual";
interface Reading {
  a: Flight;
  b: Flight;
}
function pulse({ a, b }: Reading, mode: Trial, impulse: number) {
  const pairs: GrainImpulse[] = [];
  neighbors(b).between(a, radius, (to, from) => {
    // The sign depends on the velocities before any pair acts.
    const x =
      mode === "relative"
        ? 0.5 * (b.velocity(from)!.xPerSecond - a.velocity(to)!.xPerSecond)
        : mode === "residual" && from === b.member(8)
          ? 1
          : impulse;
    pairs.push({ from, to, unit: "N s", frame: "world", x, y: 0 });
  });
  return pairs;
}
function trial(mode: Trial, reverse: boolean, fail?: "a" | "b" | "late") {
  const w = createTimedWorld(Symbol(), step);
  const relative = mode === "relative";
  const reverseVelocity = mode === "reverse velocity";
  const residual = mode === "residual";
  const large = mode === "large" || reverseVelocity;
  const impulse = large ? Number.MAX_VALUE : residual ? 1e20 : 0.6;
  const calls: string[] = [];
  const law = constant(0);
  function owner(side: string, kg: number) {
    const policy: FlightLaw = {
      accelerates: false,
      sample(...args) {
        calls.push(side);
        if (fail === side) throw Error("unavailable owner");
        return law.sample(...args);
      },
    };
    return result(
      w.edit((d) =>
        flight(
          d,
          Symbol(),
          policy,
          (side === "a") === reverse ? addressed() : undefined,
          { unit: "kg", value: kg },
        ),
      ),
    );
  }
  const [a, , to] = owner("a", mode === "large" ? impulse : relative ? 3 : 1),
    [b, birth, from] = owner("b", large || residual ? impulse : 2);
  const read = () => ({ a: result(w.read(a)), b: result(w.read(b)) });
  const due = result(w.install({ id: Symbol(), initial: 1 }));
  const right = relative ? 15 / 16 : 0.5;
  const partners: Launch[] = [
    seed(7, right, relative ? 1 : 0),
    seed(9, relative ? 1 : -1, relative ? -1 : 0),
    seed(10, 3, 0.25),
  ];
  if (mode !== "one") partners.push(seed(8, -right, relative ? -1 : 0));
  result(
    w.set(a, {
      kind: "emit",
      grains: [seed(7, 0, reverseVelocity || residual ? -impulse : 0)],
    }),
  );
  result(
    w.set(b, { kind: "emit", grains: reverse ? partners.reverse() : partners }),
  );
  const [source] = result(
    w.edit(
      (d) =>
        [
          d.transferEach(
            { from, to },
            supply,
            (pair: Reading) => pulse(pair, mode, impulse),
            ["a", "b", "due"],
            {
              a: accepted(a, (f) => f, Object.is),
              b: accepted(b, (f) => f, Object.is),
              due: accepted(due),
            },
            (a, b, t, interval) =>
              t === interval.end.value ? { a, b } : skipContribution,
            captureGrainImpulse,
          ),
        ] as const,
    ),
  );
  if (to === from || !Object.is(birth, from)) throw Error("owner identities");
  const pending =
    mode === "one"
      ? w.edit((d) => d.submit(birth, "launch", seed(8, -0.5), captureLaunch))
      : undefined;
  if (pending) result(pending);
  const before = read();
  const samples: number[][] = [];
  result(
    w.watch(
      [accepted(a, (f) => f, Object.is), accepted(b, (f) => f, Object.is)],
      (a, b) => [a.get(a.member(7)!)!.x, b.get(b.member(7)!)!.x],
      (s) => samples.push(s.result),
    ),
  );
  if (fail) {
    const veto =
      fail === "late"
        ? result(
            w.connect(
              [
                {
                  role: "hold",
                  accepts(f: Flight) {
                    return f === before.b;
                  },
                },
              ] as const,
              { hold: b },
            ),
          )
        : undefined;
    const revision = w.revision;
    const refused = w.time.elapse(ms(115));
    if (
      refused.accepted ||
      refused.transfers.length ||
      w.time.backlog !== 1 ||
      w.time.remainder.decimal !== "15" ||
      w.revision !== revision ||
      read().a !== before.a ||
      read().b !== before.b ||
      samples.length !== 1 ||
      calls.includes("a") === relative ||
      (fail !== "a" && !calls.includes("b"))
    )
      throw Error("lost an interval " + calls);
    fail = undefined;
    if (veto) result(w.withdraw(veto));
  }
  const first = w.time.elapse(ms(w.time.backlog ? 0 : 115));
  result(first);
  const after = read();
  if (
    Number(samples.length) !== 2 ||
    w.time.remainder.decimal !== "15" ||
    first.completed !== 1
  )
    throw Error("accepted samples");
  function receipts(
    transfers: readonly Transfer[],
    expected: Map<number, number>,
  ) {
    for (const t of transfers) {
      if (t.source !== "pair") continue;
      if (
        t.kind !== "contribution" ||
        t.from !== from ||
        t.to !== to ||
        t.origin.kind !== "computed" ||
        t.origin.owner !== source
      )
        throw Error("unattributed impulse");
      const q = t.amount as GrainImpulse;
      const part = q.from === after.b.member(7) ? 7 : 8;
      if (
        q.to !== after.a.member(7) ||
        q.from !== after.b.member(part) ||
        q.unit !== "N s" ||
        q.frame !== "world" ||
        q.y !== 0 ||
        q.x !== expected.get(part) ||
        !expected.delete(part)
      )
        throw Error("wrong pair or amount");
    }
    if (expected.size) throw Error("lost pair");
  }
  if (first.transfers.length !== 2) throw Error("receipt count");
  if (relative) {
    if (calls.includes("a")) throw Error("cancelling impulses started flight");
    receipts(
      first.transfers,
      new Map([
        [7, 0.5],
        [8, -0.5],
      ]),
    );
    check(after.a, 7, 0, 0);
    check(after.b, 7, 1.0125, 0.75);
    check(after.b, 8, -1.0125, -0.75);
    check(after.b, 9, 0.9, -1);
  } else if (residual) {
    receipts(
      first.transfers,
      new Map([
        [7, impulse],
        [8, 1],
      ]),
    );
    check(after.a, 7, 0.1, 1);
    check(after.b, 7, 0.4, -1);
    check(after.b, 8, -0.5, -1e-20);
    if (after.b.velocity(after.b.member(8)!)!.xPerSecond !== -1 / impulse)
      throw Error("missing reciprocal residual");
  } else if (large) {
    receipts(
      first.transfers,
      new Map([
        [7, impulse],
        [8, impulse],
      ]),
    );
    check(
      after.a,
      7,
      reverseVelocity ? impulse * 0.1 : 0.2,
      reverseVelocity ? impulse : 2,
    );
    check(after.b, 7, 0.4, -1);
    check(after.b, 8, -0.6, -1);
  } else {
    const single = mode === "one";
    receipts(
      first.transfers,
      new Map(
        single
          ? [[7, 0.6]]
          : [
              [7, 0.6],
              [8, 0.6],
            ],
      ),
    );
    check(after.a, 7, single ? 0.06 : 0.12, single ? 0.6 : 1.2);
    check(after.b, 7, 0.47, -0.3);
    check(after.b, 8, single ? -0.5 : -0.53, single ? 0 : -0.3);
    if (single) {
      const launch = first.transfers.find((t) => t.source === "launch");
      if (
        !pending ||
        launch?.kind !== "contribution" ||
        launch.origin.kind !== "submission" ||
        launch.origin.revision !== pending.revision ||
        before.b.member(8)
      )
        throw Error("lost pending birth");
      // The same sender can now select both partners. Birth was too late for the first pulse.
      result(w.set(due, 2));
    }
  }
  check(after.b, 10, 3.025, 0.25);
  const next = w.time.elapse(ms(85));
  result(next);
  if (mode === "one") {
    receipts(
      next.transfers,
      new Map([
        [7, 0.6],
        [8, 0.6],
      ]),
    );
    check(read().a, 7, 0.24, 1.8);
    check(read().b, 7, 0.41, -0.6);
    check(read().b, 8, -0.53, -0.3);
  } else if (next.transfers.length) throw Error("repeated pulse");
  result(w.dispose());
  return JSON.stringify(samples);
}
for (const mode of [
  "one",
  "two",
  "relative",
  "large",
  "reverse velocity",
  "residual",
] as const) {
  const expected = trial(mode, false);
  for (const reason of ["a", "b", "late"] as const) {
    if (mode === "relative" && reason === "a") continue;
    if (trial(mode, true, reason) !== expected)
      throw Error("diverged after retry");
  }
}
