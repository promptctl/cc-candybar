import {
  accepted,
  createTimedWorld,
  type Receiver,
  type Evolution,
} from "@promptctl/candymotion";
import { result } from "./result.js";

const scope = Symbol();
const w = createTimedWorld(scope, { unit: "simulation ms", value: 100 });
const keep = result(w.install({ id: Symbol(), initial: 0.5 }));
const velocity = result(w.install({ id: Symbol(), initial: 2 }));
const load: Receiver<number, number> = {
  receive: (values) => values.reduce((a, b) => a + b),
};
const seen: Array<number | undefined> = [];
type Input = { keep: number; impulse: number | undefined };
const body: Evolution<number, Input, readonly [number]> = {
  initial: 2,
  evolve(before, { keep, impulse }) {
    seen.push(impulse);
    const next = keep * before + (impulse ?? 0);
    return { next, output: [next], needs: [] };
  },
};
const [port] = result(
  w.edit((d) => {
    const port = d.receive(
      [velocity],
      load,
      ["keep"],
      {
        keep: accepted(keep),
        get unrelated(): never {
          throw Error("extra");
        },
      },
      (impulse, keep) => ({ keep, impulse }),
      body,
    );
    d.submit(port, "push", 3);
    return [port] as const;
  }),
);
function step(expected: number, amount?: number) {
  const advance = w.time.advance(1);
  result(advance);
  if (
    result(w.read(velocity)) !== expected ||
    advance.transfers.length !== (amount === undefined ? 0 : 1) ||
    seen.length !== 1 ||
    seen.shift() !== amount
  )
    throw Error("bad input");
}
step(4, 3);
result(w.set(keep, 0.25));
step(1);
result(
  w.edit((d) => {
    d.submit(port, "push", 2);
  }),
);
step(2.25, 2);
result(
  w.edit((d) => {
    d.submit(port, "push", 0);
  }),
);
step(0.5625, 0);
if (w.withdraw(keep).accepted) throw Error("dropped coefficient");
result(w.time.advance(50));
if (seen.length) throw Error("unexpected wake");
const extra = result(w.install({ id: Symbol(), initial: 10 }));
result(
  w.edit((d) => {
    const port = d.receive(
      [extra],
      load,
      [0],
      [accepted(keep)],
      (kick, speed) => ({ kick, speed }),
      {
        initial: 0,
        evolve(p, v) {
          const next = p + v.speed + (v.kick ?? 0);
          return { next, output: [next], needs: [] };
        },
      },
    );
    d.submit(port, "extra", 2);
  }),
);
result(w.time.advance(1));
if (result(w.read(extra)) !== 2.25) throw Error("inline integration");
