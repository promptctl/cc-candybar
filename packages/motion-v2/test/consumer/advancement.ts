import {
  accepted,
  current,
  createWorld,
  type Interval,
  type Operation,
  type Outcome,
  type Participant,
} from "@promptctl/candymotion";

function value<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}
const stepNs = 10_000_000n;
const cell = (initial: number) => ({ id: Symbol(), initial });
type Motor = Participant<symbol, number, { speed: number }, readonly [number]>;
function motor(substeps: number, trace: Interval[]): Motor {
  return {
    id: Symbol("motor"),
    initial: 0,
    initialNeeds: [{ kind: "advance", cause: "initial step" }],
    evolution(prior, { speed }, interval) {
      trace.push(interval);
      let position = prior;
      for (let i = 0; i < substeps; i++) position += speed / substeps;
      return {
        kind: "advance",
        needs: [{ kind: "advance", cause: "ongoing motion" }],
        next: position,
        output: [position],
      };
    },
  };
}
for (const delivery of ["steps", "uniform", "coalesced"]) {
  const world = createWorld(Symbol());
  const slow: Interval[] = [],
    fast: Interval[] = [];
  const input = cell(2);
  const s = value(
    world.edit((d) => {
      const speed = d.install(input),
        a = d.install(cell(0)),
        b = d.install(cell(0)),
        baseline = d.install(cell(0));
      d.evolve(motor(2, slow), { speed: accepted(speed) }, [a]);
      d.evolve(motor(4, fast), { speed: accepted(speed) }, [b]);
      d.evolve(motor(2, []), { speed: accepted(d.install(cell(2))) }, [
        baseline,
      ]);
      return { speed, a, b, baseline };
    }),
  );
  function two() {
    if (delivery === "steps") value(world.compute(2));
    if (delivery === "coalesced") value(world.elapse(2n * stepNs));
    if (delivery === "uniform") {
      value(world.elapse(stepNs));
      value(world.elapse(stepNs));
    }
  }
  input.initial = 100;
  two();
  if (value(world.read(s.a)) !== 4 || value(world.read(s.b)) !== 4)
    throw Error("consulted host");
  value(world.set(s.speed, 4));
  two();
  if (
    value(world.read(s.a)) !== 12 ||
    value(world.read(s.b)) !== 12 ||
    value(world.read(s.baseline)) !== 8 ||
    slow.length !== 4 ||
    fast.length !== 4 ||
    slow.some(
      (x, i) =>
        x !== fast[i] ||
        x.from.value !== i ||
        x.to.value !== i + 1 ||
        x.stepNs !== stepNs,
    )
  )
    throw Error("wrong common interval");
}

type Pair = Participant<
  symbol,
  { count: number },
  { left: number; right: number },
  readonly [number, number]
>;
const pair: Pair = {
  id: Symbol("pair"),
  initial: { count: 0 },
  capture: (state) => ({ ...state }),
  initialNeeds: [{ kind: "advance", cause: "initial step" }],
  evolution(history, { left, right }) {
    const n = ++history.count;
    return {
      kind: "advance",
      needs: [{ kind: "advance", cause: "ongoing motion" }],
      next: history,
      output: [left - n, right + n],
      exchanges: [{ from: 0, to: 1, quantity: { unit: "N s", value: n } }],
    };
  },
};
function branch() {
  const w = createWorld(Symbol());
  let joins = 0;
  const diff: Operation<readonly [number, number], number> = ([a, b]) => a - b;
  const s = value(
    w.edit((d) => {
      const a = d.install(cell(10)),
        b = d.install(cell(0)),
        now = d.install(cell(0)),
        old = d.install(cell(0));
      d.derive(
        Symbol(),
        now,
        (v: readonly [number, number]) => {
          joins++;
          return diff(v);
        },
        [current(a), current(b)],
      );
      d.derive(Symbol(), old, diff, [accepted(a), accepted(b)]);
      const solver = d.evolve(pair, { left: accepted(a), right: accepted(b) }, [
        a,
        b,
      ]);
      return { a, b, now, old, solver };
    }),
  );
  const state = () =>
    [s.a, s.b, s.now, s.old].map((k) => value(w.read(k))).join();
  return { w, s, state, joins: () => joins };
}
const { w, s, state, joins } = branch();
const uninterrupted = branch();
const event = w.compute();
const solved = event.accounting?.[0];
if (
  !event.accepted ||
  event.accounting.length !== 1 ||
  solved?.kind !== "solved" ||
  solved.quantity.value !== 1 ||
  solved.from !== s.a ||
  solved.to !== s.b ||
  solved.participant !== s.solver ||
  solved.interval.to.value !== 1
)
  throw Error("integrated exchange");
