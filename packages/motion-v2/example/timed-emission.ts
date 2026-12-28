import { createTimedWorld, type Tick } from "@promptctl/candymotion";
import { result } from "./result.js";
import { ms, step } from "./drive.js";

const tick = (value: number): Tick => ({ unit: "simulation tick", value });
for (const instant of [4, Number.MAX_SAFE_INTEGER]) {
  const w = createTimedWorld(Symbol(), step);
  const due = tick(instant);
  const [a, b, c] = result(
    w.edit((d) => {
      const first = d.emitAt(due, "contact", "tap");
      const cancelled = d.emitAt(due, "contact", "tap");
      const other = d.emitAt(due, "contact", "tap");
      d.queueRelease(due, "cancel", cancelled);
      return [first, cancelled, other] as const;
    }),
  );
  const fast = result(w.subscribe(a, b, c)),
    slow = result(w.subscribe(c, b, a));
  result(w.time.advance(instant - 1));
  if (fast.read().length || w.time.wake?.tick.value !== instant)
    throw Error("early delivery");
  const report = w.time.advance(1);
  result(report);
  if (w.withdraw(a).accepted || w.subscribe(c).accepted || w.time.wake)
    throw Error("spent event still live");
  const [first, second] = report.occurrences;
  if (
    !first ||
    !second ||
    first.origin !== a ||
    second.origin !== c ||
    first.id === second.id ||
    report.occurrences.length !== 2
  )
    throw Error("lost event identity");
  for (const reader of [fast, slow]) {
    const records = reader.read();
    if (
      records.length !== 5 ||
      records[0]?.origin !== b ||
      records[0]?.kind !== "retirement" ||
      records[1] !== first ||
      records[3] !== second ||
      records.some((entry) => entry.tick.value !== instant) ||
      reader.read().length
    )
      throw Error("different deliveries");
  }
}
const w = createTimedWorld(Symbol(), step);
result(
  w.edit((d) => {
    d.onInterval(() => ({
      needs: [
        {
          kind: "at",
          tick: tick(Number.MAX_SAFE_INTEGER),
          cause: "no next interval",
        },
      ],
    }));
  }),
);
if (
  w.time.advance(1).accepted ||
  w.time.tick.value !== 0 ||
  w.time.wake?.tick.value !== 1
)
  throw Error("unrepresentable interval");

for (const playback of [1, 0.5]) {
  const scope = Symbol();
  const w = createTimedWorld(scope, step);
  const x = result(w.install({ id: Symbol(), initial: 0 }));
  const due = tick(4);
  let stuck = true;
  const [a, gate, b, c, remaining] = result(
    w.edit((d) => {
      const a = d.emitAt(due, "beep", "equal");
      const gate = d.at(due, "gate", x, (n) => {
        if (stuck) throw Error("refusal");
        return n + 1;
      });
      const b = d.emitAt(due, "beep", "equal");
      const c = d.emitAt(due, "cancel", "equal");
      d.queueRelease(due, "cancel at boundary", c);
      return [a, gate, b, c, d.emitAt(tick(10), "later", 3)] as const;
    }),
  );
  const other = createTimedWorld(scope, step);
  if (other.subscribe(a).accepted) throw Error("foreign producer");
  // @ts-expect-error An ordinary scheduled operation is not an occurrence producer.
  if (w.subscribe(gate).accepted) throw Error("spurious producer");
  const fast = result(w.subscribe(a, b, c)),
    slow = result(w.subscribe(c, b, a));
  const future = result(w.subscribe(remaining));
  result(w.time.elapse(ms(15)));
  if (w.time.wake?.delay.value !== 25) throw Error("wrong initial delay");
  result(w.time.pause());
  result(w.time.elapse(ms(1000)));
  result(w.time.resume(playback));
  const delay = w.time.delayUntil(due)?.value;
  if (delay !== 25 / playback) throw Error("wrong resumed delay");
  result(w.time.elapse(ms(15 / playback)));
  if (fast.read().length) throw Error("early fire");
  const prefix = w.time.elapse(ms(10 / playback));
  const past = fast.read(),
    one = prefix.occurrences[0];
  if (
    prefix.accepted ||
    prefix.target !== gate ||
    prefix.completed !== 1 ||
    prefix.tick.value !== 4 ||
    !one ||
    one.origin !== a ||
    prefix.occurrences.length !== 1 ||
    past.length !== 3 ||
    past[0]?.origin !== c ||
    past[1] !== one ||
    past[2]?.revision !== one.revision
  )
    throw Error("lost alarm prefix");
  if (w.withdraw(a).accepted) throw Error("spent source");
  stuck = false;
  const done = w.time.advance(0);
  result(done);
  const rest = fast.read(),
    two = done.occurrences[0];
  if (
    done.completed ||
    !two ||
    two.origin !== b ||
    two.tick.value !== 4 ||
    two.id === one.id ||
    done.occurrences.length !== 1 ||
    rest.length !== 2 ||
    rest[0] !== two ||
    rest[1]?.revision !== two.revision
  )
    throw Error("emission retry");
  const together = slow.read();
  if (
    together.length !== 5 ||
    [...past, ...rest].some((v, i) => v !== together[i])
  )
    throw Error("lost reader identity");
  const event = together[1];
  if (!event || event.kind !== "occurrence") throw Error("missing occurrence");
  const payload: "equal" = event.payload;
  if (payload !== "equal" || w.time.advance(0).occurrences.length)
    throw Error("alarm replay");
  result(w.dispose());
  const final = future.read();
  if (
    final.length !== 1 ||
    final[0]?.kind !== "retirement" ||
    final[0].cause !== "disposed"
  )
    throw Error("future alarm survived disposal");
}

{
  const w = createTimedWorld(Symbol(), step);
  const scratch = { n: 0 };
  const invalid = w.edit((d) => {
    // @ts-expect-error No reader owns a mutable payload.
    d.emitAt(tick(2), "invalid", scratch);
  });
  if (invalid.accepted || invalid.cause !== "provider refused" || w.time.wake)
    throw Error("captured mutable alarm");
  result(
    w.edit((d) => {
      d.onInterval(() => ({
        needs: [],
        // @ts-expect-error An interval cannot lend a mutable payload either.
        occurrences: [{ offset: step, payload: scratch }],
      }));
    }),
  );
  const report = w.time.advance(1);
  if (
    report.accepted ||
    report.cause !== "provider refused" ||
    report.occurrences.length ||
    report.tick.value !== 0
  )
    throw Error("captured mutable payload");
}
