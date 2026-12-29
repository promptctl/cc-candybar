import {
  createWorld,
  accepted,
  type Assembly,
  type Operation,
  type Quantity,
  type Reading,
} from "@promptctl/candymotion";

import { result } from "./result.js";

// The helper knows the shape of the measurements before it knows which
// world will use them. Generic scope must not erase a resolved value.
function measurements<W extends symbol>(d: Assembly<W, false>) {
  const value = d.install({ id: Symbol(), initial: 3 });
  const label = d.install({ id: Symbol(), initial: "wide" });
  const output = d.install({ id: Symbol(), initial: 0 });
  if (false) {
    // @ts-expect-error The local label still supplies text.
    d.bind(twice, ["width"], { width: label }, (n) => n);
    // @ts-expect-error Timing the same reading cannot change its type.
    d.derive(output, twice, [0], [accepted(label)], (n) => n);
  }
  d.derive(output, twice, [0], [accepted(value)], (n) => n);
  return [
    output,
    d.bind(twice, ["width"], { width: value }, (n) => n),
  ] as const;
}

const stage = Symbol("stage"),
  span = Symbol("span");
const world = createWorld(stage);
const twice: Operation<number, number> = (width) => 2 * width;
let selections = 0,
  reads = 0,
  labelReads = 0;
const width = result(
  world.admit(() => {
    let stored = 3;
    return {
      read() {
        reads++;
        return stored;
      },
      prepare(next: number) {
        return {
          read: () => next,
          publish() {
            stored = next;
          },
        };
      },
      retire() {},
    };
  }),
);
const label = result(
  world.install({ id: Symbol(), initial: { text: "queue" } }, (v) => {
    labelReads++;
    return { ...v };
  }),
);
class Panel {
  constructor(private readonly cache: Reading<typeof stage, number>) {}
  get [span]() {
    selections++;
    return this.cache;
  }
  get label(): never {
    throw Error("accessed unrelated data");
  }
}
const narrow: { [span]: typeof width } = Object.assign(
  { [span]: width },
  { label },
);
const first = result(world.bind(twice, ["width"], { width }, (n) => n));
const second = result(world.bind(twice, [span], new Panel(width), (n) => n));
const third = result(world.bind(twice, [span], narrow, (n) => n));
const before = world.revision;
const captured = labelReads;
for (const query of [first, second, third]) {
  const value = world.evaluate(query);
  if (result(value) !== 6 || value.revision !== before || twice(3) !== 6)
    throw Error("wrong reading");
}
if (
  selections !== 1 ||
  reads !== 3 ||
  labelReads !== captured ||
  before !== world.revision
)
  throw Error("unrelated work");
result(world.set(label, { text: "done" }));
result(world.withdraw(label));
result(world.set(width, 4));
for (const query of [first, second, third]) {
  if (result(world.evaluate(query)) !== 8 || world.withdraw(width).accepted)
    throw Error("lost width");
  result(world.withdraw(query));
  if (world.evaluate(query).accepted) throw Error("stale query");
}
if (selections !== 1) throw Error("selected again");

const peer = createWorld(stage);
const foreign = result(peer.install({ id: Symbol(), initial: 3 }));
const rule = { role: span, accepts: (n: number) => n > 5 } as const;
const revision = world.revision;
for (const [outcome, cause] of [
  [
    world.bind(twice, [span], { [span]: undefined }, (n) => n),
    "missing endpoint",
  ],
  [
    world.bind(twice, [span, span], { [span]: width }, (n) => n),
    "duplicate role",
  ],
  [
    world.bind(twice, [rule], { [span]: width }, (n) => n),
    "incompatible endpoint",
  ],
  [
    world.bind(twice, [span], { [span]: foreign }, (n) => n),
    "inactive endpoint",
  ],
] as const) {
  if (
    outcome.accepted ||
    outcome.cause !== cause ||
    outcome.role !== span ||
    revision !== world.revision
  )
    throw Error("invalid use");
}
for (const q of [
  world.bind(twice, [0], { "0": width }, (n) => n),
  world.bind(twice, ["0"], { 0: width }, (n) => n),
]) {
  const query = result(q);
  if (result(world.evaluate(query)) !== 8) throw Error("numeric alias");
  result(world.withdraw(query));
}
function dynamic(key: string) {
  const readings: Record<string, Reading<typeof stage, number>> = { width };
  return result(world.bind(twice, [key], readings, (n) => n));
}
const byName = dynamic("width");
if (result(world.evaluate(byName)) !== 8) throw Error("dynamic key");
result(world.withdraw(byName));
const old = result(world.bind(twice, [0], [width], (n) => n));
const [next, bound] = result(
  world.edit((d) => {
    const fresh = d.replace(width, { id: Symbol(), initial: 5 });
    const updated = d.bind(twice, ["width"], { width: fresh, label }, (n) => n);
    d.withdraw(old);
    return [fresh, updated] as const;
  }),
);
if (
  world.bind(twice, [0], [width], (n) => n).accepted ||
  world.evaluate(old).accepted ||
  result(world.evaluate(bound)) !== 10 ||
  world.withdraw(next).accepted
)
  throw Error("replaced query");