if (state() !== "9,1,8,10" || joins() !== 1) throw Error("coupled step");
const revision = w.revision;
const speed = accepted(s.a);
const inputs = { left: speed, right: accepted(s.b) };
const simple = motor(1, []);
for (const conflict of [
  w.edit((d) => ({ other: d.evolve(simple, { speed }, [s.b]) })),
  w.edit((d) => ({
    other: d.derive(Symbol(), s.b, ({ speed }: { speed: number }) => speed, {
      speed,
    }),
  })),
  w.edit((d) => {
    d.withdraw(s.solver);
    return { other: d.evolve(pair, inputs, [s.a, s.a]) };
  }),
]) {
  if (
    conflict.accepted ||
    conflict.cause !== "competing producers" ||
    w.revision !== revision
  )
    throw Error("duplicate advance");
}
const cycle = w.edit((d) => {
  d.withdraw(s.solver);
  return {
    other: d.evolve(pair, { ...inputs, left: current(s.now) }, [s.a, s.b]),
  };
});
if (cycle.accepted || cycle.cause !== "current dependency cycle")
  throw Error("cycle");
const veto = value(
  w.edit((d) => ({
    link: d.connect({
      id: Symbol(),
      endpoints: { both: s.now },
      requirements: { both: { accepts: (x) => x === 8 } },
    }),
  })),
).link;
const prior = w.revision;
const failed = w.elapse(25_000_000n);
if (
  failed.accepted ||
  failed.connection !== veto ||
  failed.accounting?.length ||
  w.revision !== prior ||
  w.clock.tick.value !== 1 ||
  w.clock.pendingNs.numerator !== 25_000_000n ||
  state() !== "9,1,8,10"
)
  throw Error("leaked result");
value(w.withdraw(veto));
const recovered = value(w.elapse(0n));
const combined = uninterrupted.w.elapse(35_000_000n);
if (
  !combined.accepted ||
  combined.accounting.map((f) => f.tick.value).join() !== "1,2,3"
)
  throw Error("lost exchange");
if (
  state() !== "4,6,-2,4" ||
  state() !== uninterrupted.state() ||
  w.clock.tick.value !== uninterrupted.w.clock.tick.value ||
  recovered.pendingNs.numerator !== 5_000_000n ||
  pair.initial.count !== 0
)
  throw Error("private history survived refusal");

// Reusing a definition does not share the installation's history.
const fixed = createWorld(Symbol());
const counter: Motor = {
  id: Symbol(),
  initial: 0,
  initialNeeds: [{ kind: "advance", cause: "initial step" }],
  evolution(n, { speed }) {
    return {
      kind: "advance",
      needs: [{ kind: "advance", cause: "ongoing motion" }],
      next: n + speed,
      output: [n],
    };
  },
};
const fast = value(
  fixed.edit((d) => {
    const a = d.install(cell(0)),
      b = d.install(cell(0));
    d.evolve(counter, { speed: accepted(d.install(cell(2))) }, [a]);
    d.evolve(counter, { speed: accepted(d.install(cell(3))) }, [b]);
    return { a, b };
  }),
);
value(fixed.compute(5));
if (value(fixed.read(fast.a)) !== 8 || value(fixed.read(fast.b)) !== 12)
  throw Error("constant output stalled history");

