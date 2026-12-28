import {
  createTimedWorld,
  accepted,
  restore,
  type Tick,
  type Activity,
  type Interval,
} from "@promptctl/candymotion";
import { step, ms } from "./drive.js";
import { result } from "./result.js";
const scope = Symbol(),
  id = Symbol(),
  version = "appointments",
  exact = { guarantee: "exact", version } as const;
const tick = (value: number): Tick => ({ unit: "simulation tick", value });
const plus = (x: number) => x + 1,
  times = (x: number) => x * 10;

for (const earlier of [true, false]) {
  const world = createTimedWorld(scope, step);
  const x = result(world.install({ id, initial: 3 }));
  const old = result(world.install({ id, initial: 11 }));
  const [a, b, event, cancel, stale] = result(
    world.edit((d) => {
      const a = d.queue(tick(4), "first", x, plus);
      const b = d.queue(tick(4), "second", x, times);
      const e = d.emitAt(tick(earlier ? 3 : 4), "signal", "once");
      const stop = d.queueRelease(tick(4), "cancel", e);
      const release = d.queueRelease(tick(4), "old", old);
      return [a, b, e, stop, release] as const;
    }),
  );
  const live = result(world.replace(old, { id, initial: 19 }));
  result(world.time.elapse(ms(15)));
  result(world.time.pause());
  const saved = result(world.checkpoint(exact));
  const fork = result(
    restore(saved, scope, version, (d, pair) => {
      const width = pair(x, d.install({ id, initial: 0 })),
        replacement = pair(live, d.install({ id, initial: 0 }));
      const alarm = pair.appointment(event);
      const e = pair(event, d.emitAt(alarm.tick, alarm.cause, "once"));
      pair(stale, d.queueRelease(tick(4), "old", pair.retired(old)));
      pair(cancel, d.queueRelease(tick(4), "cancel", e));
      pair(b, d.queue(tick(4), "second", width, times));
      pair(a, d.queue(tick(4), "first", width, plus));
      return [width, replacement] as const;
    }),
  );
  if (
    !fork.identity(old) ||
    fork.identity(old) === old ||
    fork.identity(old) === fork.bindings[1]
  )
    throw Error("reused a retired lifetime");
  for (const {
    world: w,
    bindings: [value, survivor],
  } of [{ world, bindings: [x, live] as const }, fork]) {
    result(w.time.resume(0.5));
    const delay = w.time.wake?.delay.value;
    if (delay !== (earlier ? 30 : 50)) throw Error("host deadline");
    const report = w.time.elapse(ms(50));
    result(report);
    if (
      report.occurrences.length !== (earlier ? 1 : 0) ||
      result(w.read(value)) !== 40 ||
      result(w.read(survivor)) !== 19 ||
      w.time.wake
    )
      throw Error("submission precedence");
    result(w.dispose());
  }
}

const wake = (interval: Interval): Activity<number> =>
  interval.start.value === 0
    ? { needs: [{ kind: "at", tick: tick(40), cause: "measure" }] }
    : { needs: [], occurrences: [interval.start.value] };
const timer = createTimedWorld(scope, step);
const [alarm] = result(timer.edit((d) => [d.onInterval(wake)] as const));
result(timer.time.advance(1));
for (const due of [false, true]) {
  if (due) result(timer.time.advance(39));
  const saved = result(timer.checkpoint(exact));
  const { world } = result(
    restore(
      saved,
      scope,
      version,
      (d, pair) => [pair(alarm, d.onInterval(wake))] as const,
    ),
  );
  if (
    world.time.wake?.tick.value !== (due ? 41 : 40) ||
    result(world.inspect()).scheduled.length !== (due ? 0 : 1)
  )
    throw Error("lost or doubled deadline");
  const done = world.time.advance(due ? 1 : 40);
  if (
    done.occurrences.length !== 1 ||
    done.occurrences[0]?.payload !== 40 ||
    world.time.wake
  )
    throw Error("deadline not consumed once");
  result(world.dispose());
}
result(timer.dispose());

const pending = createTimedWorld(scope, step);
const value = result(pending.install({ id, initial: 3 }));
const [first, last] = result(
  pending.edit(
    (d) =>
      [
        d.queue(tick(2), "step", value, plus),
        d.at(tick(2), "retry", value, () => {
          throw Error("paused source");
        }),
      ] as const,
  ),
);
const stopped = pending.time.advance(3);
if (
  stopped.accepted ||
  stopped.completed !== 2 ||
  result(pending.read(value)) !== 4
)
  throw Error("expected prefix");
const retry = result(pending.checkpoint(exact));
result(pending.dispose());
const resumed = result(
  restore(retry, scope, version, (d, pair) => {
    const v = pair(value, d.install({ id, initial: 0 }));
    pair(last, d.at(tick(2), "retry", v, times));
    return [v] as const;
  }),
);
if (resumed.identity(first) || resumed.world.time.wake?.delay.value !== 0)
  throw Error("lost due input");
result(resumed.world.time.advance(0));
if (
  result(resumed.world.read(resumed.bindings[0])) !== 40 ||
  resumed.world.time.wake
)
  throw Error("retried prefix");
result(resumed.world.dispose());

const held = createTimedWorld(scope, step);
const n = result(held.install({ id, initial: 0 }));
const listener = result(
  held.control(
    [accepted(n)],
    (v) => v,
    ({ result: n1 }, respond) => {
      if (n1 === 1) respond((d) => d.set(n, 2));
    },
  ),
);
result(
  held.edit((d) => {
    d.queue(tick(1), "first", n, plus);
    d.queue(tick(1), "wait", n, () => {
      throw Error("not ready");
    });
  }),
);
if (held.time.advance(1).accepted) throw Error("interleaved controller");
const refused = held.checkpoint(exact);
if (
  refused.accepted ||
  refused.target !== listener.controller ||
  refused.cause !== "continuation unavailable"
)
  throw Error("dropped response");
result(held.dispose());
