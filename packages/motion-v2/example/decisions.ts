import {
  accepted,
  current,
  createTimedWorld,
  type Evolution,
  type Local,
  type Reference,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { step } from "./drive.js";

const scope = Symbol();
const w = createTimedWorld(scope, step);
const shared = { amount: 0 };
const outputs: number[] = [];
const rule: Evolution<number, number, typeof shared> = {
  initial: 0,
  evolve(n, amount) {
    shared.amount = amount;
    return { next: n + 1, output: shared, needs: [] };
  },
};
const scalar = (initial: number) =>
  result(w.install({ id: Symbol(), initial }));
for (const initial of [3, 7]) {
  const x = scalar(initial);
  result(
    w.edit((d) => {
      d.transform(
        rule,
        [0],
        [accepted(x)],
        (v) => v,
        (v) => {
          outputs.push(v.amount);
          return undefined;
        },
        (v) => ({ ...v }),
      );
    }),
  );
}
result(w.time.advance(1));
if (outputs.join() !== "3,7") throw Error("reused decision");

const identity = (n: number) => n;
const x = scalar(2),
  y = scalar(0),
  z = scalar(0);
let [writer] = result(
  w.edit((d) => {
    d.derive(z, identity, [0], [current(y)], identity);
    return [d.derive(y, identity, [0], [accepted(x)], identity)] as const;
  }),
);
result(w.calculate());
for (const n of [5, 9]) {
  [writer] = result(
    w.edit((d) => {
      d.withdraw(writer);
      d.set(x, n);
      d.set(y, n);
      return [d.derive(y, identity, [0], [accepted(x)], identity)] as const;
    }),
  );
  result(w.calculate());
  if (result(w.read(z)) !== n) throw Error("stale successor");
}

let other: Local<Reference<typeof scope, number>> | undefined;
const first = scalar(1),
  second = scalar(1);
for (const donor of [first, second]) {
  result(
    w.edit((d) => {
      d.transform(
        rule,
        [0],
        [accepted(donor)],
        identity,
        ({ amount }, edit) => {
          other ??= edit.install({ id: Symbol(), initial: amount });
          edit.withdraw(donor);
          edit.move(donor, other, "collect", amount);
          return [other] as const;
        },
        (v) => ({ ...v }),
      );
    }),
  );
}
const attempt = w.time.advance(1);
if (
  attempt.accepted ||
  attempt.cause !== "foreign local" ||
  attempt.transfers.length ||
  result(w.read(first)) !== 1 ||
  result(w.read(second)) !== 1
)
  throw Error("shared provisional name");
