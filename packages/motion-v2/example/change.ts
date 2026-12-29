import {
  accepted,
  current,
  whole,
  createWorld,
  type InputAt,
} from "@promptctl/candymotion";
import { result } from "./result.js";

type Panel = Readonly<{ width: number; paint: string }>;
const panel = (width: number, paint = "blue"): Panel =>
  Object.freeze({ width, paint });
const width = (p: Panel) => p.width;

for (const copy of [false, true]) {
  const scope = Symbol();
  const w = createWorld(scope);
  const capture = (p: Panel) => (copy ? Object.freeze({ ...p }) : p);
  const sheet = result(w.install({ id: Symbol(), initial: panel(3) }, capture));
  const label = result(w.install({ id: Symbol(), initial: "unused" }));
  const scalar = (initial = 0) => result(w.install({ id: Symbol(), initial }));
  const doubled = scalar(),
    left = scalar(),
    right = scalar(),
    joined = scalar(),
    clamped = scalar(),
    seen = scalar();
  let calls = 0,
    joins = 0,
    limits = 0;
  const wide = {
    subject: accepted(sheet, width),
    label: accepted(label),
    unused: current(doubled),
  };
  const narrow: { subject: InputAt<typeof scope, number> } = wide;
  const twice = (x: number) => {
    calls++;
    return 2 * x;
  };
  const [root] = result(
    w.edit((d) => {
      const first = d.derive(doubled, twice, ["subject"], narrow, (x) => x);
      d.derive(
        left,
        (x: number) => x + 1,
        [0],
        [current(doubled)],
        (n) => n,
      );
      d.derive(
        right,
        (x: number) => x - 1,
        [0],
        [current(doubled)],
        (n) => n,
      );
      d.derive(
        joined,
        ([l, r]: readonly [number, number]) => {
          joins++;
          return l + r;
        },
        [0, 1],
        [current(left), current(right)],
        (l, r) => [l, r],
      );
      d.derive(
        clamped,
        (v: number) => Math.min(5, v),
        [0],
        [current(doubled)],
        (v) => v,
      );
      d.derive(
        seen,
        (v: number) => {
          limits++;
          return v;
        },
        [0],
        [current(clamped)],
        (v) => v,
      );
      return [first] as const;
    }),
  );
  function check(value: number, count: number) {
    if (
      result(w.read(doubled)) !== value ||
      result(w.read(joined)) !== value * 2 ||
      calls !== count ||
      joins !== count ||
      limits !== 1 ||
      w.needsCalculation
    )
      throw Error("wrong affected set");
  }
  result(w.calculate());
  check(6, 1);
  result(w.set(sheet, panel(3, "red")));
  result(w.set(label, "unrelated"));
  result(w.withdraw(label));
  const at = w.revision;
  result(w.calculate());
  if (w.revision !== at) throw Error("idle revision");
  check(6, 1);
  result(w.set(sheet, panel(4, "red")));
  if (!w.needsCalculation) throw Error("missed width");
  result(w.calculate());
  check(8, 2);
  const other = scalar(5);
  result(
    w.edit((d) => {
      d.withdraw(root);
      d.withdraw(sheet);
      d.derive(doubled, twice, [0], [accepted(other)], (n) => n);
    }),
  );
  result(w.calculate());
  check(10, 3);

  const prior = result(w.install({ id: Symbol(), initial: panel(3) }, capture));
  let actual = 0;
  const meaningful = (a: Panel, b: Panel) => a.width === b.width;
  result(
    w.edit((d) => {
      d.derive(
        whole(prior, (a, b) => meaningful(a, b) && a.paint === b.paint),
        (p: Panel) => {
          actual++;
          return p;
        },
        [0],
        [accepted(prior, (p) => p, meaningful)],
        (p) => p,
      );
    }),
  );
  function settled(n: number) {
    result(w.calculate());
    if (w.needsCalculation || actual !== n) throw Error("copy created work");
  }
  settled(1);
  result(w.set(prior, panel(3)));
  settled(1);
  result(w.set(prior, panel(4)));
  settled(2);
  const token = Symbol("id");
  const id = result(w.install<symbol>({ id: Symbol(), initial: token }));
  const match = scalar();
  result(
    w.edit((d) => {
      d.derive(
        match,
        (v: symbol) => Number(v === token),
        [0],
        [accepted(id)],
        (v) => v,
      );
    }),
  );
  result(w.calculate());
  if (result(w.read(match)) !== 1) throw Error("initial identity");
  result(w.set(id, token));
  if (w.needsCalculation) throw Error("same identity");
  result(w.set(id, Symbol("id")));
  result(w.calculate());
  if (result(w.read(match)) !== 0) throw Error("distinct identity");
  function invalid() {
    w.edit((d) => {
      d.derive(
        // @ts-expect-error A structured result needs its own comparison.
        prior,
        (value: Panel) => value,
        [0],
        [accepted(prior, (v) => v, meaningful)],
        (v) => v,
      );
    });
    // @ts-expect-error A structured value needs a comparison or a scalar selection.
    accepted(prior);
    // @ts-expect-error A selector cannot assume the source has an unrelated property.
    accepted(prior, (p: { area: number }) => p.area);
  }
  void invalid;
}

