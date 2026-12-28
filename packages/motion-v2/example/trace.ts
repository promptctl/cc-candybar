import {
  accepted,
  current,
  createTimedWorld,
  createWorld,
  portion,
  type Trace,
  type Tick,
} from "@promptctl/candymotion";
import { step } from "./drive.js";
import { result } from "./result.js";
const scope = Symbol();
const w = createTimedWorld(scope, step);
const scalar = (initial: number) =>
  result(w.install({ id: Symbol(), initial }));
const a = scalar(1),
  b = scalar(3),
  answer = scalar(0),
  rows = result(w.install({ id: Symbol(), initial: [0, 0] }, (v) => v.slice()));
const column = (i: number) =>
  portion<typeof scope, number[], number>(rows, {
    start: i,
    end: i + 1,
    read: (row) => row[i]!,
    replace(row, n) {
      return row.map((v, index) => (index === i ? n : v));
    },
  });
const [left, right, join] = result(
  w.edit((d) => {
    const left = d.derive(
      column(0),
      (n: number) => n * 2,
      [0],
      [accepted(a)],
      (n) => n,
    );
    const right = d.derive(
      column(1),
      (n: number) => n * 2,
      [0],
      [accepted(b)],
      (n) => n,
    );
    const join = d.derive(
      answer,
      ([x, y]: [number, number]) => x + y,
      [0, 1],
      [accepted(a), accepted(b)],
      (x, y) => [x, y],
    );
    return [left, right, join] as const;
  }),
);
const history: Array<Trace<typeof scope> & { tick: Tick }> = [];
const bad = result(
  w.trace([], () => {
    throw Error("dropped recorder");
  }),
);
const trace = result(
  w.trace(
    [accepted(a), accepted(b), accepted(rows, (row) => row[1]!)],
    (entry) => history.push(entry),
  ),
);
const rev = w.revision;
const grouped = w.edit((d) => {
  d.set(a, 1);
  d.set(b, 4);
});
result(grouped);
const snap = history[0];
if (
  !bad.failure ||
  snap?.revision !== rev + 1 ||
  snap.cause.kind !== "edit" ||
  snap.assignments.length !== 2 ||
  snap.changed.join() !== "1"
)
  throw Error("assigned versus changed");
result(
  w.control(
    [accepted(answer)],
    (n) => n,
    (sample, respond) => {
      if (sample.result === 5) respond((d) => d.set(a, 2));
    },
  ),
);
const computed = w.calculate();
result(computed);
const run = history[1];
function owns(owner: object, offset: number) {
  return run?.assignments.some(
    (item) =>
      item.target === rows &&
      item.coverage?.start === offset &&
      item.coverage.end === offset + 1 &&
      item.origin?.kind === "calculation" &&
      item.origin.owner === owner,
  );
}
if (
  !owns(left, 0) ||
  !owns(right, 1) ||
  run?.evaluated.filter((id) => id === join).length !== 1 ||
  run.cause.kind !== "calculation" ||
  run.changed.join() !== "2" ||
  run.revision !== computed.revision ||
  history[2]?.cause.kind !== "response" ||
  history[2].revision !== run.revision + 1 ||
  result(w.read(a)) !== 2
)
  throw Error("causal revision");
const [release] = result(
  w.edit(
    (d) =>
      [
        d.queueRelease({ unit: "simulation tick", value: 5 }, "detach", left),
      ] as const,
  ),
);
result(w.time.advance(6));
const last = history.at(-1);
if (
  last?.cause.kind !== "release" ||
  last.cause.owner !== release ||
  last.tick.value !== 5 ||
  !last.withdrawals.some((v) => v.target === left)
)
  throw Error("scheduled release");
trace.unsubscribe();
const size = history.length;
result(w.set(b, 7));
if (history.length !== size) throw Error("unsubscribed");
const endings: Trace<typeof scope>[] = [];
result(w.trace([], (v) => endings.push(v)));
result(w.dispose());
if (
  endings[0]?.cause.kind !== "dispose" ||
  !endings[0].withdrawals.some((v) => v.target === right) ||
  endings[0].withdrawals.some((v) => v.target === left)
)
  throw Error("disposal");
{
  const world = createWorld(scope);
  const signal = result(world.install({ id: Symbol(), initial: 1 }));
  const output = result(world.install({ id: Symbol(), initial: 0 }));
  const records: Trace<typeof scope>[] = [];
  result(world.trace([accepted(output)], (entry) => records.push(entry)));
  const install = () =>
    result(
      world.control(
        [accepted(signal)],
        (n) => n,
        (_, respond) => respond((d) => d.set(output, 2)),
      ),
    );
  const first = install(),
    second = install();
  result(world.set(signal, 2));
  first.unsubscribe();
  result(world.set(signal, 3));
  const answers = records.filter((r) => r.cause.kind === "response");
  if (
    first.controller === second.controller ||
    ![first, second, first, second, second].every((control, i) => {
      const entry = answers[i];
      return (
        entry?.cause.kind === "response" &&
        entry.cause.controller === control.controller &&
        entry.changed.length === (i ? 0 : 1)
      );
    }) ||
    answers.length !== 5
  )
    throw Error("unattributed response");
}
const plain = createWorld(scope);
result(
  plain.trace([], (entry) => {
    if ("tick" in entry) throw Error("plain time");
  }),
);
result(plain.dispose());
function invalid() {
  // @ts-expect-error Current outputs are not accepted observations.
  w.trace([current(a)], () => {});
}
void invalid;
