import {
  createTimedWorld,
  accepted,
  type Response,
  type Tick,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { step, ms } from "./drive.js";
const at: Tick = { unit: "simulation tick", value: 4 };

for (const reversed of [false, true]) {
  const w = createTimedWorld(Symbol(), step);
  const signal = result(w.install({ id: Symbol(), initial: 1 }));
  const history: string[] = [];
  result(
    w.watch(
      [accepted(signal)],
      (v) => v,
      (s) => {
        history.push(s.tick.value + "=" + s.result);
      },
    ),
  );
  const calls: string[] = [];
  const [cancelled] = result(
    w.edit((d) => {
      d.onInterval(({ end }) => ({
        needs: end.value < 4 ? [{ kind: "advance", cause: "approach" }] : [],
        occurrences: [end.value],
      }));
      const a = d.at(at, "skip", signal, (n) => {
        throw Error("cancelled " + n);
      });
      d.at(at, "source", signal, (n) => {
        calls.push("saw " + n);
        return n + 100;
      });
      const add = (n: number) => n + 2,
        twice = (n: number) => n * 2;
      d.queue(at, "first", signal, reversed ? twice : add);
      d.queueRelease(at, "cancel before release", a);
      d.queue(at, "second", signal, reversed ? add : twice);
      d.queue(at, "same", signal, add);
      d.queue(at, "same", signal, add);
      return [a] as const;
    }),
  );
  const next = w.time.advance(4);
  result(next);
  const expected = reversed ? 8 : 10;
  if (
    calls.join() !== "saw " + expected ||
    result(w.read(signal)) !== expected + 100 ||
    w.withdraw(cancelled).accepted ||
    w.time.wake
  )
    throw Error("wrong dispatch order");
  const events = next.occurrences;
  if (
    events.length !== 4 ||
    events[3]?.tick.value !== 4 ||
    events[3].revision !== next.revision - 6
  )
    throw Error("inputs preceded interval");
  if (
    history.join() !==
    (reversed ? "0=1,4=2,4=4,4=6,4=8,4=108" : "0=1,4=3,4=6,4=8,4=10,4=110")
  )
    throw Error("lost revisions");
  result(w.time.elapse(ms(100)));
  if (calls.length !== 1) throw Error("duplicate dispatch");
}
{
  const w = createTimedWorld(Symbol(), step);
  const signal = result(w.install({ id: Symbol(), initial: 0 }));
  const [late] = result(
    w.edit((d) => {
      d.at(at, "first", signal, () => 1);
      return [d.at(at, "later", signal, () => 2)] as const;
    }),
  );
  result(
    w.control(
      [accepted(signal)],
      (n) => n,
      (s, respond) => {
        if (s.result === 1) respond((d) => d.withdraw(late));
      },
    ),
  );
  result(w.time.advance(5));
  if (result(w.read(signal)) !== 1 || w.time.wake)
    throw Error("late request survived cancellation");
}
{
  const w = createTimedWorld(Symbol(), step);
  const x = result(w.install({ id: Symbol(), initial: 0 }));
  const [source] = result(
    w.edit((d) => [d.at(at, "still live", x, (n) => n + 1)] as const),
  );
  const refused = w.edit((d) => {
    d.queueRelease(at, "cancel", source);
    d.set(x, 0);
    d.set(x, 0);
  });
  if (refused.accepted) throw Error("conflicting edit");
  result(w.time.advance(4));
  if (result(w.read(x)) !== 1 || w.withdraw(source).accepted)
    throw Error("rejected edit cancelled work");
}

// An edit submitted from notification joins behind edits already submitted.
for (const fail of [false, true]) {
  const w = createTimedWorld(Symbol(), step);
  const x = result(w.install({ id: Symbol(), initial: 0 }));
  const seen: number[] = [];
  let refused = fail;
  const [second] = result(
    w.edit((d) => {
      d.queue(at, "first", x, (n) => n + 1);
      const other = d.queue(at, "second", x, (n) => {
        if (refused) throw Error("jammed");
        return n * 10;
      });
      d.at(at, "source", x, (n) => n + 2);
      return [other] as const;
    }),
  );
  result(
    w.control(
      [accepted(x)],
      (n) => n,
      (sample, respond) => {
        seen.push(sample.result);
        if (sample.result === 1) respond((d) => d.set(x, 7));
      },
    ),
  );
  const r = w.time.advance(4);
  if (fail) {
    if (r.accepted || result(w.read(x)) !== 1 || w.time.tick.value !== 4)
      throw Error("response overtook pending input");
    const pending = result(w.inspect());
    const blocked = pending.scheduled[0];
    if (blocked?.kind !== "input") throw Error("missing input");
    const destination: object = blocked.target;
    if (destination !== x) throw Error("wrong input destination");
    if (
      pending.responses !== 1 ||
      pending.scheduled.map((item) => item.cause).join() !== "second,source" ||
      pending.scheduled[0]?.owner !== second ||
      pending.wake?.delay.value !== 0
    )
      throw Error("lost held response");
    refused = false;
    result(w.time.advance(0));
    if (result(w.inspect()).responses) throw Error("phantom response");
  } else result(r);
  if (
    result(w.read(x)) !== 9 ||
    seen.join() !== "0,1,10,7,9" ||
    w.withdraw(second).accepted
  )
    throw Error("response overtook queued input");
}

for (const dispose of [true, false]) {
  const w = createTimedWorld(Symbol(), step);
  const x = result(w.install({ id: Symbol(), initial: 0 }));
  let receipt: Response | undefined;
  result(
    w.control(
      [accepted(x)],
      (n) => n,
      (s, respond) => {
        if (s.result === 1) receipt = respond((d) => d.set(x, 7));
      },
    ),
  );
  const [stuck] = result(
    w.edit((d) => {
      d.queue(at, "first", x, () => 1);
      return [
        d.queue(at, "second", x, () => {
          throw Error("unavailable");
        }),
      ] as const;
    }),
  );
  const failed = w.time.advance(4);
  if (failed.accepted || receipt === undefined || receipt.outcome)
    throw Error("wrong response position");
  if (dispose) result(w.dispose());
  else result(w.withdraw(stuck));
  const outcome = (r: Response) => r.outcome;
  const actual = outcome(receipt);
  if (
    !actual ||
    (dispose
      ? actual.accepted || actual.cause !== "disposed world"
      : !actual.accepted || result(w.read(x)) !== 7)
  )
    throw Error("pending response lost");
}
