import {
  accepted,
  createTimedWorld,
  type Flow,
  type Interval,
  type Receiver,
  type Evolution,
  type TimedEdit,
  type Quantity,
} from "@promptctl/candymotion";
import { drag, type Air, type Impulse } from "./drag.js";
import { result } from "./result.js";

const always = { source: "push", decide: () => "once" as const };
const copy = (value: Impulse) => ({ ...value });
const impulse = (value: number): Impulse => ({ unit: "N s", value });
const step = { unit: "simulation ms", value: 100 } as const;
const scope = Symbol();
const w = createTimedWorld(scope, step);
const value = (initial: number) => result(w.install({ id: Symbol(), initial }));
function account(initial: number, scale = 1) {
  const output = value(initial * scale);
  let refuse = false,
    calls = 0;
  const receiver: Receiver<Flow<Impulse>, number> = {
    receive(items) {
      calls++;
      if (refuse) throw Error("locked");
      const change = items.reduce(
        (sum, item) =>
          sum + (item.direction === "debit" ? -1 : 1) * item.amount.value,
        0,
      );
      Object.assign(items[0].amount, { value: 99 });
      return scale * change;
    },
  };
  const rule: Evolution<number, number | undefined, readonly [number]> = {
    initial: initial * scale,
    evolve(before, change) {
      const next = before + (change ?? 0);
      return { next, output: [next], needs: [] };
    },
  };
  const [port] = result(
    w.edit((d) => [d.receive([output], receiver, rule)] as const),
  );
  return {
    port,
    lock(on: boolean) {
      refuse = on;
    },
    get calls() {
      return calls;
    },
    get amount() {
      return result(w.read(output)) / scale;
    },
  };
}
const a = account(10),
  b = account(1, 1000);
const amount = value(4);
const route = { from: a.port, to: b.port };
const [push] = result(
  w.edit(
    (d) =>
      [
        d.contribute(
          route,
          always,
          impulse,
          [0],
          [accepted(amount)],
          (n) => n,
          copy,
        ),
      ] as const,
  ),
);
for (const end of [a, b]) {
  end.lock(true);
  const before = w.revision;
  const refusal = w.time.advance(1);
  if (
    refusal.accepted ||
    refusal.completed ||
    w.revision !== before ||
    refusal.transfers.length ||
    a.amount !== 10 ||
    b.amount !== 1
  )
    throw Error("one-sided change");
  end.lock(false);
}
const done = w.time.advance(1);
result(done);
const [record] = done.transfers;
if (
  done.transfers.length !== 1 ||
  record?.from !== a.port ||
  record.to !== b.port ||
  record.source !== "push" ||
  (record.amount as Impulse).value !== 4 ||
  Number(a.amount) !== 6 ||
  Number(b.amount) !== 5
)
  throw Error("wrong balance");
if (w.withdraw(a.port).accepted || w.withdraw(b.port).accepted)
  throw Error("unowned endpoint");
result(w.withdraw(push));
const invalid = w.edit((d) => {
  d.contribute(
    { from: a.port, to: a.port },
    always,
    impulse,
    [0],
    [accepted(amount)],
    (n) => n,
    copy,
  );
});
if (invalid.accepted) throw Error("self exchange");

const times: number[] = [];
const wind: Air = {
  sample(_point, time) {
    times.push(time.value);
    return { unit: "m/s", value: 4 };
  },
};
const air = result(w.install({ id: Symbol(), initial: wind }, (v) => v));
const dust = value(0),
  ember = value(6);
const input = (speed: number, wind: Air, { step, start }: Interval) =>
  ({
    motion: {
      position: { frame: "world", x: speed, y: 1 },
      velocity: { unit: "m/s", value: speed },
    },
    wind,
    time: start,
    duration: { unit: "simulation s", value: step.value / 1000 },
  }) as const;
for (const reverse of [false, true]) {
  const field = account(0),
    left = account(0),
    right = account(0);
  const [one, two] = result(
    w.edit((d) => {
      const send = (to: typeof left.port, speed: typeof dust) =>
        d.contribute(
          { from: field.port, to },
          { source: "drag", decide: () => "once" },
          drag,
          ["speed", "air"],
          { speed: accepted(speed), air: accepted(air, (v) => v, Object.is) },
          input,
          copy,
        );
      return reverse
        ? ([send(right.port, ember), send(left.port, dust)] as const)
        : ([send(left.port, dust), send(right.port, ember)] as const);
    }),
  );
  const tick = w.time.advance(1);
  result(tick);
  if (
    times.splice(0).join() !==
      [w.time.tick.value - 1, w.time.tick.value - 1].join() ||
    tick.transfers.length !== 2 ||
    left.amount !== 0.4 ||
    right.amount !== -0.2 ||
    field.amount !== -0.2 ||
    field.calls !== 1 ||
    left.calls !== 1 ||
    right.calls !== 1
  )
    throw Error("independent reaction");
  result(
    w.edit((d) => {
      d.withdraw(one);
      d.withdraw(two);
      d.withdraw(field.port);
    }),
  );
  const prescribed = value(0);
  const receive: Receiver<Impulse, number> = {
    receive: (items) => items[0].value,
  };
  const [body] = result(
    w.edit(
      (d) =>
        [
          d.receive([prescribed], receive, {
            initial: 0,
            evolve: (_, n) => ({ next: 0, output: [n ?? 0], needs: [] }),
          }),
        ] as const,
    ),
  );
  const [source] = result(
    w.edit(
      (d) =>
        [
          d.contribute(
            body,
            always,
            drag,
            [0, 1],
            [accepted(dust), accepted(air, (v) => v, Object.is)],
            input,
            copy,
          ),
        ] as const,
    ),
  );
  const external = w.time.advance(1);
  result(external);
  if (
    times.splice(0).join() !== String(w.time.tick.value - 1) ||
    external.transfers.length !== 1 ||
    external.transfers[0]?.from ||
    result(w.read(prescribed)) !== 0.4 ||
    field.calls !== 1
  )
    throw Error("reaction to a prescribed field");
  result(w.withdraw(source));
}
function wrong(d: TimedEdit<typeof scope>) {
  const sampling = { from: air, to: a.port };
  d.contribute(
    // @ts-expect-error A sampling field cannot accept a reaction.
    sampling,
    always,
    impulse,
    [0],
    [accepted(amount)],
    Number,
    copy,
  );
  const force = (value: number): Quantity<"N"> => ({ unit: "N", value });
  // @ts-expect-error Neither endpoint consumes a force.
  d.contribute(route, always, force, [0], [accepted(amount)], Number, copy);
}
void wrong;