const stage = createWorld(Symbol());
const number = (initial: number) =>
  result(stage.install({ id: Symbol(), initial }));
const x = number(2),
  previous = number(0),
  present = number(0);
let before = 0,
  now = 0;
const history: string[] = [];
const summary = result(stage.install({ id: Symbol(), initial: "" }));
result(
  stage.edit((d) => {
    d.derive(
      previous,
      (n: number) => {
        before++;
        return 2 * n;
      },
      [0],
      [accepted(x)],
      (n) => n,
    );
    d.derive(
      present,
      (n: number) => {
        now++;
        return 2 * n;
      },
      [0],
      [current(x)],
      (n) => n,
    );
    d.derive(
      summary,
      (data: string) => {
        history.push(data);
        return data;
      },
      [0, 1],
      [accepted(x), current(x)],
      (a, b) => [a, b].join(),
    );
    d.derive(
      x,
      (n: number) => Math.min(n + 1, 3),
      [0],
      [accepted(x)],
      (n) => n,
    );
  }),
);
result(stage.calculate());
if (
  result(stage.read(previous)) !== 4 ||
  result(stage.read(present)) !== 6 ||
  !stage.needsCalculation
)
  throw Error("early delay");
result(stage.calculate());
if (
  history.join("/") !== "2,3/3,3" ||
  before !== 2 ||
  now !== 1 ||
  stage.needsCalculation
)
  throw Error("timing by role");
const a = number(2),
  product = number(0),
  observed = number(0);
result(
  stage.edit((d) => {
    d.derive(
      product,
      (n: number) => 2 * n,
      [0],
      [accepted(a)],
      (n) => n,
    );
    d.derive(
      observed,
      ([old, next]: readonly [number, number]) => old * 100 + next,
      [0, 1],
      [accepted(product), current(product)],
      (o, n) => [o, n],
    );
  }),
);
result(stage.calculate());
result(stage.calculate());
result(stage.set(product, 99));
result(stage.calculate());
if (result(stage.read(observed)) !== 9904 || result(stage.read(product)) !== 4)
  throw Error("lost current producer after override");

const final = number(0);
let downstream = 0;
result(
  stage.edit((d) => {
    d.derive(
      final,
      (v: number) => {
        downstream++;
        return v + 1;
      },
      [0],
      [current(product)],
      (v) => v,
    );
  }),
);
result(stage.calculate());
result(
  stage.edit((d) => {
    d.set(a, 4);
    d.set(product, 8);
  }),
);
result(stage.calculate());
if (result(stage.read(final)) !== 9) throw Error("override masked new result");
result(stage.set(product, 99));
result(stage.calculate());
if (downstream !== 2 || result(stage.read(final)) !== 9)
  throw Error("override invented a result change");

