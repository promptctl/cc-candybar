import {
  accepted,
  portion,
  current,
  createWorld,
  type InputAt,
  type Reading,
} from "@promptctl/candymotion";
import { result } from "./result.js";
const scope = Symbol(),
  measure = Symbol("measure");
const twice = (value: number) => 2 * value;
const add = (value: number) => value + 1;
for (const reverse of [false, true]) {
  const world = createWorld(scope);
  const [x, y, tail, label] = result(
    world.edit(
      (e) =>
        [
          e.install({ id: Symbol(), initial: 2 }),
          e.install({ id: Symbol(), initial: 0 }),
          e.install({ id: Symbol(), initial: 0 }),
          e.install({ id: Symbol(), initial: "unused" }),
        ] as const,
    ),
  );
  let selections = 0;
  class Sources {
    constructor(private readonly cache: Reading<typeof scope, number>) {}
    get [measure]() {
      selections++;
      return current(this.cache);
    }
    get spare(): never {
      throw Error("unexpected lookup");
    }
    label = accepted(label);
    unused = current(y);
  }
  const sources: { [measure]: InputAt<typeof scope, number> } = new Sources(x);
  const [producer, consumer] = result(
    world.edit((d) => {
      const first = () =>
        d.derive(x, add, ["value"], { value: accepted(x) }, (v) => v);
      const last = () => d.derive(y, twice, [measure], sources, (v) => v);
      if (reverse) {
        const c = last();
        return [first(), c] as const;
      }
      return [first(), last()] as const;
    }),
  );
  if (selections !== 1) throw Error("reselected provider");
  result(world.withdraw(label));
  if (world.withdraw(x).accepted || world.withdraw(y).accepted)
    throw Error("missing lifetimes");
  const at = world.revision;
  const missing = world.withdraw(producer);
  if (
    missing.accepted ||
    missing.cause !== "missing producer" ||
    missing.role !== measure ||
    missing.target !== x
  )
    throw Error("lost producer");
  const duplicate = world.edit((d) => {
    d.derive(x, twice, ["input"], { input: accepted(y) }, (n) => n);
  });
  if (
    duplicate.accepted ||
    duplicate.cause !== "competing writers" ||
    duplicate.target !== x
  )
    throw Error("competing writers");
  const loop = world.edit((d) => {
    d.withdraw(producer);
    d.derive(tail, twice, ["tail"], { tail: current(y) }, (n) => n);
    d.derive(x, add, ["feedback"], { feedback: current(y) }, (n) => n);
    d.admit<number>(() => {
      throw Error("prepared before order");
    });
  });
  if (
    loop.accepted ||
    loop.cause !== "current dependency cycle" ||
    loop.cycle.length !== 2 ||
    !loop.cycle.some((e) => e.role === measure) ||
    !loop.cycle.some((e) => e.role === "feedback")
  )
    throw Error("wrong cycle");
  const self = world.edit((d) => {
    d.derive(tail, add, ["loop"], { loop: current(tail) }, (v) => v);
  });
  if (
    self.accepted ||
    self.cause !== "current dependency cycle" ||
    self.cycle.length !== 1
  )
    throw Error("self cycle");
  const absent = world.edit((d) => {
    d.derive(tail, add, ["width"], { width: undefined }, (v) => v);
  });
  if (
    absent.accepted ||
    absent.cause !== "missing endpoint" ||
    absent.role !== "width" ||
    world.revision !== at ||
    selections !== 1
  )
    throw Error("lost prior graph");
  const [replacement] = result(
    world.edit((d) => {
      d.withdraw(producer);
      return [d.derive(x, add, [0], [accepted(x)], (v) => v)] as const;
    }),
  );
  result(
    world.edit((d) => {
      d.withdraw(replacement);
      d.withdraw(consumer);
      d.withdraw(x);
      d.withdraw(y);
    }),
  );
}

const stage = createWorld(scope);
const [first, second] = result(
  stage.edit((e) => {
    const a = e.install({ id: Symbol(), initial: 2 }),
      b = e.install({ id: Symbol(), initial: 0 });
    e.derive(b, twice, [0], [current(a)], (v) => v);
    e.derive(a, add, [0], [accepted(a)], (v) => v);
    return [a, b] as const;
  }),
);
if (stage.withdraw(first).accepted || stage.withdraw(second).accepted)
  throw Error("missing local lifetime");
function invalid(text: Reading<typeof scope, string>) {
  const changed = { ...accepted(text), source: first };
  // @ts-expect-error The resulting input is numeric even after a spread.
  const mixed: InputAt<typeof scope, string> = changed;
  void mixed;
  stage.edit((d) => {
    const asText = d.install({ id: Symbol(), initial: "" });
    const textPart = portion(asText, {
      start: 0,
      end: 1,
      read: (value: string) => value,
      replace: (_old: string, next: string) => next,
    });
    const readOnly: Reading<typeof scope, number> = first;
    // @ts-expect-error A partial destination cannot write to an unrelated reading.
    textPart.write(readOnly, d, "text");
    d.derive(
      asText,
      (s: string) => s.toUpperCase(),
      ["input"],
      // @ts-expect-error Spreading the declaration cannot grant a different source.
      { input: changed },
      (v) => v,
    );
    // @ts-expect-error The selected value must match the operation.
    d.derive(first, twice, [0], [accepted(text)], (v) => v);
    // @ts-expect-error A result needs a writable destination.
    d.derive(text, twice, [0], [accepted(first)], (v) => v);
    // @ts-expect-error The output must match its destination type.
    d.derive(first, String, [0], [accepted(first)], (v) => v);
  });
}
void invalid;

// A nested installation during acquisition can occupy the same output.
// Reusing an unconditionally cached ordering would overwrite the inner graph.
const other = result(stage.install({ id: Symbol(), initial: 1 }));
let released = 0;
const nested = stage.edit((d) => {
  d.derive(other, twice, [0], [accepted(first)], (v) => v);
  d.install({ id: Symbol(), initial: { width: 4 } }, (value) => {
    result(
      stage.edit((inner) => {
        inner.derive(other, add, [0], [accepted(first)], (v) => v);
      }),
    );
    return { ...value };
  });
  d.admit(() => ({
    read: () => 0,
    prepare: () => ({ read: () => 0, publish() {} }),
    retire() {
      released++;
    },
  }));
});
if (
  nested.accepted ||
  nested.cause !== "competing writers" ||
  released !== 1 ||
  stage.withdraw(other).accepted
)
  throw Error("lost nested producer");

// A generated assembly can exceed the host's recursion limit.
for (const reverse of [true, false]) {
  const w = createWorld(Symbol());
  const count = 8192;
  const [end] = result(
    w.edit((d) => {
      const chain = Array.from({ length: count + 1 }, () =>
        d.install({ id: Symbol(), initial: 0 }),
      );
      for (let index = 0; index < count; index++) {
        const i = reverse ? count - index : index + 1;
        const target = chain[i],
          previous = chain[i - 1];
        if (!target || !previous) throw Error("invalid chain");
        d.derive(
          target,
          add,
          [0],
          [i === 1 ? accepted(previous) : current(previous)],
          (v) => v,
        );
      }
      const final = chain[count];
      if (!final) throw Error("empty chain");
      return [final] as const;
    }),
  );
  result(w.calculate());
  if (result(w.read(end)) !== count) throw Error("truncated chain");
  result(w.dispose());
}