for (const mode of ["refuse", "fault", "throw", "record"] as const) {
  const world = createWorld(Symbol());
  let calls = 0,
    releases = 0;
  const solver: Motor = {
    ...simple,
    initialNeeds: [{ kind: "advance", cause: "initial step" }],
    evolution(n, { speed }, at) {
      calls++;
      if (at.to.value === 2 && speed === 2) {
        if (mode === "throw") throw Error("native stop");
        if (mode === "record")
          throw Object.assign(Object.create(null), { message: "native stop" });
        return { kind: mode, cause: "native stop" };
      }
      return {
        kind: "advance",
        needs: [{ kind: "advance", cause: "ongoing motion" }],
        next: n + speed,
        output: [n + speed],
      };
    },
  };
  const { drive, output, ref } = value(
    world.edit((d) => {
      const drive = d.install(cell(2)),
        output = d.install(cell(0));
      const ref = d.evolve(solver, { speed: accepted(drive) }, [output], {
        providers: [
          {
            name: "solver",
            prepare: (retain) =>
              retain(() => {
                releases++;
              }),
          },
        ],
      });
      return { drive, output, ref };
    }),
  );
  const before = world.revision;
  const failed = world.elapse(35_000_000n);
  if (
    failed.accepted ||
    failed.target !== ref ||
    failed.cause !== "native stop" ||
    world.revision !== before + 1 ||
    value(world.read(output)) !== 2 ||
    world.clock.tick.value !== 1 ||
    world.clock.pendingNs.numerator !== 25_000_000n
  )
    throw Error("step failure");
  if (mode === "refuse") {
    value(world.set(drive, 3));
    value(world.elapse(0n));
    if (world.fault || value(world.read(output)) !== 8 || calls !== 4)
      throw Error("recoverable");
  } else {
    const fault = world.fault;
    if (
      !fault ||
      fault.participant !== ref ||
      fault.cause !== "native stop" ||
      fault.revision !== before + 1 ||
      fault.tick.value !== 1 ||
      world.compute().accepted ||
      world.elapse(stepNs).accepted ||
      world.set(drive, 3).accepted ||
      value(world.read(output)) !== 2 ||
      calls !== 2
    )
      throw Error("unsafe retry");
  }
  value(world.dispose());
  if (releases !== 1) throw Error("lost release");
}
function controls(d: Parameters<Parameters<typeof w.edit>[0]>[0]) {
  const text = d.install({ id: Symbol(), initial: "no" });
  // @ts-expect-error Both outputs are required.
  d.evolve(pair, inputs, [s.a]);
  // @ts-expect-error A number cannot be written to a string.
  d.evolve(pair, inputs, [s.a, text]);
  // @ts-expect-error Missing input.
  d.evolve(simple, {}, [s.b]);
  // @ts-expect-error A participant lifetime is not writable.
  d.evolve(simple, { speed }, [s.solver]);
  // @ts-expect-error Object history needs independent capture.
  const unsafe: Pair = {
    id: Symbol(),
    initial: { count: 0 },
    initialNeeds: [{ kind: "advance", cause: "initial step" }],
    evolution: pair.evolution,
  };
}

// Both alternatives occupy the same slot across the lifetime of one solver.
const alternating: Participant<
  symbol,
  boolean,
  {},
  readonly [number] | readonly [string]
> = {
  id: Symbol(),
  initial: false,
  initialNeeds: [{ kind: "advance", cause: "initial step" }],
  evolution(previous) {
    return {
      kind: "advance",
      needs: [{ kind: "advance", cause: "ongoing motion" }],
      next: !previous,
      output: previous ? ["finished"] : [1],
    };
  },
};
const choice = createWorld(Symbol());
const slot = value(
  choice.edit((d) => {
    const output = d.install({ id: Symbol(), initial: 0 as number | string });
    d.evolve(alternating, {}, [output]);
    return { output };
  }),
).output;
value(choice.compute());
if (value(choice.read(slot)) !== 1) throw Error("numeric outcome");
value(choice.compute());
if (value(choice.read(slot)) !== "finished") throw Error("alternate outcome");
function alternativeType(d: Parameters<Parameters<typeof w.edit>[0]>[0]) {
  // @ts-expect-error A numeric cell cannot accept the second possible result.
  d.evolve(alternating, {}, [s.a]);
}

// A dependency on the solver's lifetime observes no private state changes.
const hidden = createWorld(Symbol());
let checks = 0;
const run = value(
  hidden.edit((d) => {
    const drive = d.install(cell(0)),
      output = d.install(cell(0));
    const active = d.evolve(counter, { speed: accepted(drive) }, [output]);
    const link = d.connect({
      id: Symbol(),
      endpoints: { active },
      requirements: {
        active: {
          accepts: (id) => {
            checks++;
            return id === counter.id;
          },
        },
      },
    });
    return { active, link, drive, output };
  }),
);
value(hidden.set(run.drive, 4));
value(hidden.compute(3));
if (
  checks !== 1 ||
  value(hidden.read(run.output)) !== 8 ||
  hidden.withdraw(run.active).accepted
)
  throw Error("private history invalidated a public binding");

let released = 0;
const broken = hidden.install(cell(0), {
  providers: [
    {
      name: "incompatible",
      prepare(retain) {
        retain(() => {
          released++;
        });
        throw Object.create(null);
      },
    },
  ],
});
if (
  broken.accepted ||
  broken.requirement !== "incompatible" ||
  !broken.cause ||
  released !== 1
)
  throw Error("undeliverable failure stranded an acquisition");

type Command = { speed: number } | { offset: string };
const show: Operation<Command, string> = (i) =>
  "offset" in i ? i.offset : String(i.speed);
