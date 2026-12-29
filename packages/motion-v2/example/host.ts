import type { Elapsed, Advance, Outcome } from "@promptctl/candymotion";
// Pass the monotonic host instant through which elapsed time has been
// accounted for. Only a live timer can hand control back to the clock.
export function host(
  time: { readonly wake: { delay: { value: number } } | undefined },
  arm: (delay: number, fire: () => boolean) => () => void,
) {
  let armed:
    | { at: number; cancel: () => void; fire: () => boolean }
    | undefined;
  function cancel() {
    const old = armed;
    armed = undefined;
    old?.cancel();
  }
  function update(now: number) {
    const wake = time.wake;
    const at = wake && now + wake.delay.value;
    if (armed?.at === at) return;
    cancel();
    if (!wake || at === undefined) return;
    function fire() {
      if (armed?.fire !== fire) return false;
      armed = undefined;
      return true;
    }
    armed = { at, fire, cancel: arm(wake.delay.value, fire) };
  }
  return Object.assign(update, { cancel });
}

// A timer hands elapsed time back to the simulation. A host input uses
// the same instant for the action and the replacement deadline.
export function onDemand(
  run: { time: Parameters<typeof host>[0]; advance(now: number): Advance },
  start: number,
  platform: {
    performance: { now(): number };
    setTimeout(fn: () => void, delay: number): number;
    clearTimeout(id: number): void;
  },
  controls: () => void,
  refused: (reason: string) => void,
) {
  let stopped = false;
  const arm = host(run.time, (delay, fire) => {
    const id = platform.setTimeout(() => {
      if (!fire()) return;
      const now = platform.performance.now();
      update(now, run.advance(now), false);
    }, delay);
    return () => platform.clearTimeout(id);
  });
  // A dispatched input, notification or control refresh can replace us.
  function update(
    now: number,
    outcome: Outcome<unknown> | void,
    refresh = true,
  ) {
    if (stopped) return;
    const cause = outcome && !outcome.accepted ? outcome.cause : undefined;
    if (cause === "numerical fault" || cause === "disposed world") {
      stopped = true;
      arm.cancel();
      refused(cause);
      return;
    }
    if (refresh || cause || !run.time.wake) controls();
    if (stopped) return;
    // A refused edit can leave motion due later. Never poll a refused
    // interval at the same instant while it awaits correction.
    if (cause && !run.time.wake?.delay.value) arm.cancel();
    else arm(now);
    if (cause) refused(cause);
  }
  update(start, undefined);
  return {
    get stopped() {
      return stopped;
    },
    input(action: (now: number) => Outcome<unknown> | void) {
      return () => {
        if (stopped) return;
        const now = platform.performance.now();
        update(now, action(now));
      };
    },
    stop() {
      stopped = true;
      arm.cancel();
    },
  };
}

export function playback<
  T extends {
    elapse: (ms: Elapsed) => Advance;
    setRate: (rate: number, elapsed: Elapsed) => Advance;
  },
>(time: T, start: number) {
  // Quantize host instants once, before subtraction. Differences of
  // fractional JS milliseconds can put an input on the preceding tick.
  const micros = (now: number) => Math.round(now * 1000);
  let through = micros(start);
  function account(now: number, submit: (elapsed: Elapsed) => Advance) {
    const at = micros(now);
    const outcome = submit({
      unit: "host ms",
      value: (at - through) / 1000,
    });
    through = at;
    return outcome;
  }
  return {
    advance(now: number) {
      return account(now, time.elapse);
    },
    input<V>(act: () => Outcome<V>) {
      return (now: number) => {
        const prior = account(now, time.elapse);
        return prior.accepted ? act() : prior;
      };
    },
    time,
    speed(now: number, rate: number) {
      return account(now, (elapsed) => time.setRate(rate, elapsed));
    },
  };
}
