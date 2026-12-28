import {
  accepted,
  createWorld,
  current,
  type Outcome,
  type Operation,
} from "@promptctl/candymotion";

function value<T>(r: Outcome<T>) {
  if (!r.accepted) throw Error(r.cause + " " + r.requirement);
  return r.result;
}
function cell(initial: number) {
  return { id: Symbol(), initial };
}
const increment: Operation<{ x: number }, number> = ({ x }) => x + 1;
const double: Operation<{ x: number }, number> = ({ x }) => 2 * x;

for (const reverse of [true, false]) {
  const lab = createWorld(Symbol());
  const { x, a, b, twice, plus } = value(
    lab.edit((d) => {
      const x = d.install(cell(2)),
        a = d.install(cell(0)),
        b = d.install(cell(0));
      function producer() {
        return d.derive(Symbol(), x, increment, { x: accepted(x) });
      }
      function consumer() {
        return d.derive(Symbol(), a, double, { x: current(x) });
      }
      const pair = reverse
        ? { twice: consumer(), plus: producer() }
        : { plus: producer(), twice: consumer() };
      const previous = d.derive(Symbol(), b, double, { x: accepted(x) });
      return { x, a, b, ...pair, previous };
    }),
  );
  const snapshot = () => [x, a, b].map((ref) => value(lab.read(ref))).join();
  function round(expected: string) {
    value(lab.compute());
    if (snapshot() !== expected) throw Error("timing: " + snapshot());
  }
  if (snapshot() !== "2,0,0") throw Error("installation advanced feedback");
  round("3,6,4");
  value(lab.install(cell(17)));
  if (snapshot() !== "3,6,4") throw Error("unrelated edit advanced feedback");
  round("4,8,6");
  value(lab.set(x, 5));
  round("6,12,10");
  const revision = lab.revision;
  const missing = lab.withdraw(plus);
  if (missing.accepted || missing.cause !== "missing current producer")
    throw Error("missing producer");
  const cycle = lab.edit((d) => {
    d.withdraw(plus);
    return { invalid: d.derive(Symbol(), x, increment, { x: current(a) }) };
  });
  if (
    cycle.accepted ||
    cycle.cause !== "current dependency cycle" ||
    cycle.cycle?.length !== 2 ||
    !cycle.cycle.some(
      (edge) => edge.connection === twice && edge.target === x,
    ) ||
    lab.revision !== revision ||
    snapshot() !== "6,12,10"
  )
    throw Error("cycle");
  round("7,14,12");
  value(
    lab.edit((d) => {
      const updated = d.derive(Symbol(), a, double, { x: accepted(x) });
      d.withdraw(twice);
      return { updated };
    }),
  );
  round("8,14,14");
}

// [LAW:verifiable-goals] One input drives a diamond, another stays clean.
// The numerical operations cannot tell where the submitted values came from.
const lab = createWorld(Symbol());
const called: string[] = [];
const count =
  (name: string, op: typeof double): typeof double =>
  (input) => {
    called.push(name);
    return op(input);
  };
const sum: Operation<readonly [number, number], number> = ([a, b]) => a + b;
const subtract: typeof sum = ([a, b]) => a - b;
const graph = value(
  lab.edit((d) => {
    const external = d.install(cell(2)),
      constant = d.install(cell(2));
    const root = d.install(cell(0)),
      a = d.install(cell(0)),
      b = d.install(cell(0)),
      c = d.install(cell(0));
    const total = d.install(cell(0)),
      diff = d.install(cell(0)),
      opposite = d.install(cell(0));
    const ab = [a, b] as const,
      bc = [b, c] as const;
    d.derive(
      Symbol(),
      total,
      (values: readonly [number, number]) => {
        called.push("sum");
        return sum(values);
      },
      [current(ab[0]), current(ab[1])],
    );
    d.derive(Symbol(), opposite, subtract, [current(bc[1]), current(bc[0])]);
    d.derive(Symbol(), diff, subtract, [current(bc[0]), current(bc[1])]);
    const left = d.derive(Symbol(), a, count("left", increment), {
      x: current(root),
    });
    d.derive(Symbol(), c, count("constant", increment), {
      x: accepted(constant),
    });
    d.derive(Symbol(), b, count("right", double), { x: current(root) });
    d.derive(Symbol(), root, count("root", double), { x: accepted(external) });
    return { external, constant, root, a, b, c, total, diff, opposite, left };
  }),
);
const read = (target: typeof graph.total) => value(lab.read(target));
function counts(expected: string) {
  if (called.sort().join() !== expected)
    throw Error("affected evaluations: " + called);
  called.length = 0;
}
value(lab.compute());
counts("constant,left,right,root,sum");
if (
  read(graph.total) !== 13 ||
  read(graph.diff) !== 5 ||
  read(graph.opposite) !== -5
)
  throw Error("ordered reduction");
