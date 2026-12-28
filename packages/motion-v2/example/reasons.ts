import {
  accepted,
  createTimedWorld,
  type Tick,
  type Receiver,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { step } from "./drive.js";
import { host } from "./host.js";

const tick = (value: number): Tick => ({ unit: "simulation tick", value });
{
  const w = createTimedWorld(Symbol(), step);
  const source = result(w.install({ id: Symbol(), initial: 3 }));
  const target = result(w.install({ id: Symbol(), initial: 0 }));
  let refuse = false;
  const starts: number[] = [];
  const [cooling] = result(
    w.edit(
      (d) =>
        [
          d.evolve(
            [target],
            {
              initial: 0,
              evolve(p, n: number, interval) {
                starts.push(interval.start.value);
                if (refuse) throw Error("locked");
                return {
                  next: p + n,
                  output: [p + n],
                  needs:
                    interval.start.value === 0
                      ? [
                          { kind: "at", tick: tick(40), cause: "cooled" },
                          { kind: "change", input: "width", cause: "resize" },
                        ]
                      : [],
                };
              },
            },
            ["width"],
            { width: accepted(source) },
            (n) => n,
          ),
        ] as const,
    ),
  );
  const reason = () =>
    result(w.inspect()).work.find((a) => a.owner === cooling)?.trigger;
  if (reason()?.kind !== "installed") throw Error("missing first step");
  result(w.time.advance(39));
  const at39 = w.inspect();
  const waiting = result(at39);
  const first = waiting.scheduled[0];
  if (
    waiting.work[0]?.waits[0]?.role !== "width" ||
    reason() ||
    first?.kind !== "wake" ||
    first.tick.value !== 40 ||
    first.cause !== "cooled" ||
    first.owner !== cooling ||
    waiting.wake?.tick.value !== 40
  )
    throw Error("deadline");
  result(w.time.advance(1));
  const at40 = w.inspect();
  const next = result(at40);
  const wake = reason();
  if (
    at40.revision !== at39.revision ||
    at40.tick.value !== 40 ||
    next.scheduled.length ||
    next.wake?.tick.value !== 41 ||
    wake?.kind !== "deadline" ||
    wake.tick.value !== 40 ||
    wake.cause !== "cooled"
  )
    throw Error("deadline did not wake");
  refuse = true;
  if (
    w.time.advance(1).accepted ||
    reason()?.kind !== "deadline" ||
    w.revision !== at40.revision
  )
    throw Error("failed attempt consumed trigger");
  result(w.set(source, 4));
  result(w.time.pause());
  const paused = result(w.inspect());
  if (!paused.paused || paused.wake || reason()?.kind !== "deadline")
    throw Error("paused request");
  result(w.time.resume());
  refuse = false;
  result(w.time.advance(1));
  if (reason() || starts.join() !== "0,40,40" || result(w.read(target)) !== 7)
    throw Error("retry");
  result(w.set(source, 5));
  const why = reason();
  if (why?.kind !== "input" || why.endpoint !== source || why.role !== "width")
    throw Error("missing cause");
  result(w.time.advance(1));
  result(w.set(target, 0));
  const owner = reason();
  if (owner?.kind !== "override" || owner.target !== target)
    throw Error("missing override");
}
{
  const w = createTimedWorld(Symbol(), step);
  const input = result(w.install({ id: Symbol(), initial: 0 }));
  const out = result(w.install({ id: Symbol(), initial: 0 }));
  const loads: Receiver<number, number> = {
    receive: (v) => v.reduce((a, b) => a + b, 0),
  };
  let turns = 0;
  const [motor, alarm, body] = result(
    w.edit((d) => {
      d.evolve(
        [out],
        {
          initial: 0,
          evolve(p, n: number) {
            return {
              next: p,
              output: [n],
              needs: [{ kind: "change", input: 0, cause: "input" }],
            };
          },
        },
        [0],
        [accepted(input)],
        (n) => n,
      );
      const hinge = d.onInterval(() => {
        turns++;
        return { needs: [{ kind: "advance", cause: "drive hinge" }] };
      });
      const dormant = d.install({ id: Symbol(), initial: 0 });
      return [
        hinge,
        d.emitAt(tick(360013), "pulse", 1),
        d.receive([dormant], loads, {
          initial: 0,
          evolve(p, v) {
            const next = p + (v ?? 0);
            return { next, output: [next], needs: [] };
          },
        }),
      ] as const;
    }),
  );
  const armed: number[] = [];
  const update = host(w.time, (delay) => {
    armed.push(delay);
    return () => {
      armed.pop();
    };
  });
  function predict(delay?: number) {
    const view = result(w.inspect());
    update(w.time.tick.value * step.value);
    if (
      view.wake?.delay.value !== delay ||
      armed.length !== (delay === undefined ? 0 : 1) ||
      armed[0] !== delay
    )
      throw Error("timer mismatch");
    return view;
  }
  result(w.time.advance(360000));
  const active = predict(10).work.filter((c) => c.trigger);
  const why = active[0]?.trigger;
  if (
    active.length !== 1 ||
    active[0]?.owner !== motor ||
    why?.kind !== "advance" ||
    why.cause !== "drive hinge" ||
    turns !== 360000
  )
    throw Error("unexplained hour");
  result(w.withdraw(motor));
  if (predict(130).scheduled[0]?.owner !== alarm) throw Error("next alarm");
  result(w.withdraw(alarm));
  const asleep = predict();
  if (
    asleep.work.some((c) => c.trigger) ||
    !asleep.work.some((c) => c.waits[0]?.cause === "input")
  )
    throw Error("unexplained rest");
  result(w.time.advance(360000));
  predict();
  result(
    w.edit((d) => {
      d.submit(body, "hand", 2);
    }),
  );
  const push = predict(10).work.find((c) => c.owner === body)?.trigger;
  if (push?.kind !== "contribution" || push.source !== "hand")
    throw Error("missing impulse");
  result(w.time.advance(1));
  predict();
}

{
  const w = createTimedWorld(Symbol(), step);
  const end = Number.MAX_SAFE_INTEGER;
  result(
    w.edit((d) => {
      d.emitAt(tick(end), "last", "done");
    }),
  );
  const pending = result(w.inspect());
  const alarm = pending.scheduled[0];
  if (alarm?.kind !== "event") throw Error("missing final event");
  // @ts-expect-error Event-only alarms do not require a destination.
  if (alarm.target) throw Error("invented target");
  if (
    pending.unavailable?.value !== end ||
    pending.scheduled[0]?.tick.value !== end ||
    pending.paused ||
    pending.wake
  )
    throw Error("lost distant request");
  result(w.time.advance(end - 1));
  if (
    result(w.inspect()).wake?.delay.value !== 10 ||
    w.time.advance(1).occurrences[0]?.payload !== "done"
  )
    throw Error("missed last tick");
}
