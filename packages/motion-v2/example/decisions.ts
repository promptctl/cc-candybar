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

const later = createTimedWorld(Symbol(), step);
const drive = result(later.install({ id: Symbol(), initial: 1 }));
const emit: Evolution<number, number, number> = {
  initial: 0,
  evolve(n, v) {
    return {
      next: n + v,
      output: n,
      needs: [{ kind: "advance", cause: "emitting" }],
      occurrences: [n],
    };
  },
};
let refuse = true;
const failure = Error("second binding");
const [emitter] = result(
  later.edit(
    (d) =>
      [
        d.transform(emit, [0], [accepted(drive)], identity, (n, draft) => {
          const fresh = draft.install({ id: Symbol(), initial: n });
          return Object.defineProperty([fresh] as const, 0, {
            get() {
              if (n === 1 && refuse) throw failure;
              return fresh;
            },
          });
        }),
      ] as const,
  ),
);
const stopped = later.time.advance(2);
const [issued] = stopped.bindings(emitter);
if (
  stopped.accepted ||
  stopped.cause !== "provider refused" ||
  stopped.error !== failure ||
  stopped.target !== emitter ||
  stopped.completed !== 1 ||
  stopped.occurrences.length !== 1 ||
  stopped.bindings(emitter).length !== 1 ||
  !issued ||
  result(later.read(issued.result[0])) !== 0
)
  throw Error("lost prefix");
refuse = false;
const continued = later.time.advance(1);
result(continued);
const secondIssue = continued.bindings(emitter)[0];
if (
  !secondIssue ||
  result(later.read(secondIssue.result[0])) !== 1 ||
  continued.occurrences[0]?.payload !== 1
)
  throw Error("replayed prefix");