const limit = value(
  lab.edit((d) => ({
    link: d.connect({
      id: Symbol(),
      endpoints: { sum: graph.total },
      requirements: { sum: { accepts: (x) => x <= 15 } },
    }),
  })),
).link;
const hostReading = () => 3;
value(lab.set(graph.external, hostReading()));
const revision = lab.revision;
const overlap = lab.edit((d) => {
  const selection = [graph.b, graph.c];
  const [same] = selection;
  if (!same) throw Error("empty selection");
  return {
    writer: d.derive(Symbol(), same, increment, {
      x: accepted(graph.external),
    }),
  };
});
if (
  overlap.accepted ||
  overlap.cause !== "competing producers" ||
  overlap.target !== graph.b
)
  throw Error("overlapping writer");
counts("");
const failed = lab.compute();
if (
  failed.accepted ||
  failed.connection !== limit ||
  lab.revision !== revision ||
  read(graph.root) !== 4 ||
  read(graph.total) !== 13
)
  throw Error("partial result");
counts("left,right,root,sum");
value(lab.withdraw(limit));
value(lab.compute());
counts("left,right,root,sum");
if (
  read(graph.root) !== 6 ||
  read(graph.total) !== 19 ||
  read(graph.diff) !== 9
)
  throw Error("lost pending work");
value(lab.compute());
counts("");
value(
  lab.edit((d) => {
    d.withdraw(graph.left);
    return {
      changed: d.derive(Symbol(), graph.a, count("new", increment), {
        x: accepted(graph.constant),
      }),
    };
  }),
);
value(lab.compute());
counts("new,sum");
if (read(graph.total) !== 15) throw Error("stale link");
value(lab.set(graph.external, 4));
value(lab.compute());
counts("right,root,sum");
if (read(graph.total) !== 19)
  throw Error("old source still drives rewired link");

function controls(d: Parameters<Parameters<typeof lab.edit>[0]>[0]) {
  const wrong = d.install({ id: Symbol(), initial: "text" });
  // @ts-expect-error This operation consumes a number.
  d.derive(Symbol(), graph.a, double, { x: accepted(wrong) });
  // @ts-expect-error This destination requires a string.
  d.derive(Symbol(), wrong, double, { x: accepted(graph.a) });
  // @ts-expect-error A producer is not a writable target.
  d.derive(Symbol(), graph.left, double, { x: accepted(graph.a) });
  const callable: Operation<() => number, number> = (f) => f();
  // @ts-expect-error A list of roles cannot reconstruct a call signature.
  d.derive(Symbol(), graph.a, callable, {});
  const earlier = accepted(graph.a);
  // @ts-expect-error Current and accepted readings have distinct timing.
  const ambiguous: typeof earlier = current(graph.a);
}

// A deep chain may be supplied from the final measurement back to its source.
const chain = createWorld(Symbol());
const depth = 10000;
const tail = value(
  chain.edit((d) => {
    const tail = d.install(cell(0));
    let output = tail;
    for (let i = 1; i < depth; i++) {
      const input = d.install(cell(0));
      d.derive(Symbol(), output, increment, { x: current(input) });
      output = input;
    }
    d.derive(Symbol(), output, increment, { x: accepted(d.install(cell(0))) });
    return { tail };
  }),
).tail;
value(chain.compute());
if (value(chain.read(tail)) !== depth) throw Error("reverse chain");

