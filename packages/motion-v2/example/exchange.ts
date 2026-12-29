import {
  accepted,
  createTimedWorld,
  skipContribution,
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
        d.transfer(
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
  d.transfer(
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

// A missing partner has no impulse measurement. A present partner can
// measure zero, which reaches both owners and has a transfer record.
{
  const partner = result(
    w.install<number | undefined>({ id: Symbol(), initial: undefined }),
  );
  let measurements = 0;
  const beforeA = a.calls,
    beforeB = b.calls;
  const [sender] = result(
    w.edit(
      (d) =>
        [
          d.transfer(
            route,
            always,
            (speed: number) => {
              measurements++;
              return impulse(speed);
            },
            [0],
            [accepted(partner)],
            (v) => v ?? skipContribution,
            copy,
          ),
        ] as const,
    ),
  );
  const absent = w.time.advance(1);
  result(absent);
  if (
    measurements ||
    absent.transfers.length ||
    a.calls !== beforeA ||
    b.calls !== beforeB ||
    w.time.wake
  )
    throw Error("measured missing partner");
  result(w.set(partner, 0));
  const present = w.time.advance(1);
  result(present);
  if (
    measurements !== 1 ||
    present.transfers.length !== 1 ||
    a.calls !== beforeA + 1 ||
    b.calls !== beforeB + 1 ||
    (present.transfers[0]!.amount as Impulse).value !== 0 ||
    a.amount !== 6 ||
    b.amount !== 5
  )
    throw Error("missing zero measurement");
  result(w.withdraw(sender));
  result(w.withdraw(partner));
}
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
        d.transfer(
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
  d.transfer(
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
  d.transfer(route, always, force, [0], [accepted(amount)], Number, copy);
}
void wrong;

{
  const live = createTimedWorld(scope, { unit: "simulation ms", value: 10 });
  const install = (initial: number) =>
    result(live.install({ id: Symbol(), initial }));
  const a = install(1),
    b = install(2),
    c = install(3),
    x = install(4);
  result(
    live.edit((d) => {
      const receiver: Receiver<number, number> = {
        receive: (ns) => ns.reduce((a, b) => a + b, 0),
      };
      const port = (target: typeof a, initial: number) =>
        d.receive([target], receiver, {
          initial,
          evolve(p, n) {
            const next = p + (n ?? 0);
            return { next, output: [next], needs: [] };
          },
        });
      const wind = port(a, 1),
        from = port(b, 2),
        to = port(c, 3);
      Object.assign(wind, { from, to });
      d.contribute(
        wind,
        { source: "wind", decide: () => "once" },
        (n: number) => n,
        [0],
        [accepted(x)],
        (n) => n,
      );
      const incompatible = () => {
        // @ts-expect-error A numeric inlet does not take a directed flow.
        d.transfer(
          { from, to },
          { source: "wind", decide: () => "once" },
          (n: number) => n,
          [0],
          [accepted(x)],
          (n) => n,
        );
      };
      void incompatible;
    }),
  );
  const tick = live.time.advance(1);
  if (
    !tick.accepted ||
    tick.transfers.length !== 1 ||
    tick.transfers[0]?.from ||
    [a, b, c].map((r) => result(live.read(r))).join() !== "5,2,3"
  )
    throw Error("metadata redirected a contribution");
}
