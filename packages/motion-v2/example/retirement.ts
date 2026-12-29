import {
  accepted,
  createTimedWorld,
  type Evolution,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { step } from "./drive.js";

const w = createTimedWorld(Symbol(), step);
const x = result(w.install({ id: Symbol(), initial: 1 }));
const alarm = () => ({
  needs: [{ kind: "advance", cause: "watch" }] as const,
  occurrences: ["same"],
});
const [left, right] = result(
  w.edit((d) => [d.onInterval(alarm), d.onInterval(alarm)] as const),
);
const a = result(w.subscribe(left)),
  b = result(w.subscribe(left)),
  both = result(w.subscribe(left, right));
const first = w.time.advance(1);
result(first);
b.unsubscribe();
const refused = w.edit((d) => {
  d.withdraw(left);
  d.withdraw(left);
});
if (refused.accepted || a.read()[0] !== first.occurrences[0] || b.read().length)
  throw Error("refused retirement");
const pending = result(w.subscribe(left));
const second = w.time.advance(1);
result(second);
const withdrawn = w.withdraw(left);
result(withdrawn);
pending.unsubscribe();
const [event, retirement, ...extra] = a.read();
if (
  event !== second.occurrences[0] ||
  retirement?.kind !== "retirement" ||
  retirement.cause !== "withdrawn" ||
  retirement.origin !== left ||
  retirement.tick.value !== 2 ||
  retirement.revision !== withdrawn.revision ||
  extra.length ||
  a.read().length ||
  pending.read().length
)
  throw Error("retirement delivery");
const [fresh] = result(w.edit((d) => [d.onInterval(alarm)] as const));
const third = w.time.advance(1);
result(third);
const history = both.read();
if (
  history.length !== 6 ||
  history[4] !== retirement ||
  history[5]?.origin !== right ||
  history.some((e) => e.origin === fresh) ||
  a.read().length ||
  b.read().length
)
  throw Error("retargeted cursor");

const finish: Evolution<number, number, number, string> = {
  initial: 0,
  evolve(p, n: number) {
    return {
      next: p + n,
      output: n,
      occurrences: ["last"],
      needs: [{ kind: "advance", cause: "flight" }],
    };
  },
};
const [last] = result(
  w.edit(
    (d) =>
      [
        d.transform(
          finish,
          [0],
          [accepted(x)],
          (n) => n,
          (_n, d, self) => d.withdraw(self),
        ),
      ] as const,
  ),
);
const terminal = result(w.subscribe(last, right));
const done = w.time.advance(1);
result(done);
const sequence = terminal.read();
if (
  sequence.length !== 3 ||
  sequence[0]?.payload !== "last" ||
  sequence[1]?.origin !== right ||
  sequence[2]?.kind !== "retirement" ||
  sequence[2]?.origin !== last ||
  sequence.some((e) => e.tick.value !== 4 || e.revision !== done.revision) ||
  w.subscribe(last).accepted
)
  throw Error("lost final event");
const endings = result(w.subscribe(fresh, right));
result(w.dispose());
const closed = endings.read();
if (
  closed.length !== 2 ||
  closed[0]?.origin !== fresh ||
  closed[1]?.origin !== right ||
  closed.some((e) => e.kind !== "retirement" || e.cause !== "disposed")
)
  throw Error("retirement tie order");
const final = terminal.read();
if (
  final.length !== 1 ||
  final[0]?.kind !== "retirement" ||
  final[0].cause !== "disposed" ||
  final[0].origin !== right
)
  throw Error("lost disposal");