// Only resolved values reach this operation. Editing the author's array
// later cannot change the arity of the accepted binding.
const symmetry = createWorld(Symbol());
const same: number[] = [];
const sample: Operation<readonly number[], number> = (xs) => {
  if (xs.length !== 1 || xs[0] === undefined) throw Error("changed binding");
  same.push(xs[0]);
  return 2 * xs[0];
};
const outside = value(symmetry.install(cell(hostReading())));
const array = [accepted(outside)];
const pair = value(
  symmetry.edit((d) => {
    const a = d.install(cell(0)),
      b = d.install(cell(0));
    d.derive(Symbol(), a, sample, array);
    d.derive(Symbol(), b, sample, [accepted(d.install(cell(3)))]);
    return { a, b };
  }),
);
array.push(accepted(outside));
value(symmetry.compute());
if (
  same.join() !== "3,3" ||
  value(symmetry.read(pair.a)) !== 6 ||
  value(symmetry.read(pair.b)) !== 6
)
  throw Error("source policy leaked into evaluation");
value(symmetry.set(outside, 5));
value(symmetry.compute());
if (
  same.join() !== "3,3,5" ||
  value(symmetry.read(pair.a)) !== 10 ||
  value(symmetry.read(pair.b)) !== 6
)
  throw Error("edited the wrong input");

// A feedback operation reaches a fixed point. Its final assignment cannot
// make the same accepted input due again.
const feedback = createWorld(Symbol());
const history: number[] = [];
const clamp: typeof increment = ({ x }) => {
  history.push(x);
  return Math.min(x + 1, 2);
};
const level = value(
  feedback.edit((d) => {
    const level = d.install(cell(1));
    d.derive(Symbol(), level, clamp, { x: accepted(level) });
    return { level };
  }),
).level;
value(feedback.compute());
value(feedback.compute());
value(feedback.compute());
value(feedback.set(level, 2));
value(feedback.compute());
if (history.join() !== "1,2") throw Error("unchanged result scheduled work");
value(feedback.set(level, 0));
value(feedback.compute());
if (history.join() !== "1,2,0" || value(feedback.read(level)) !== 1)
  throw Error("changed input failed to resume");

const optional = createWorld(Symbol());
const defaulted: Operation<{ x?: number }, number> = ({ x = 2 }) => x * 2;
const defaults = value(
  optional.edit((d) => {
    const result = d.install(cell(0));
    const input = d.install({
      id: Symbol(),
      initial: undefined as number | undefined,
    });
    d.derive(Symbol(), result, defaulted, { x: undefined });
    return {
      result,
      input,
      missing: d.bind(Symbol(), defaulted, { x: undefined }),
      live: d.bind(Symbol(), defaulted, { x: input }),
    };
  }),
);
value(optional.compute());
if (
  value(optional.read(defaults.result)) !== 4 ||
  value(optional.evaluate(defaults.missing)) !== 4 ||
  value(optional.evaluate(defaults.live)) !== 4 ||
  optional.withdraw(defaults.input).accepted
)
  throw Error("optional binding");
value(optional.set(defaults.input, 7));
if (value(optional.evaluate(defaults.live)) !== 14)
  throw Error("lost live binding");

const loop = createWorld(Symbol());
const ids = [Symbol("first"), Symbol("second"), Symbol("third")] as const;
const trouble = loop.edit((d) => {
  const a = d.install(cell(1)),
    b = d.install(cell(2)),
    c = d.install(cell(3));
  d.derive(Symbol("observer"), d.install(cell(4)), double, { x: current(a) });
  d.derive(ids[0], a, double, { x: current(b) });
  d.derive(ids[1], b, double, { x: current(c) });
  d.derive(ids[2], c, ({ back }: { back: number }) => back, {
    back: current(a),
  });
  return {};
});
if (
  trouble.accepted ||
  trouble.cycle?.length !== 3 ||
  trouble.cycle.some(
    (edge, i) =>
      edge.connection.id !== ids[i] || edge.input !== ["x", "x", "back"][i],
  ) ||
  loop.size !== 0
)
  throw Error("incomplete or extraneous cycle participants");