for (const override of [false, true]) {
  const w = createWorld(Symbol());
  const src = result(w.install({ id: Symbol(), initial: 3 }));
  const box = result(
    w.install({ id: Symbol(), initial: { n: 0 } }, (v) => ({ ...v })),
  );
  const output = result(w.install({ id: Symbol(), initial: 0 }));
  type Box = { n: number };
  const copies: Box[] = [];
  result(
    w.edit((d) => {
      d.derive(
        whole(box, (a, b) => a.n === b.n),
        (n: number) => ({ n: 2 * n }),
        [0],
        [accepted(src)],
        (n) => n,
      );
      d.derive(
        output,
        (value: Box) => {
          copies.push(value);
          return value.n + 1;
        },
        [0],
        [
          current(
            box,
            (v) => v,
            (a: Box, b: Box) => a.n === b.n,
          ),
        ],
        (v) => v,
      );
    }),
  );
  result(w.calculate());
  const sample = copies[0];
  if (!sample || sample.n !== 6 || result(w.read(output)) !== 7)
    throw Error("first reading");
  sample.n = 8;
  if (result(w.read(box)).n !== 6) throw Error("leaked capture");
  result(w.set(src, 4));
  if (override) {
    result(w.set(box, { n: -1 }));
    result(w.set(box, { n: 8 }));
  }
  result(w.calculate());
  if (copies.length !== 2 || result(w.read(output)) !== 9 || w.needsCalculation)
    throw Error("changed comparison through user snapshot");
}

for (const external of [true, false]) {
  type Box = { n: number };
  const w = createWorld(Symbol());
  const source = result(w.install({ id: Symbol(), initial: 3 }));
  const output = result(w.install({ id: Symbol(), initial: 0 }));
  let held: Box = { n: 0 };
  const box = external
    ? result(
        w.admit<Box>(() => ({
          read: () => ({ ...held }),
          retire() {},
          prepare(value) {
            const next = { ...value };
            return {
              read: () => ({ ...next }),
              publish() {
                held = next;
              },
            };
          },
        })),
      )
    : result(w.install({ id: Symbol(), initial: held }, (v) => ({ ...v })));
  const observed: Box[] = [];
  let refuse = false;
  result(
    w.edit((d) => {
      d.derive(
        whole(box, (a, b) => a.n === b.n),
        (n: number) => ({ n: 2 * n }),
        [0],
        [accepted(source)],
        (n) => n,
      );
      const input = current(
        box,
        (b) => b,
        (a: Box, b: Box) => {
          observed.push(a);
          return a.n === b.n;
        },
      );
      d.derive(
        output,
        (v: number) => {
          if (refuse) throw Error("retry");
          return v + 1;
        },
        [0],
        [input],
        (b) => b.n,
      );
    }),
  );
  result(w.calculate());
  result(w.set(source, 4));
  result(w.set(box, { n: 99 }));
  refuse = true;
  const retry = w.calculate();
  const before = observed[0];
  if (
    retry.accepted ||
    !before ||
    before.n !== 6 ||
    result(w.read(output)) !== 7
  )
    throw Error("failed override");
  before.n = 8;
  refuse = false;
  result(w.calculate());
  if (result(w.read(output)) !== 9 || w.needsCalculation)
    throw Error("reused caller comparison");
}

const independent = number(0);
const other = number(0);
let block = false;
result(
  stage.edit((d) => {
    d.derive(
      other,
      (n: number) => {
        if (block) throw Error("unrelated");
        return n;
      },
      [0],
      [accepted(independent)],
      (v) => v,
    );
  }),
);
result(stage.calculate());
const priorCalls = downstream;
result(stage.set(product, 99));
result(stage.set(independent, 1));
block = true;
if (stage.calculate().accepted) throw Error("unrelated calculation must fail");
block = false;
result(stage.calculate());
if (downstream !== priorCalls || result(stage.read(final)) !== 9)
  throw Error("lost scalar comparison on retry");
