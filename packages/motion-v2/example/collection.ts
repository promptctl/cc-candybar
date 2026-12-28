import {
  accepted,
  current,
  createTimedWorld,
  type Evolution,
  type Receiver,
  type Trace,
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

// A donor can take its last input in the very interval that collects it.
for (const change of ["still", "active", "routed"]) {
  const log: string[] = [];
  let stored = 8;
  const donor = result(
      w.admit<number>(() => ({
        read: () => stored,
        prepare(next) {
          log.push("prepare " + next);
          return {
            read: () => next,
            publish() {
              log.push("publish " + next);
              stored = next;
            },
            discard() {
              log.push("discard " + next);
            },
          };
        },
        retire() {
          log.push("retire " + stored);
        },
      })),
    ),
    recipient = scalar(3);
  const [solver] = result(
    w.edit(
      (d) =>
        [
          d.receive([donor], load, {
            initial: 8,
            evolve(p, n) {
              const next = p + (n ?? 0);
              return {
                next,
                output: [next],
                needs:
                  change === "active"
                    ? [{ kind: "advance", cause: "flight" }]
                    : [],
              };
            },
          }),
        ] as const,
    ),
  );
  result(w.time.advance(1));
  let refuse = true;
  result(
    w.edit((d) => {
      d.transform(
        collect,
        ["piece", "bin"],
        { piece: current(donor), bin: accepted(recipient) },
        (amount, prior) => ({ amount, total: prior + amount }),
        ({ amount, total }, draft, self) => {
          draft.withdraw(self);
          draft.withdraw(solver);
          draft.withdraw(donor);
          if (refuse) draft.set(donor, 0);
          draft.set(recipient, total);
          draft.move(donor, recipient, "arrival", amount);
          return undefined;
        },
        (v) => ({ ...v }),
      );
      if (change === "routed") d.submit(solver, "arrival input", 1);
    }),
  );
  const seen: Trace<symbol>[] = [];
  const tracing = result(
    w.trace([accepted(donor), accepted(recipient)], (v) => seen.push(v)),
  );
  const before = w.revision;
  const failed = w.time.advance(1);
  if (
    failed.accepted ||
    failed.cause !== "conflicting writes" ||
    failed.transfers.length ||
    before !== w.revision ||
    result(w.read(donor)) !== 8 ||
    result(w.read(recipient)) !== 3
  )
    throw Error("double write");
  log.length = 0;
  refuse = false;
  const final = w.time.advance(1);
  tracing.unsubscribe();
  const report = seen[0];
  const credit = report?.assignments[0];
  const receipt = report?.transfers.at(-1);
  if (
    receipt?.kind !== "material" ||
    receipt.id !== final.transfers.at(-1)?.id ||
    receipt.solver !== credit?.origin?.owner
  )
    throw Error("unlinked donation");
  if (
    seen.length !== 1 ||
    report?.revision !== final.revision ||
    report.changed.join() !== "1" ||
    report.assignments.length !== 1 ||
    credit?.target !== recipient ||
    credit.origin?.kind !== "consequence" ||
    !report.withdrawals.some(
      (item) => item.target === donor && item.owner === credit.origin?.owner,
    )
  )
    throw Error("traced an unaccepted donation");
  const expected = change === "routed" ? 9 : 8;
  if (
    !final.accepted ||
    final.transfers.map((t) => t.amount).join() !==
      (change === "routed" ? "1,9" : "8") ||
    result(w.read(recipient)) !== 3 + expected ||
    w.read(donor).accepted
  )
    throw Error("lost last interval");
  if (
    log.join() !==
    (change === "still"
      ? "retire 8"
      : `prepare ${expected},discard ${expected},retire 8`)
  )
    throw Error("published a departing value " + log.join());
  const after = w.revision;
  result(w.time.advance(3));
  if (w.revision !== after) throw Error("retired solver still advancing");
}
