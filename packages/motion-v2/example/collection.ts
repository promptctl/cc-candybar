import {
  accepted,
  current,
  createTimedWorld,
  type Evolution,
  type Receiver,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { step } from "./drive.js";

const w = createTimedWorld(Symbol(), step);
const scalar = (initial: number) =>
  result(w.install({ id: Symbol(), initial }));
const bin = scalar(1),
  fragment = scalar(3);
const load: Receiver<number, number> = {
  receive: (q) => q.reduce((a, b) => a + b),
};
function balance(
  initial: number,
): Evolution<number, number | undefined, readonly [number]> {
  return {
    initial,
    evolve(prior, input) {
      const next = prior + (input ?? 0);
      return { next, output: [next], needs: [] };
    },
  };
}
const published = scalar(0);
const [first] = result(
  w.edit((d) => {
    d.derive(
      published,
      (v: number) => v,
      [0],
      [current(bin)],
      (v) => v,
    );
    const owner = d.receive([bin], load, balance(1));
    d.submit(owner, "initial", 1);
    return [owner] as const;
  }),
);
result(w.time.advance(1));
if (result(w.read(bin)) !== 2) throw Error("initial inventory");

type Intake = { amount: number; total: number };
const collect: Evolution<number, Intake, Intake> = {
  initial: 0,
  evolve(n, v) {
    return { next: n + 1, output: v, needs: [] };
  },
};
const [join] = result(
  w.edit(
    (d) =>
      [
        d.transform(
          collect,
          ["piece", "bin"],
          { piece: accepted(fragment), bin: accepted(bin) },
          (amount, prior) => ({ amount, total: prior + amount }),
          ({ amount, total }, d, self) => {
            d.withdraw(first);
            d.withdraw(fragment);
            d.withdraw(self);
            d.set(bin, total);
            d.move(fragment, bin, "collection", amount);
            return [d.receive([bin], load, balance(total))] as const;
          },
          (v) => ({ ...v }),
        ),
      ] as const,
  ),
);
const joined = w.time.advance(1);
result(joined);
const owner = joined.bindings(join)[0]?.result[0];
if (
  !owner ||
  joined.transfers.length !== 1 ||
  joined.transfers[0]?.amount !== 3 ||
  result(w.read(bin)) !== 5 ||
  w.read(fragment).accepted
)
  throw Error("unaccepted collection");
result(w.time.advance(1));
if (result(w.read(published)) !== 5) throw Error("stale observation");
if (
  w.edit((d) => {
    d.submit(first, "stale", 1);
  }).accepted
)
  throw Error("old receiver");
result(
  w.edit((d) => {
    d.submit(owner, "next", 1);
  }),
);
const later = w.time.advance(1);
result(later);
if (
  result(w.read(published)) !== 6 ||
  later.transfers.length !== 1 ||
  result(w.read(bin)) !== 6
)
  throw Error("collection forgotten");
