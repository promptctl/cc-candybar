import { accepted, createTimedWorld } from "@promptctl/candymotion";
import { result } from "./result.js";
import { step, ms } from "./drive.js";

import { host, onDemand, playback as transport } from "./host.js";

function timersFor(time: Parameters<typeof host>[0]) {
  const live = new Set<{ delay: number; fire: () => boolean }>();
  let requests = 0,
    cancellations = 0;
  const update = host(time, (delay, fire) => {
    const entry = { delay, fire };
    requests++;
    live.add(entry);
    return () => {
      cancellations++;
      live.delete(entry);
    };
  });
  return {
    update,
    get requests() {
      return requests;
    },
    get cancellations() {
      return cancellations;
    },
    get size() {
      return live.size;
    },
    only() {
      const timer = live.values().next().value;
      if (!timer || live.size !== 1) throw Error("expected exactly one timer");
      return timer;
    },
    deliver() {
      const timer = this.only();
      live.delete(timer);
      if (!timer.fire() || timer.fire()) throw Error("wrong callback identity");
      return timer.delay;
    },
  };
}

for (const elapsed of [0, 5]) {
  const w = createTimedWorld(Symbol(), step);
  result(
    w.edit((d) => {
      d.onInterval(() => ({ needs: [] }));
    }),
  );
  const timers = timersFor(w.time);
  timers.update(0);
  const old = timers.only();
  result(w.time.setRate(0.5, ms(elapsed)));
  timers.update(elapsed);
  const current = timers.only();
  if (
    current === old ||
    elapsed + current.delay !== 20 - elapsed ||
    timers.cancellations !== 1
  )
    throw Error("stale absolute deadline");
  if (old.fire()) throw Error("cancelled alarm");
  result(w.time.elapse(ms(10 - elapsed)));
  timers.update(10);
  if (timers.only() !== current || timers.requests !== 2)
    throw Error("duplicate host timer");
  result(w.time.elapse(ms(elapsed + timers.deliver() - 10)));
  timers.update(20 - elapsed);
  if (w.time.tick.value !== 1 || timers.size) throw Error("wrong interval");
}

for (const playback of [1, 0.045]) {
  const w = createTimedWorld(Symbol(), step);
  result(w.time.setRate(playback));
  const speed = result(w.install({ id: Symbol(), initial: 4 }));
  const signal = result(w.install({ id: Symbol(), initial: 0 }));
  const starts: number[] = [];
  const [body] = result(
    w.edit(
      (d) =>
        [
          d.evolve(
            [speed],
            {
              initial: 4,
              evolve(prior, n: number, dt) {
                starts.push(dt.start.value);
                const next = Math.max(0, prior + n - 1);
                return {
                  next,
                  output: [next],
                  needs: next ? [{ kind: "advance", cause: "sliding" }] : [],
                  occurrences: next ? [] : ["rest"],
                };
              },
            },
            [0],
            [accepted(signal)],
            (v) => v,
          ),
        ] as const,
    ),
  );
  const reader = result(w.subscribe(body));
  const conditions: boolean[] = [];
  result(
    w.watch(
      [accepted(speed)],
      (v) => v > 7,
      (s) => conditions.push(s.result),
    ),
  );
  const timers = timersFor(w.time);
  let now = 0;
  function deliver() {
    const waited = timers.deliver();
    now += waited;
    result(w.time.elapse(ms(waited)));
    timers.update(now);
  }
  timers.update(now);
  for (let n = 0; n < 4; n++) deliver();
  if (
    timers.size ||
    timers.requests !== 4 ||
    starts.join() !== "0,1,2,3" ||
    conditions.some(Boolean)
  )
    throw Error("target kept world running");
  result(w.time.advance(360000));
  timers.update(now);
  if (timers.size || starts.length !== 4 || reader.read().length !== 1)
    throw Error("poll at rest");
  result(w.set(signal, 1));
  timers.update(now);
  deliver();
  if (starts.at(-1) !== 360004 || timers.size || result(w.read(speed)) !== 0)
    throw Error("incorrect wake");
}

// A host can be replaced while its timer callback is already queued.
// A wake from the previous host cannot spend the new host's time.
{
  const w = createTimedWorld(Symbol(), step);
  result(
    w.edit((d) => {
      d.onInterval(() => ({ needs: [] }));
    }),
  );
  let now = 0;
  const timers: Array<{ fire: () => void; due: number }> = [];
  const cancelled: number[] = [];
  const platform = {
    performance: { now: () => now },
    setTimeout(fire: () => void, delay: number) {
      return timers.push({ fire, due: now + delay });
    },
    clearTimeout(id: number) {
      cancelled.push(id);
    },
  };
  const run = transport(w.time, 0);
  const refresh: number[] = [];
  const start = () =>
    onDemand(
      run,
      now,
      platform,
      () => refresh.push(now),
      (cause) => {
        throw Error(cause);
      },
    );
  const old = start();
  now = 5;
  old.input((at) => run.speed(at, 0.5))();
  const stale = old.input((at) => run.speed(at, 0.045));
  old.stop();
  const current = start();
  now = 10;
  stale();
  if (w.time.rate !== 0.5) throw Error("a retired input changed playback");
  now = 15;
  timers[0]!.fire();
  timers[1]!.fire();
  if (
    w.time.tick.value ||
    cancelled.join() !== "1,2" ||
    timers.map((t) => t.due).join() !== "10,15,15"
  )
    throw Error("stale host callback");
  timers[2]!.fire();
  if (w.time.tick.value !== 1 || w.time.wake || refresh.join() !== "0,5,5,15")
    throw Error("expected a single wake through rest");
  current.input((at) => run.speed(at, 1))();
  if (Number(w.time.rate) !== 1) throw Error("new input inactive");
  result(
    w.edit((d) => {
      d.onInterval(() => ({ needs: [{ kind: "advance", cause: "running" }] }));
    }),
  );
  current.input(current.stop)();
  if (timers.length !== 3) throw Error("stopped input rearmed");
  const active = onDemand(
    {
      time: run.time,
      advance(t) {
        const next = run.advance(t);
        active.stop();
        return next;
      },
    },
    now,
    platform,
    () => {},
    (cause) => {
      throw Error(cause);
    },
  );
  now = 25;
  timers.at(-1)!.fire();
  if (Number(timers.length) !== 4 || Number(w.time.tick.value) !== 2)
    throw Error("stopped timer rearmed");
  result(w.dispose());
}
