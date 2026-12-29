import {
  accepted,
  createTimedWorld,
  type Tick,
  type Evolution,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { step, ms } from "./drive.js";
import { host } from "./host.js";
const tick = (value: number): Tick => ({ unit: "simulation tick", value });

function scene() {
  const w = createTimedWorld(Symbol(), step);
  const width = result(w.install({ id: Symbol(), initial: 3 }));
  const value = () => result(w.install({ id: Symbol(), initial: 0 }));
  const first = value(),
    second = value(),
    constant = value();
  const starts: number[] = [];
  const shared = { unit: "simulation tick" as const, value: 40 };
  let reject = false;
  const [active, other] = result(
    w.edit(
      (d) =>
        [
          d.evolve(
            [first],
            {
              initial: 0,
              evolve(n, width: number, interval) {
                starts.push(interval.start.value);
                const at = width === 3 ? 40 : 80;
                shared.value = reject ? interval.end.value : at;
                return {
                  next: n + 1,
                  output: [n + 1],
                  needs:
                    interval.start.value >= 40
                      ? []
                      : [
                          { kind: "change", input: "width", cause: "resize" },
                          {
                            kind: "at",
                            tick: tick(101),
                            cause: "later backup",
                          },
                          { kind: "at", tick: shared, cause: "cooldown" },
                        ],
                };
              },
            },
            ["width"],
            { width: accepted(width) },
            (v) => v,
          ),
          d.evolve(
            [second],
            {
              initial: 0,
              evolve(n, k: number) {
                return {
                  next: n + 1,
                  output: [n + 1 + k],
                  needs: n
                    ? []
                    : [{ kind: "at", tick: tick(60), cause: "second" }],
                };
              },
            },
            [0],
            [accepted(constant)],
            (v) => v,
          ),
        ] as const,
    ),
  );
  result(w.time.advance(1));
  shared.value = 999;
  function due(n?: number) {
    if (w.time.wake?.tick.value !== n)
      throw Error(
        "unexpected next tick " + w.time.wake?.tick.value + " expected " + n,
      );
  }
  due(40);
  return {
    w,
    first,
    width,
    active,
    other,
    due,
    starts,
    refuse: (v: boolean) => (reject = v),
  };
}
{
  const { w, active, other, width, due, first, starts, refuse } = scene();
  result(w.time.advance(9));
  result(w.set(width, 4));
  due(11);
  refuse(true);
  if (
    w.time.advance(1).accepted ||
    w.time.tick.value !== 10 ||
    result(w.read(first)) !== 1
  )
    throw Error("accepted current deadline");
  refuse(false);
  result(w.time.advance(1));
  due(60);
  result(w.withdraw(other));
  due(80);
  result(w.time.advance(68));
  if (starts.join() !== "0,10,10") throw Error("old deadline ran");
  result(w.withdraw(active));
  due();
  result(w.time.advance(360000));
  if (result(w.read(first)) !== 2)
    throw Error("removal changed accepted state");
}
for (const simultaneous of [false, true]) {
  const { w, width, due, starts, first } = scene();
  if (simultaneous)
    result(
      w.edit((d) => {
        d.queue(tick(40), "resize", width, () => 4);
      }),
    );
  result(w.time.advance(39));
  due(41);
  if (result(w.read(first)) !== 1) throw Error("ran before requested interval");
  result(w.time.advance(2));
  due(60);
  if (starts.join() !== "0,40" || result(w.read(first)) !== 2)
    throw Error("lost or repeated wake");
}
for (const invalid of [
  0,
  1,
  1.5,
  Number.MAX_SAFE_INTEGER,
  Number.MAX_SAFE_INTEGER + 1,
]) {
  const w = createTimedWorld(Symbol(), step);
  result(
    w.edit((d) => {
      d.onInterval(() => ({
        needs: [{ kind: "at", tick: tick(invalid), cause: "wait" }],
      }));
    }),
  );
  if (w.time.advance(1).accepted || w.time.tick.value !== 0)
    throw Error("invalid interval deadline");
}
{
  const w = createTimedWorld(Symbol(), step);
  const trigger = result(w.install({ id: Symbol(), initial: 1 }));
  const retire: Evolution<number, number, number> = {
    initial: 0,
    evolve(n, k) {
      return {
        next: n + k,
        output: k,
        needs: [{ kind: "at", tick: tick(5), cause: "now retired" }],
      };
    },
  };
  result(
    w.edit((d) => {
      d.transform(
        retire,
        [0],
        [accepted(trigger)],
        (v) => v,
        (_: number, edit, self) => edit.withdraw(self),
      );
    }),
  );
  result(w.time.advance(1));
  if (w.time.wake) throw Error("retired deadline");
}
{
  const w = createTimedWorld(Symbol(), step);
  const emitted = result(w.install({ id: Symbol(), initial: 0 }));
  result(
    w.edit((d) => {
      d.at(tick(4), "open", emitted, (v) => v + 1);
    }),
  );
  const live = new Set<() => boolean>();
  const waits: number[] = [];
  let cancellations = 0,
    now = 0;
  const update = host(w.time, (delay, fire) => {
    waits.push(delay);
    live.add(fire);
    return () => {
      cancellations++;
      live.delete(fire);
    };
  });
  function deliver(elapsed: number) {
    const timer = live.values().next().value;
    if (!timer || live.size !== 1) throw Error("expected one live timer");
    live.delete(timer);
    if (!timer() || timer()) throw Error("invalid delivery");
    result(w.time.elapse(ms(elapsed)));
    update((now += elapsed));
  }
  result(w.time.elapse(ms(15)));
  update((now += 15));
  const old = live.values().next().value;
  result(w.time.pause());
  update(now);
  result(w.time.elapse(ms(1000)));
  update((now += 1000));
  result(w.time.resume(0.5));
  update(now);
  if (old?.() || cancellations !== 1) throw Error("obsolete timer");
  deliver(30);
  if (result(w.read(emitted)) !== 0) throw Error("premature input");
  deliver(25);
  if (
    waits.join() !== "25,50,20" ||
    result(w.read(emitted)) !== 1 ||
    live.size ||
    w.time.remainder.decimal !== "2.5"
  )
    throw Error("timer rebudget");
}
