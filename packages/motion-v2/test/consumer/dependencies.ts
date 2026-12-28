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
    !cycle.conflicts ||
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
  const earlier = accepted(graph.a);
  // @ts-expect-error Current and accepted readings have distinct timing.
  const ambiguous: typeof earlier = current(graph.a);
}
