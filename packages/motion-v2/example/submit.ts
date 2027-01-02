import {
  createTimedWorld,
  propose,
  portion,
  whole,
  type Portion,
  type Evolution,
  type Quantity,
  type Receiver,
  type Receiving,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { ms } from "./drive.js";

const step = { unit: "simulation ms", value: 100 } as const;
type Amount = Quantity<"N"> | Quantity<"N s">;
function copy(q: Amount): Amount {
  return { ...q };
}
const scope = Symbol();
const w = createTimedWorld(scope, step);
const input = result(w.install({ id: Symbol(), initial: 0 }));
const trace: string[] = [];
let refuse = true;
const receiver: Receiver<Amount, readonly Amount[]> = {
  receive(batch) {
    trace.push(batch.map((q) => q.value + q.unit).join());
    const amounts = batch.map(copy);
    Object.assign(batch[0], { value: 99 });
    if (refuse) throw Error("locked");
    return amounts;
  },
};
const integrate: Evolution<
  number,
  readonly Amount[] | undefined,
  readonly [number]
> = {
  initial: 0,
  evolve(prior, amounts, { step, end }) {
    const n = (amounts ?? []).reduce(
      (n, q) => n + q.value * (q.unit === "N" ? step.value / 1000 : 1),
      prior,
    );
    return {
      next: n,
      output: [n],
      needs: end.value === 1 ? [{ kind: "advance", cause: "moving" }] : [],
    };
  },
};
const force = { unit: "N" as const, value: 2 };
const [body] = result(
  w.edit((d) => {
    const body = d.receive([input], receiver, integrate);
    d.submit(body, "wind", force, copy);
    return [body] as const;
  }),
);
force.value = 7;
result(w.calculate());
result(w.time.pause());
result(w.time.elapse(ms(500)));
if (trace.length) throw Error("early delivery");
result(w.time.resume());
const failed = w.time.elapse(ms(100));
if (
  failed.accepted ||
  failed.cause !== "provider refused" ||
  failed.target !== body ||
  failed.transfers.length ||
  failed.tick.value ||
  result(w.read(input)) !== 0
)
  throw Error("spent refused input");
refuse = false;
result(w.install({ id: Symbol(), initial: "unrelated" }));
const first = w.time.elapse(ms(0));
result(first);
const [receipt] = first.transfers;
if (
  !receipt ||
  receipt.to !== body ||
  receipt.source !== "wind" ||
  receipt.revision !== first.revision ||
  receipt.interval.start.value !== 0 ||
  receipt.interval.end.value !== 1 ||
  JSON.stringify(receipt.amount) !== JSON.stringify({ unit: "N", value: 2 }) ||
  result(w.read(input)) !== 0.2
)
  throw Error("lost or mutated force");
const free = w.time.advance(2);
result(free);
if (
  free.transfers.length ||
  result(w.read(input)) !== 0.2 ||
  trace.join() !== "2N,2N"
)
  throw Error("reused load while coasting");
const impulse = { unit: "N s", value: 2 } as const;
for (const expected of [2.2, 4.2]) {
  result(w.edit((d) => d.submit(body, "strike", impulse, copy)));
  const run = w.time.advance(2);
  result(run);
  if (
    run.transfers.length !== 1 ||
    run.transfers[0]?.source !== "strike" ||
    result(w.read(input)) !== expected
  )
    throw Error("integrated impulse twice");
}
// A second accepted submission during reduction must survive a retry.
let enqueue = true;
const dst = result(w.install({ id: Symbol(), initial: 0 }));
const switcher: Receiver<number, number> = {
  receive(batch: readonly [number, ...number[]]) {
    if (enqueue) {
      enqueue = false;
      result(w.edit((change) => change.submit(body, "nested", impulse, copy)));
    }
    return batch[0];
  },
};
const [pilot] = result(
  w.edit(
    (d) =>
      [
        d.receive([dst], switcher, {
          initial: 0,
          evolve: (n: number, v: number | undefined) => ({
            next: n + 1,
            output: [v ?? 0] as const,
            needs: [],
          }),
        }),
      ] as const,
  ),
);
result(w.edit((d) => d.submit(pilot, "trigger", 1)));
const interrupted = w.time.advance(1);
if (
  interrupted.accepted ||
  interrupted.cause !== "stale calculation" ||
  interrupted.transfers.length ||
  result(w.read(dst)) !== 0
)
  throw Error("lost reentrant submission");
const retry = w.time.advance(1);
result(retry);
if (
  retry.transfers.length !== 2 ||
  result(w.read(dst)) !== 1 ||
  result(w.read(input)) !== 6.2
)
  throw Error("failed submission retry");

// Both existing and local recipients must survive the complete edit.
const revision = w.revision;
let copies = 0;
const rejected = w.edit((d) => {
  d.submit(body, "retiring", impulse, (q) => {
    copies++;
    return copy(q);
  });
  d.withdraw(body);
});
if (
  rejected.accepted ||
  rejected.cause !== "inactive endpoint" ||
  copies ||
  w.revision !== revision
)
  throw Error("acquired for retired receiver");
const other = createTimedWorld(scope, step);
const foreign = other.edit((d) => d.submit(body, "foreign", impulse, copy));
if (foreign.accepted || foreign.cause !== "inactive endpoint")
  throw Error("foreign recipient");
result(w.edit((d) => d.submit(body, "pending", impulse, copy)));
result(w.withdraw(body));
const retired = w.edit((d) => d.submit(body, "stale", impulse, copy));
const idle = w.time.advance(1);
if (
  retired.accepted ||
  retired.cause !== "inactive endpoint" ||
  idle.transfers.length ||
  result(w.read(input)) !== 6.2
)
  throw Error("retired recipient");
function invalid(forceOnly: Receiving<typeof scope, Quantity<"N">>) {
  w.edit((d) => {
    // @ts-expect-error An impulse is not a force.
    d.submit(forceOnly, "strike", impulse, copy);
    // @ts-expect-error A readable quantity cannot receive an impulse.
    d.submit(input, "strike", impulse, copy);
    // @ts-expect-error Structured submissions need a retention policy.
    d.submit(body, "strike", impulse);
  });
}
void invalid;

// Both copies are author code. Retirement between them, or during the
// second one, invalidates a selected receiver before its admission rule.
for (const retireAt of [1, 2, 0]) {
  const world = createTimedWorld(Symbol(), step);
  let copies = 0,
    validations = 0;
  const reading = result(world.install({ id: Symbol(), initial: 0 }));
  const unrelated = result(world.install({ id: Symbol(), initial: 0 }));
  const [port] = result(
    world.edit(
      (d) =>
        [
          d.receive(
            [reading],
            {
              receive: receiver.receive,
              validateSubmission() {
                validations++;
                if (retireAt) throw Error("retired receiver");
              },
            },
            integrate,
          ),
        ] as const,
    ),
  );
  const outcome = world.edit((d) =>
    d.submit(port, "load", impulse, (q) => {
      if (++copies === retireAt)
        result(
          world.edit((e) => {
            e.withdraw(port);
            e.withdraw(reading);
          }),
        );
      if (!retireAt && copies === 2)
        result(
          world.edit((e) => {
            e.install({ id: Symbol(), initial: 1 });
            e.set(unrelated, 4);
          }),
        );
      return copy(q);
    }),
  );
  if (retireAt) {
    if (
      outcome.accepted ||
      outcome.cause !== "inactive endpoint" ||
      outcome.target !== port ||
      validations ||
      copies !== retireAt
    )
      throw Error("validation after retirement");
  } else {
    result(outcome);
    if (validations !== 1 || result(world.read(unrelated)) !== 4)
      throw Error("unrelated change rejected");
  }
  result(world.dispose());
}

// Independent destinations. Input-only validation must never read storage.
// An installed constraint observes just its chosen output in the final edit.
for (const select of [true, false]) {
  const world = createTimedWorld(Symbol(), step);
  let reads = 0,
    checks = 0;
  const value = result(world.install({ id: Symbol(), initial: 1 }));
  const other = result(
    world.admit<number>(() => ({
      read() {
        reads++;
        throw Error("unrelated provider");
      },
      prepare() {
        throw Error("unused");
      },
      retire() {},
    })),
  );
  let selected = 0;
  const guarded: Receiver<number, number, readonly [number, number]> = {
    receive: (q) => q[0],
    validateSubmission: select
      ? {
          output: 0,
          get check() {
            if (++selected !== 1) throw Error("reselected rule");
            return (q: number, max: number): undefined => {
              checks++;
              if (q > max) throw Error("over capacity");
            };
          },
        }
      : () => {
          checks++;
        },
  };
  if (propose({ receiver: guarded, inputs: [2] }) !== 2 || checks)
    throw Error("direct reduction required a world");
  const reject = () =>
    propose({
      receiver: guarded,
      inputs: [
        // @ts-expect-error A direct quantity must still match its receiver.
        "2",
      ],
    });
  void reject;
  const [port] = result(
    world.edit(
      (d) =>
        [
          d.receive([value, other], guarded, {
            initial: 0,
            evolve: (next) => ({ next, output: [1, 2], needs: [] }),
          }),
        ] as const,
    ),
  );
  result(world.edit((d) => d.submit(port, "use", 1)));
  if (checks !== 1 || reads)
    throw Error("unchecked submission or unrelated output read");
  const debit = world.set(value, 0);
  if (debit.accepted === select || reads || selected !== Number(select))
    throw Error("ignored pending requirement");
  result(world.dispose());
}

// A check sees the previously accepted value even if this solver only
// ever writes strings. A selected column has the same obligation.
{
  type Entry = number | string;
  const world = createTimedWorld(scope, step);
  const cell = result(world.install<Entry>({ id: Symbol(), initial: 123 }));
  const row = result(
    world.install<{ label: Entry }>(
      { id: Symbol(), initial: { label: 456 } },
      (v) => ({ ...v }),
    ),
  );
  const all = whole(cell, Object.is);
  const label = portion<typeof scope, { label: Entry }, Entry>(row, {
    start: 0,
    end: 1,
    read: (r) => r.label,
    replace: (_, label: Entry) => ({ label }),
  });
  // @ts-expect-error Either reading can still be a number.
  const strings: Portion<typeof scope, string> = all;
  // @ts-expect-error The same applies to a partial reading.
  const letters: Portion<typeof scope, string> = label;
  void strings;
  void letters;

  const seen: Entry[] = [];
  const rule: Receiver<number, number, readonly [Entry]> = {
    receive: ([q]) => q,
    validateSubmission: {
      output: 0,
      check(_, value) {
        seen.push(value);
      },
    },
  };
  for (const target of [all, label]) {
    const [port] = result(
      world.edit(
        (d) =>
          [
            d.receive([target], rule, {
              initial: 0,
              evolve: (next) => ({ next, output: ["hello"], needs: [] }),
            }),
          ] as const,
      ),
    );
    result(world.edit((d) => d.submit(port, "label", 1)));
  }
  result(world.time.advance(1));
  if (
    seen[0] !== 123 ||
    seen[1] !== 456 ||
    result(world.read(cell)) !== "hello" ||
    result(world.read(row)).label !== "hello"
  )
    throw Error("selected output mismatch");
  result(world.dispose());
}

// A callable provider may have an unrelated signature of its own.
// Only its declared output check validates this submission.
{
  const world = createTimedWorld(scope, step);
  const cell = result(world.install<number>({ id: Symbol(), initial: 1 }));
  const receive = ([n]: readonly [number, ...number[]]) => n;
  const limit = Object.assign((label: string) => "Limit: " + label, {
    output: 0 as const,
    check(n: number, max: number): undefined {
      if (n > max) throw Error("full");
    },
  });
  const evolution: Evolution<number, number | undefined, readonly [number]> = {
    initial: 0,
    evolve: (next, v) => ({ next, output: [v ?? 0], needs: [] }),
  };
  const missing = world.edit((d) => {
    const port = d.receive(
      [cell],
      {
        receive,
        get validateSubmission(): typeof limit {
          throw Error("unavailable");
        },
      },
      evolution,
    );
    d.submit(port, "input", 1);
  });
  if (missing.accepted || missing.cause !== "provider refused")
    throw Error("missing check");
  const [port] = result(
    world.edit(
      (d) =>
        [
          d.receive([cell], { receive, validateSubmission: limit }, evolution),
        ] as const,
    ),
  );
  if (world.edit((d) => d.submit(port, "input", 10)).accepted)
    throw Error("limit bypass");
  result(world.edit((d) => d.submit(port, "input", 1)));
  if (
    propose({
      receiver: {
        receive,
        validateSubmission(n: number) {
          if (n > 1) throw Error("not installed");
        },
      },
      inputs: [2],
    }) !== 2 ||
    propose({
      receiver: { receive, continuation: { exact: (n: number) => n } },
      inputs: [3],
    }) !== 3
  )
    throw Error("inline receiver");
  result(world.dispose());
}

// A paint pass reserves one colour change per slot in this interval.
// Two independent printers can address their respective first slots.
{
  const world = createTimedWorld(Symbol(), step);
  const slot = Symbol();
  const unit: Receiver<number, number> = {
    receive: (amounts) => amounts.reduce((a, b) => a + b),
    submissionKey: (n) => (n > 0 ? slot : undefined),
  };
  const print: Evolution<number, number | undefined, readonly [number]> = {
    initial: 0,
    evolve(prior, amount) {
      const next = prior + (amount ?? 0);
      return { next, output: [next], needs: [] };
    },
  };
  const [a, b, left, right] = result(
    world.edit((d) => {
      const a = d.install({ id: Symbol(), initial: 0 }),
        b = d.install({ id: Symbol(), initial: 0 });
      return [
        a,
        b,
        d.receive([a], unit, print),
        d.receive([b], unit, print),
      ] as const;
    }),
  );
  result(
    world.edit((d) => {
      d.submit(left, "red", 7);
      d.submit(right, "blue", 3);
      d.submit(left, "erase", -1);
      d.submit(left, "erase", -1);
    }),
  );
  if (world.edit((d) => d.submit(left, "green", 9)).accepted)
    throw Error("duplicate slot");
  result(world.time.advance(1));
  result(world.edit((d) => d.submit(left, "green", 9)));
  result(world.time.advance(1));
  if (result(world.read(a)) !== 14 || result(world.read(b)) !== 3)
    throw Error("lost multiplicity or carried the key across intervals");
  result(world.dispose());
}

// Editing an unrelated output must not capture a pending structured input.
// The selected output still validates it, including when capture can fail.
{
  const world = createTimedWorld(Symbol(), step);
  const a = result(world.install({ id: Symbol(), initial: 0 }));
  const b = result(world.install({ id: Symbol(), initial: 1 }));
  let copies = 0,
    checks = 0,
    fail = false;
  const forbidden = new Set([
    Symbol.for("@promptctl/candymotion/after-outputs"),
    Symbol.for("@promptctl/candymotion/submission-target"),
  ]);
  const receiver = new Proxy(
    {
      receive: (xs: readonly [{ value: number }, ...{ value: number }[]]) =>
        xs[0].value,
      validateSubmission: {
        output: 0 as const,
        check(v: { value: number }, minimum: number): undefined {
          checks++;
          if (v.value < minimum) throw Error("too small");
        },
      },
    },
    {
      get(target, key, self) {
        if (forbidden.has(key as symbol))
          throw Error("undeclared private read");
        return Reflect.get(target, key, self);
      },
    },
  );
  const [port] = result(
    world.edit(
      (d) =>
        [
          d.receive([a, b], receiver, {
            initial: undefined,
            evolve: (next, v) => ({
              next,
              output: [v ?? 0, 1] as const,
              needs: [],
            }),
          }),
        ] as const,
    ),
  );
  result(
    world.edit((d) =>
      d.submit(port, "value", { value: 4 }, (v) => {
        copies++;
        if (fail) throw Error("copy unavailable");
        return { ...v };
      }),
    ),
  );
  copies = 0;
  checks = 0;
  fail = true;
  result(world.set(b, 5));
  if (copies || checks) throw Error("unrelated output captured input");
  fail = false;
  if (world.set(a, 5).accepted)
    throw Error("selected output escaped validation");
  result(world.time.advance(1));
  if (result(world.read(a)) !== 4) throw Error("pending input was consumed");
  result(world.dispose());
}
