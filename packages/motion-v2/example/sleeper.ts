import { accepted, createTimedWorld } from "@promptctl/candymotion";
import { result } from "./result.js";
import { step, ms } from "./drive.js";

// Only this adapter owns host timer state. It receives no object list,
// solver state, completion predicate or observer cursor.
export function host(
  time: {
    readonly wake:
      | { tick: { value: number }; delay: { value: number } }
      | undefined;
  },
  arm: (delay: number) => () => void,
) {
  let armed: { tick: number; delay: number; cancel: () => void } | undefined;
  return {
    update() {
      const wake = time.wake;
      if (
        wake &&
        armed?.tick === wake.tick.value &&
        armed.delay === wake.delay.value
      )
        return;
      armed?.cancel();
      armed = wake
        ? {
            tick: wake.tick.value,
            delay: wake.delay.value,
            cancel: arm(wake.delay.value),
          }
        : undefined;
    },
    fired() {
      armed = undefined;
    },
  };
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
  const timers = new Set<number>();
  let requests = 0;
  const adapter = host(w.time, (delay) => {
    requests++;
    timers.add(delay);
    return () => {
      timers.delete(delay);
    };
  });
  function deliver() {
    const wait = timers.values().next().value;
    if (wait === undefined || timers.size !== 1)
      throw Error("expected one timer");
    timers.delete(wait);
    adapter.fired();
    result(w.time.elapse(ms(wait)));
    adapter.update();
  }
  adapter.update();
  for (let n = 0; n < 4; n++) deliver();
  if (
    timers.size ||
    requests !== 4 ||
    starts.join() !== "0,1,2,3" ||
    conditions.some(Boolean)
  )
    throw Error("target kept world running");
  result(w.time.advance(360000));
  adapter.update();
  if (timers.size || starts.length !== 4 || reader.read().length !== 1)
    throw Error("poll at rest");
  result(w.set(signal, 1));
  adapter.update();
  deliver();
  if (starts.at(-1) !== 360004 || timers.size || result(w.read(speed)) !== 0)
    throw Error("incorrect wake");
}