result(world.withdraw(bound));
result(world.withdraw(next));

type Time = Quantity<"ms">;
const fade: Operation<Time, number> = (time) => 1 - time.value / 200;
const instant = (value: number): Time => ({ unit: "ms", value });
const time = result(
  world.install({ id: Symbol(), initial: instant(0) }, (v) => ({ ...v })),
);
const opacity = result(world.bind(fade, ["time"], { time }, (t) => t));
for (const [ms, expected] of [
  [0, 1],
  [100, 0.5],
  [200, 0],
  [100, 0.5],
  [0, 1],
] as const) {
  result(world.set(time, instant(ms)));
  if (
    result(world.evaluate(opacity)) !== expected ||
    fade(instant(ms)) !== expected
  )
    throw Error("retained time");
}
result(world.dispose());
if (world.evaluate(opacity).accepted) throw Error("ended query");

function invalid(
  ticks: Reading<typeof stage, Quantity<"ticks">>,
  name: string,
  key: symbol,
  position: number,
) {
  const text = (s: string) => s.toUpperCase();
  // @ts-expect-error A runtime name does not promise a string reading.
  world.bind(text, [name], { width }, (v) => v);
  // @ts-expect-error An arbitrary symbol cannot establish a text value.
  world.bind(text, [key], { [span]: width }, (v) => v);
  // @ts-expect-error An arbitrary index cannot establish a text value.
  world.bind(text, [position], { 0: width }, (v) => v);
  // @ts-expect-error A decimal key still selects a numeric reading.
  world.bind(text, [0], { "0": width }, (n) => n);
  // @ts-expect-error Same numeric reading through the other spelling.
  world.bind(text, ["0"], { 0: width }, (n) => n);
  // @ts-expect-error Simulation ticks do not express presentation time.
  world.bind(fade, ["time"], { time: ticks }, (t) => t);
  // @ts-expect-error A query does not supply a value location.
  world.set(bound, 3);
  // @ts-expect-error Reading requires a value location.
  world.read(bound);
  // @ts-expect-error Missing role.
  world.bind(twice, ["width"], { label }, (n) => n);
  // @ts-expect-error Width must project a number.
  world.bind(twice, ["width"], { width: label }, (n) => n);
  // @ts-expect-error An ordinary admission is not a calculation.
  world.evaluate(width);
}
void invalid;

function indexed(name: string, index: number) {
  const stage = createWorld(Symbol());
  const qty = result(stage.install({ id: Symbol(), initial: 3 }));
  const word = result(stage.install({ id: Symbol(), initial: "word" }));
  const all = { label: word, width: qty };
  const narrow: { label: typeof word } = all;
  const check = { role: name, accepts: (s: string) => s.startsWith("w") };
  const upper = (s: string) => s.toUpperCase();
  const dictionary: Record<string, typeof word> = { label: word };
  const query = result(stage.bind(upper, [check], dictionary, (s) => s));
  const row = Object.assign([word] as const, { "-1": qty, "1.5": qty });
  const simple: readonly [typeof word] = row;
  const pos = result(stage.bind(upper, [0], row, (s) => s));
  if (
    result(stage.evaluate(query)) !== "WORD" ||
    result(stage.evaluate(pos)) !== "WORD"
  )
    throw Error("proven lookup");
  const indexed = { "0": qty, "1": word };
  const exposed: Pick<typeof indexed, "0"> = indexed;
  if (name === "missing") {
    // @ts-expect-error A single numeric string key cannot witness all positions.
    stage.bind(twice, [index], exposed, (n) => n);
    // @ts-expect-error A numeric rule needs evidence for every possible position.
    stage.connect([{ role: index, accepts: (n: number) => n > 0 }], exposed);
    // @ts-expect-error A dynamic rule can select a hidden field of a different type.
    stage.bind(twice, [check], narrow, () => 1);
    // @ts-expect-error The same role needs proof for connections.
    stage.connect([check], narrow);
    // @ts-expect-error Arbitrary numeric properties are not tuple elements.
    stage.bind(upper, [index], row, (s) => s);
    // @ts-expect-error Narrowing cannot prove arbitrary numeric properties.
    stage.bind(upper, [index], simple, (s) => s);
    // @ts-expect-error The numeric spelling addresses a numeric property.
    stage.bind(upper, [-1], row, (s) => s);
    stage.edit((edit) => {
      const local = edit.install({ id: Symbol(), initial: "text" });
      // @ts-expect-error A local provider needs the same declared lookup.
      edit.connect([check], { label: local });
      // @ts-expect-error Queries on locals cannot bypass the rule either.
      edit.bind(twice, [check], { label: local }, () => 1);
    });
  }
}
indexed("label", 0);

const group = createWorld(stage);
const [calculated, measured] = result(group.edit(measurements));
result(group.calculate());
if (
  result(group.read(calculated)) !== 6 ||
  result(group.evaluate(measured)) !== 6
)
  throw Error("generic measurements");
result(group.dispose());
