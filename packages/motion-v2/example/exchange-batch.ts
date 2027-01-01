import {
  accepted,
  createTimedWorld,
  type Flow,
  type Receiver,
} from "@promptctl/candymotion";
import { ms, step } from "./drive.js";
import { result } from "./result.js";

type Dose = readonly [cyanMl: number, yellowMl: number];
const capture = ([c, y]: Dose): Dose => [c, y];
const w = createTimedWorld(Symbol(), step);
const ready = result(w.install({ id: Symbol(), initial: false }));
const jam = Error("second nozzle blocked");

// [LAW:behavior-not-structure] The dispenser reuses one row. Each yield
// must survive the next refill, even when a closed nozzle sends nothing.
function* dispense({ open, tick }: { open: boolean; tick: number }) {
  if (tick > 0) return;
  const row: [number, number] = [2, 0];
  yield row;
  if (!open) throw jam;
  row[0] = 0;
  yield row;
  row[1] = 3;
  yield row;
  row[1] = 99;
}

let calls = 0;
const meter: Receiver<Flow<Dose>, number[]> = {
  // @ts-expect-error A provider must complete validation in the proposal.
  validateExternal(flow) {
    if (flow.direction !== "credit") throw Error("external supply adds volume");
    if (flow.amount[0] === 99)
      return Promise.reject(Error("unavailable validator"));
    return undefined;
  },
  receive(batch) {
    calls++;
    return batch.map(
      ({ direction, amount: [c, y] }) =>
        (direction === "credit" ? 1 : -1) * (c + y),
    );
  },
};
function tank(initial: number) {
  const volume = result(w.install({ id: Symbol(), initial }));
  const [port] = result(
    w.edit((d) => {
      const port = d.receive([volume], meter, {
        initial,
        evolve(before, doses = []) {
          const next = doses.reduce((v, n) => v + n, before);
          return { next, output: [next], occurrences: doses, needs: [] };
        },
      });
      return [port] as const;
    }),
  );
  return { port, read: () => result(w.read(volume)) };
}
const supply = tank(10),
  flask = tank(0);
const route = { from: supply.port, to: flask.port };
const captureFlow = ({ direction, amount }: Flow<Dose>): Flow<Dose> => ({
  direction,
  amount: capture(amount),
});
const initialRevision = w.revision;
const rejected = w.edit((d) =>
  d.submit(
    flask.port,
    "drain",
    { direction: "debit", amount: [2, 0] },
    captureFlow,
  ),
);
if (rejected.accepted || w.revision !== initialRevision || flask.read() !== 0)
  throw Error("an invalid external input entered the queue");
const delayed = w.edit((d) =>
  d.submit(
    flask.port,
    "delayed",
    { direction: "credit", amount: [99, 0] },
    captureFlow,
  ),
);
if (delayed.accepted || w.revision !== initialRevision)
  throw Error("asynchronous validation authorized a submission");
result(
  w.edit((d) => {
    d.transferEach(
      route,
      {
        source: "nozzles",
        decide: ([c, y]) => (c ? "repeat" : y ? "once" : "wait"),
      },
      dispense,
      [0],
      [accepted(ready)],
      (open, interval) => ({ open, tick: interval.start.value }),
      capture,
    );
  }),
);
const blocked = w.time.elapse(ms(step.value));
if (
  blocked.accepted ||
  blocked.cause !== "provider refused" ||
  blocked.error !== jam ||
  blocked.transfers.length ||
  blocked.occurrences.length ||
  calls ||
  w.time.backlog !== 1 ||
  supply.read() !== 10 ||
  flask.read() !== 0
)
  throw Error("incomplete batch reached a tank");

result(w.set(ready, true));
const retry = w.time.elapse(ms(0));
result(retry);
if (
  retry.completed !== 1 ||
  supply.read() !== 5 ||
  flask.read() !== 5 ||
  !w.time.wake
)
  throw Error("expected both doses and another sampling interval");
const empty = w.time.advance(1);
result(empty);
if (empty.transfers.length || w.time.wake || calls !== 2)
  throw Error("empty dispenser kept working");

// The ordinary transfer treats an entire mixture as one dose.
result(
  w.edit((d) => {
    d.transfer(
      route,
      { source: "premixed", decide: () => "once" },
      (open: boolean): Dose => (open ? [2, 3] : [0, 0]),
      [0],
      [accepted(ready)],
      (open) => open,
      capture,
    );
  }),
);
const mixed = w.time.advance(1);
result(mixed);
if (mixed.transfers.length !== 1 || supply.read() !== 0 || flask.read() !== 10)
  throw Error("split the premixed dose");
result(
  w.edit((d) =>
    d.submit(
      flask.port,
      "refill",
      { direction: "credit", amount: [2, 0] },
      captureFlow,
    ),
  ),
);
const [sender] = result(
  w.edit(
    (d) =>
      [
        d.contribute(
          flask.port,
          { source: "delayed", decide: () => "once" },
          (): Flow<Dose> => ({ direction: "credit", amount: [99, 0] }),
          [0],
          [accepted(ready)],
          (open) => open,
          captureFlow,
        ),
      ] as const,
  ),
);
const notYet = w.time.elapse(ms(step.value));
if (
  notYet.accepted ||
  notYet.transfers.length ||
  flask.read() !== 10 ||
  w.time.backlog !== 1
)
  throw Error("asynchronous validation authorized a contribution");
await Promise.resolve();
result(w.withdraw(sender));
const refill = w.time.elapse(ms(0));
result(refill);
if (refill.transfers.length !== 1 || flask.read() !== 12)
  throw Error("a valid external input did not arrive");

// A finish decision applies to the sender after the entire accepted batch.
for (const [choices, delivered, repeats] of [
  [["once", "repeat"], 3, true],
  [["finish", "repeat"], 3, false],
  [["repeat", "finish"], 3, false],
  [["wait", "finish"], 2, false],
] as const) {
  const from = tank(10),
    to = tank(0);
  const [batch] = result(
    w.edit(
      (d) =>
        [
          d.transferEach(
            { from: from.port, to: to.port },
            { source: "mixed decisions", decide: ([n]) => choices[n - 1]! },
            (): readonly Dose[] => [
              [1, 0],
              [2, 0],
            ],
            [0],
            [accepted(ready)],
            (open) => open,
            capture,
          ),
        ] as const,
    ),
  );
  result(w.time.advance(1));
  if (from.read() !== 10 - delivered || to.read() !== delivered)
    throw Error("the decision lost part of the batch");
  result(w.time.advance(1));
  const withdrawn = w.withdraw(batch);
  if (
    to.read() !== delivered * (repeats ? 2 : 1) ||
    withdrawn.accepted !== repeats
  )
    throw Error("the sender lifetime disagrees with the batch decision");
}
result(w.dispose());

const signed = (port: typeof supply.port) =>
  retry.occurrences
    .filter((e) => e.origin === port)
    .map((e) => e.payload)
    .join();
const records = retry.transfers;
if (
  records.length !== 2 ||
  records[0]!.id === records[1]!.id ||
  records.some(
    (r) => r.from !== route.from || r.to !== route.to || r.source !== "nozzles",
  ) ||
  JSON.stringify(records.map((r) => r.amount)) !== "[[2,0],[0,3]]" ||
  signed(route.from) !== "-2,-3" ||
  signed(route.to) !== "2,3"
)
  throw Error("lost an individual dose");