const commands: Participant<symbol, number, Command, readonly [string]> = {
  id: Symbol(),
  initial: 0,
  initialNeeds: [{ kind: "advance", cause: "initial step" }],
  evolution(n, i) {
    return {
      kind: "advance",
      needs: [{ kind: "advance", cause: "ongoing motion" }],
      next: n + 1,
      output: [show(i)],
    };
  },
};
const one: Participant<symbol, number, {}, readonly [1]> = {
  id: Symbol(),
  initial: 0,
  initialNeeds: [{ kind: "advance", cause: "initial step" }],
  evolution(n) {
    return {
      kind: "advance",
      needs: [{ kind: "advance", cause: "ongoing motion" }],
      next: n + 1,
      output: [1],
    };
  },
};
const test = createWorld(Symbol());
const shown = value(
  test.edit((d) => {
    const n = d.install(cell(7)),
      text = d.install({ id: Symbol(), initial: "ok" });
    const out = d.install({ id: Symbol(), initial: "" }),
      broad = d.install(cell(0));
    d.evolve(commands, { speed: accepted(n) }, [out]);
    d.evolve(one, {}, [broad]);
    return { out, broad, query: d.bind(Symbol(), show, { offset: text }) };
  }),
);
value(test.compute());
if (
  value(test.read(shown.out)) !== "7" ||
  value(test.evaluate(shown.query)) !== "ok" ||
  value(test.read(shown.broad)) !== 1
)
  throw Error("alternative input or broader output");
function mixed(d: Parameters<Parameters<typeof test.edit>[0]>[0]) {
  const n = d.install(cell(7)),
    text = d.install({ id: Symbol(), initial: "" });
  const both = { speed: accepted(n), offset: accepted(n) };
  // @ts-expect-error A numeric offset cannot ride along as an extra speed input.
  d.evolve(commands, both, [text]);
  // @ts-expect-error The same input alternatives apply to derived results.
  d.derive(Symbol(), text, show, both);
  // @ts-expect-error Direct queries must reject the same ambiguous binding.
  d.bind(Symbol(), show, { speed: n, offset: n });
}

type Row = readonly [number] | readonly string[];
type Table = { speed: number } | Record<string, string>;
const row: Operation<Row, string> = (xs) => xs.join(",");
const table: Operation<Table, string> = (data) => String(data.speed);
function choose<I extends object>(
  op: Operation<I, string>,
): Participant<symbol, number, I, readonly [string]> {
  return {
    id: Symbol(),
    initial: 0,
    initialNeeds: [{ kind: "advance", cause: "initial step" }],
    evolution(next, input) {
      return {
        kind: "advance",
        needs: [{ kind: "advance", cause: "ongoing motion" }],
        next,
        output: [op(input)],
      };
    },
  };
}
const indexed = createWorld(Symbol());
const examples = value(
  indexed.edit((d) => {
    const text = d.install({ id: Symbol(), initial: "both" }),
      speed = d.install(cell(8));
    const a = d.install({ id: Symbol(), initial: "" }),
      b = d.install({ id: Symbol(), initial: "" }),
      c = d.install({ id: Symbol(), initial: "" }),
      e = d.install({ id: Symbol(), initial: "" });
    d.derive(Symbol(), a, row, [accepted(text)]);
    d.evolve(choose(row), [accepted(text)], [b]);
    d.derive(Symbol(), c, table, { speed: accepted(speed) });
    d.evolve(choose(table), { speed: accepted(speed) }, [e]);
    return {
      a,
      b,
      c,
      e,
      queryRow: d.bind(Symbol(), row, [text]),
      queryTable: d.bind(Symbol(), table, { speed }),
    };
  }),
);
value(indexed.compute());
if (
  [
    value(indexed.read(examples.a)),
    value(indexed.read(examples.b)),
    value(indexed.evaluate(examples.queryRow)),
    value(indexed.read(examples.c)),
    value(indexed.read(examples.e)),
    value(indexed.evaluate(examples.queryTable)),
  ].join() !== "both,both,both,8,8,8"
)
  throw Error("valid indexed alternatives");

const partial = branch();
value(
  partial.w.edit((d) => ({
    limit: d.connect({
      id: Symbol(),
      endpoints: { b: partial.s.b },
      requirements: { b: { accepts: (x) => x <= 1 } },
    }),
  })),
);
const stopped = partial.w.compute(3);
if (
  stopped.accepted ||
  stopped.accounting?.length !== 1 ||
  stopped.accounting[0]?.tick.value !== 1 ||
  stopped.accounting[0].revision !== partial.w.revision ||
  partial.state() !== "9,1,8,10"
)
  throw Error("lost an accepted interaction or published a rejected one");
function invalidExchange() {
  const quantity = { unit: "N s", value: 1 };
  type PairStep = Extract<ReturnType<Pair["evolution"]>, { kind: "advance" }>;
  // @ts-expect-error No third output is covered by this pair.
  const outside: PairStep["exchanges"] = [{ from: 0, to: 2, quantity }];
  // @ts-expect-error An exchange requires two different endpoints.
  const self: PairStep["exchanges"] = [{ from: 1, to: 1, quantity }];
}
